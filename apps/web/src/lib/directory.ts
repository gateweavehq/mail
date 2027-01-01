import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import type { DirectoryAction } from "#/server/directory/gateway";
import type { ReceivesWith, SendsWith } from "./providers";

/** Where a domain's MX records send its mail. */
export type MailRoute = "cloudflare" | "resend" | "elsewhere" | "none";

export interface DirectoryDomain {
	id: string;
	name: string;
	verifiedAt: number | null;
	/**
	 * The TXT record that proves it, for those who can act on it. Kept once it's proved, since mail
	 * from this server's mailboxes goes straight to the domain only while DNS still shows it.
	 */
	proof: { name: string; value: string } | null;
	/** How its mail is sent. */
	sendsWith: SendsWith;
	/** How its mail arrives. */
	receivesWith: ReceivesWith;
	/**
	 * When Email Service's delivery events for it last arrived, for owners and admins. Null until the
	 * first, and for everyone else.
	 */
	eventsAt: number | null;
	/**
	 * How the last send through Email Service from this domain went, for owners and admins. Null
	 * until one is asked, and for everyone else.
	 */
	sendAttemptState: "succeeded" | "validation-error" | "transient-error" | "failed" | null;
	sendAttemptAt: number | null;
	/** Email Service's code for the failure, never its message. */
	sendAttemptError: string | null;
}

/** How receiving through Resend goes for the workspace, for owners and admins. */
export interface ResendReceiving {
	/** Whether its webhook is made. */
	ready: boolean;
	/** When mail that came through Resend was last stored. */
	receivedAt: number | null;
	/** What went wrong last, as a code, until mail is stored again. */
	trouble: string | null;
	troubleAt: number | null;
}

export interface DirectoryAddress {
	id: string;
	address: string;
	expiresAt: number | null;
	/** False when someone else has since proved its domain, so mail to it is refused. */
	domainProved: boolean;
	/** The name of the agent that made it for itself, for owners and admins. */
	madeBy: string | null;
	/** That agent's membership, for owners and admins. */
	madeById: string | null;
}

export interface DirectoryMailbox {
	id: string;
	name: string;
	addresses: DirectoryAddress[];
	/**
	 * Who else may read it, besides owners and admins: everyone (people, not agents), and these
	 * people's and agents' memberships, with the agents that may send from it too. Only for owners
	 * and admins, who can change it.
	 */
	access: {
		everyone: boolean;
		memberIds: string[];
		agentIds: string[];
		senderIds: string[];
	} | null;
}

export interface Directory {
	domains: DirectoryDomain[];
	mailboxes: DirectoryMailbox[];
	/** Null for those who can't change it, and while no domain has received with Resend. */
	resendReceiving: ResendReceiving | null;
	/**
	 * For owners and admins: how many delivery reports the server could not handle and keeps to run
	 * again (AGT-420), server-wide, as a count only. Null for others, or when it can't be read.
	 */
	keptDeliveryEvents: number | null;
}

/** The workspace's domains and mailboxes, or null if the caller isn't in it. */
export const getDirectory = createServerFn({ method: "GET" })
	.validator(v.pipe(v.string(), v.minLength(1)))
	.handler(async ({ data: slug }) => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(slug);
		if (!member) return null;
		const { db } = await import("#/server/auth");
		const { listDirectory } = await import("#/server/directory");
		const { workspaceId, memberId, role } = member.membership;
		return listDirectory(db, workspaceId, { memberId, role });
	});

/** The refusal of a mailbox's access saved from a page opened before someone else changed it. */
export const ACCESS_CHANGED_MESSAGE =
	"Someone changed who may use this mailbox since you opened it, so nothing was saved. The list now shows their changes, and yours are still ticked. Check them and save again.";

export type DirectoryAnswer<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/** Sends a change to the directory. What goes wrong comes back in words to show. */
export async function changeDirectory<T = object>(
	slug: string,
	action: DirectoryAction,
): Promise<DirectoryAnswer<T>> {
	try {
		const response = await fetch(`/api/directory/${encodeURIComponent(slug)}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(action),
		});
		return (await response.json()) as DirectoryAnswer<T>;
	} catch {
		return { ok: false, error: "That didn't reach the server. Try again." };
	}
}
