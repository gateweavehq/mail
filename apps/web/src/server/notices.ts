import { and, eq, lte } from "drizzle-orm";
import { isAdminRole } from "../lib/roles";
import { db } from "./auth";
import { schema } from "./db";
import { mailer } from "./email";
import {
	domainMovedEmail,
	mailboxFullEmail,
	resendReceivingOffEmail,
	webhookFailingEmail,
} from "./email/templates";
import { claimNotice, releaseNotice } from "./jobs";
import { toRole } from "./workspaces";

// Notices to a workspace's owners and admins about what runs on its own (AGT-420). Each is claimed
// once in D1 by its key before it is sent, and given back when no mail left, so it is sent again
// only when it should be. Nothing here throws: a notice is never why mail or a delivery fails.

type Database = typeof db;

/** A full mailbox's notice goes at most once in this long. */
const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;

async function ownersAndAdmins(database: Database, workspaceId: string) {
	const rows = await database
		.select({
			email: schema.user.email,
			role: schema.member.role,
			workspace: schema.organization.name,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(eq(schema.member.organizationId, workspaceId));
	// Roles are stored as a list ("admin,member"): read as everywhere else, the highest one wins.
	const admins = rows.filter((row) => isAdminRole(toRole(row.role)));
	return {
		emails: [...new Set(admins.map((row) => row.email))],
		workspace: rows[0]?.workspace ?? "your workspace",
	};
}

async function tell(
	database: Database,
	key: string,
	workspaceId: string,
	message: (workspace: string) => { subject: string; html: string; text: string },
): Promise<boolean> {
	// A server without email configured tells nobody by mail; the pages still say it.
	const send = mailer;
	if (!send) return false;
	try {
		if (!(await claimNotice(database, key))) return false;
		const { emails, workspace } = await ownersAndAdmins(database, workspaceId);
		const sent = await Promise.allSettled(
			emails.map((to) => send.send({ to, notice: true, ...message(workspace) })),
		);
		if (!sent.some((one) => one.status === "fulfilled")) {
			await releaseNotice(database, key);
			return false;
		}
		return true;
	} catch (error) {
		console.error("notice not sent", { name: error instanceof Error ? error.name : "unknown" });
		return false;
	}
}

/** A mailbox turned mail away because it is full: once a day at most, per mailbox. */
export async function noticeMailboxFull(
	found: { workspaceId: string; mailboxId: string },
	at = new Date(),
	database: Database = db,
): Promise<boolean> {
	let mailbox = "A mailbox";
	try {
		const [row] = await database
			.select({ name: schema.mailbox.name })
			.from(schema.mailbox)
			.where(eq(schema.mailbox.id, found.mailboxId));
		if (row?.name) mailbox = row.name;
	} catch {
		// The name is only for the mail's words.
	}
	// Once in 24 hours, not once a UTC date: two a few minutes apart either side of midnight is one
	// too many (WEB-343). The notice of 24 hours ago makes way first.
	const key = `mailbox-full:${found.mailboxId}`;
	try {
		await database
			.delete(schema.notice)
			.where(
				and(
					eq(schema.notice.key, key),
					lte(schema.notice.at, new Date(at.getTime() - NOTICE_EVERY_MS)),
				),
			);
	} catch {
		// Then no mail this time, rather than two.
	}
	return tell(database, key, found.workspaceId, (workspace) =>
		mailboxFullEmail({ mailbox, workspace }),
	);
}

/** A webhook failed every try of a delivery: once, until it takes one again. */
export function noticeWebhookFailing(
	webhook: { workspaceId: string; webhookId: string; url: string; secretLost?: boolean },
	database: Database = db,
): Promise<boolean> {
	let host = "its address";
	try {
		host = new URL(webhook.url).host;
	} catch {
		// Only for the words.
	}
	return tell(database, `webhook-failing:${webhook.webhookId}`, webhook.workspaceId, (workspace) =>
		webhookFailingEmail({ host, workspace, secretLost: webhook.secretLost }),
	);
}

/** Resend stopped passing a workspace's mail on: once, until it passes mail on again. */
export function noticeResendReceivingOff(
	workspaceId: string,
	gone: boolean,
	database: Database = db,
): Promise<boolean> {
	return tell(database, `resend-off:${workspaceId}`, workspaceId, (workspace) =>
		resendReceivingOffEmail({ workspace, gone }),
	);
}

/** Resend passes the workspace's mail on again: the next stop is told again. */
export async function noticeResendReceivingOn(
	workspaceId: string,
	database: Database = db,
): Promise<void> {
	try {
		await releaseNotice(database, `resend-off:${workspaceId}`);
	} catch {
		// Kept: at worst the next stop is not told.
	}
}

/**
 * Another workspace proved a domain this one held: its owners and admins hear once, for that release.
 * The key holds the time of the release, so a domain proved back and taken again is told again.
 */
export function noticeDomainMoved(
	moved: { workspaceId: string; domain: string; at: Date },
	database: Database = db,
): Promise<boolean> {
	return tell(
		database,
		`domain-moved:${moved.workspaceId}:${moved.domain}:${moved.at.getTime()}`,
		moved.workspaceId,
		(workspace) => domainMovedEmail({ domain: moved.domain, workspace }),
	);
}

/**
 * A webhook took a delivery: the next streak of failures is told again, but not sooner than a day
 * after the last notice. A receiver that takes some deliveries and turns others away would otherwise
 * bring owners a notice after every success.
 */
export async function noticeWebhookWorked(
	webhookId: string,
	at = new Date(),
	database: Database = db,
): Promise<void> {
	try {
		await database
			.delete(schema.notice)
			.where(
				and(
					eq(schema.notice.key, `webhook-failing:${webhookId}`),
					lte(schema.notice.at, new Date(at.getTime() - NOTICE_EVERY_MS)),
				),
			);
	} catch {
		// Kept: at worst the next streak is not told.
	}
}

/** A webhook's address or secret changed: whatever fails from now on is a new streak, told again. */
export async function noticeWebhookChanged(
	webhookId: string,
	database: Database = db,
): Promise<void> {
	try {
		await releaseNotice(database, `webhook-failing:${webhookId}`);
	} catch {
		// Kept: at worst the next streak is not told.
	}
}
