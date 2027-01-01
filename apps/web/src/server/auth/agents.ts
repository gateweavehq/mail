// Ported from Gateweave Track's agent members (apps/web/src/server/auth/agents.ts).
import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	freshSessionMiddleware,
	sessionMiddleware,
} from "better-auth/api";
import { and, asc, count, eq, inArray, isNotNull, like, notExists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import * as v from "valibot";
import {
	agentAddressPolicyBefore,
	agentAddressPolicyEntries,
} from "../../lib/agent-address-policy-input";
import {
	type AgentAddressPolicy,
	addressPolicySummary,
	DEFAULT_AGENT_ADDRESS_POLICY,
	readDomains,
} from "../../lib/agent-addresses";
import {
	type AgentPolicy,
	approvalOfList,
	DEFAULT_AGENT_POLICY,
	MAX_AGENT_NAME,
	NEW_AGENT_POLICY,
	POLICY_CHANGED_MESSAGE,
	policySummary,
	readPolicy,
} from "../../lib/agent-policy";
import { agentPolicyBefore, agentPolicyEntries } from "../../lib/agent-policy-input";
import { byName } from "../../lib/by-name";
import { isAdminRole } from "../../lib/roles";
import { integer, list, oneOf, record, text, zodEmail } from "../../lib/zod-words";
import type { KeyGrantInfo } from "../agent-api/key-grant";
import { type AgentLogNote, dropAgentLog, noteAgent } from "../agent-log";
import type { Database } from "../db";
import { schema } from "../db";
import { addressPolicyOf, liveAddressCounts } from "../directory/agent-address-store";
import { toRole } from "../workspaces";
import { strings } from "./grants";
import { MCP_SCOPE } from "./scopes";

/**
 * Agent members: users an admin creates for an AI agent, with the `agent` role in one workspace.
 * They have no password and no session, so they never sign in. They read the mail API with a key,
 * and only the mailboxes they are given (`canReadMailbox`): "everyone" never counts them.
 */

export const AGENT_ROLE = "agent";

/**
 * Agents' addresses. `.invalid` can never resolve (RFC 2606), so no mail reaches anyone, and
 * nobody can sign up, sign in or be invited under one.
 */
export const AGENT_EMAIL_DOMAIN = "agents.invalid";

export const MAX_AGENTS_PER_WORKSPACE = 50;
export const MAX_KEYS_PER_AGENT = 5;

/** Mail's own prefix, so a key for another Gateweave product is never tried here. */
export const KEY_PREFIX = "gwm_";
// Releases before key grants accept exactly 43 characters after the prefix. Keep newly
// constrained keys outside that shape so a rollback cannot accept them without their grants.
const CONSTRAINED_KEY_SUFFIX = "_v2";
const KEY_PATTERN = new RegExp(`^${KEY_PREFIX}[A-Za-z0-9_-]{43}(?:${CONSTRAINED_KEY_SUFFIX})?$`);
/** How much of a key is kept to tell keys apart: the prefix and 8 random characters. */
const KEY_START_LENGTH = 12;
/** A key's last use is written at most this often, not on every call. */
const LAST_USED_PRECISION_MS = 5 * 60 * 1000;
/** The largest millisecond value a JavaScript Date represents. */
export const MAX_AGENT_KEY_EXPIRY = 8_640_000_000_000_000;

/** Whether a stored expiry refuses the key now. An invalid non-null one fails closed. */
export function agentKeyExpired(expiresAt: Date | null, now = Date.now()): boolean {
	if (expiresAt === null) return false;
	const time = expiresAt.getTime();
	return !Number.isFinite(time) || time <= now;
}

/** A stored scope. Null is a key from before scopes, which is full; anything unknown refuses. */
export function readScope(value: string | null): KeyGrantInfo["scope"] | "invalid" {
	if (value === null || value === "full") return "full";
	return value === "codes" || value === "draft-replies" ? value : "invalid";
}

/** A stored recipient list. Null means unrestricted; malformed non-null metadata refuses the key. */
export function readRecipients(value: string | null): string[] | null | "invalid" {
	if (value === null) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed) || !parsed.every((one) => typeof one === "string")) return "invalid";
		return parsed.map((one) => one.toLowerCase());
	} catch {
		return "invalid";
	}
}

/** Whether a membership is an agent's, as stored: one the agents plugin made. */
export function isAgentMembership(role: string): boolean {
	return role.split(",").some((one) => one.trim() === AGENT_ROLE);
}

export function isAgentEmail(email: string): boolean {
	return email.trim().toLowerCase().endsWith(`@${AGENT_EMAIL_DOMAIN}`);
}

/**
 * Whether a member is an agent: the agent's role, on an agent's address, as the agents plugin
 * makes them. A person given the role by hand in the database is still a person, whom the Members
 * page lists and can remove. What they may read and send is still an agent's, the least.
 */
export function isAgentMember({ role, email }: { role: string; email: string }): boolean {
	return isAgentMembership(role) && isAgentEmail(email);
}

/** Whether a bearer token has the shape of an agent key. Says nothing about whether it works. */
export function isAgentKey(token: string): boolean {
	return KEY_PATTERN.test(token);
}

/** A new key: 256 random bits. Only its hash and its first characters are stored. */
async function newKey(constrained: boolean) {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	const payload = btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
	const secret = `${KEY_PREFIX}${payload}${constrained ? CONSTRAINED_KEY_SUFFIX : ""}`;
	return { secret, start: secret.slice(0, KEY_START_LENGTH), hash: await hashKey(secret) };
}

async function hashKey(key: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function storedGrant(
	rawScope: string | null,
	rawRecipients: string | null,
	mailboxId: string | null,
): KeyGrantInfo | null {
	const scope = readScope(rawScope);
	const recipients = readRecipients(rawRecipients);
	if (scope === "invalid" || recipients === "invalid") return null;
	if (scope === "draft-replies") {
		return mailboxId && mailboxId.length <= 64 && recipients === null
			? { scope, recipients, mailboxId }
			: null;
	}
	return mailboxId === null ? { scope, recipients } : null;
}

export type AgentByKey = KeyGrantInfo & {
	keyId: string;
	userId: string;
	workspaceId: string;
	slug: string;
};

/** What a paused agent's key is told, wherever it is used. */
export const AGENT_PAUSED =
	"This agent is paused. An owner or admin of its workspace can resume it, under Agents in the workspace's settings.";

/**
 * The agent a key belongs to, while it is still an agent member of the workspace the key was made
 * for; or that it is paused, when its key does nothing until someone resumes it. Every way in with
 * a key comes through here, so none can miss a pause. Notes the key's use, at most every few
 * minutes, paused or not, so that its page shows an agent still trying.
 */
export async function findAgentByKey(
	db: Database,
	key: string,
): Promise<AgentByKey | { paused: true } | { expired: true } | null> {
	if (!isAgentKey(key)) return null;
	const { agentKey, agentPause, member, organization } = schema;
	const row = await db
		.select({
			keyId: agentKey.id,
			userId: agentKey.userId,
			workspaceId: agentKey.organizationId,
			slug: organization.slug,
			lastUsedAt: agentKey.lastUsedAt,
			expiresAt: agentKey.expiresAt,
			scope: agentKey.scope,
			recipients: agentKey.recipients,
			mailboxId: agentKey.mailboxId,
			paused: agentPause.memberId,
		})
		.from(agentKey)
		.innerJoin(
			member,
			and(
				eq(member.userId, agentKey.userId),
				eq(member.organizationId, agentKey.organizationId),
				eq(member.role, AGENT_ROLE),
			),
		)
		.innerJoin(organization, eq(organization.id, agentKey.organizationId))
		.leftJoin(agentPause, eq(agentPause.memberId, member.id))
		.where(eq(agentKey.hash, await hashKey(key)))
		.get();
	if (!row) return null;
	const now = Date.now();
	if (agentKeyExpired(row.expiresAt, now)) return { expired: true };
	if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > LAST_USED_PRECISION_MS) {
		await db
			.update(agentKey)
			.set({ lastUsedAt: new Date(now) })
			.where(eq(agentKey.id, row.keyId))
			.run();
	}
	if (row.paused !== null) return { paused: true };
	const grant = storedGrant(row.scope, row.recipients, row.mailboxId);
	if (!grant) return null;
	return {
		keyId: row.keyId,
		userId: row.userId,
		workspaceId: row.workspaceId,
		slug: row.slug,
		...grant,
	};
}

/** Of these memberships, those of agents paused now. At most 100 at once, as D1 binds. */
export async function pausedAmong(db: Database, memberIds: string[]): Promise<Set<string>> {
	if (memberIds.length === 0) return new Set();
	const { agentPause } = schema;
	const rows = await db
		.select({ memberId: agentPause.memberId })
		.from(agentPause)
		.where(inArray(agentPause.memberId, memberIds))
		.all();
	return new Set(rows.map((row) => row.memberId));
}

/**
 * Whether an agent's membership is still there and running, in one read: `gone` once the agent was
 * deleted, which takes its pause with it, so that asking only for a pause would let it through.
 */
export async function agentStanding(
	db: Database,
	memberId: string,
): Promise<"running" | "paused" | "gone"> {
	const { agentPause, member } = schema;
	const row = await db
		.select({ paused: agentPause.memberId })
		.from(member)
		.leftJoin(agentPause, eq(agentPause.memberId, member.id))
		.where(eq(member.id, memberId))
		.get();
	if (!row) return "gone";
	return row.paused === null ? "running" : "paused";
}

/**
 * Of these memberships, those whose mail mustn't be tried again by itself, and why: anyone no
 * longer a member, as an agent deleted while paused takes its pause with it, and agents paused now.
 * At most 100 at once, as D1 binds.
 */
export async function heldWriters(
	db: Database,
	memberIds: string[],
): Promise<Map<string, "left" | "paused">> {
	const held = new Map<string, "left" | "paused">();
	if (memberIds.length === 0) return held;
	const { member } = schema;
	const [paused, present] = await Promise.all([
		pausedAmong(db, memberIds),
		db.select({ id: member.id }).from(member).where(inArray(member.id, memberIds)).all(),
	]);
	const members = new Set(present.map((row) => row.id));
	for (const id of memberIds) {
		if (!members.has(id)) held.set(id, "left");
		else if (paused.has(id)) held.set(id, "paused");
	}
	return held;
}

/**
 * Deletes agents that no longer belong to a workspace. An agent belongs to one workspace only, so
 * once that workspace is gone, nothing else can use it. Anyone with a way to sign in is a person,
 * whatever their address, and is never touched.
 */
export async function deleteOrphanedAgents(db: Database): Promise<void> {
	const { account, member, user } = schema;
	await db
		.delete(user)
		.where(
			and(
				like(user.email, `%@${AGENT_EMAIL_DOMAIN}`),
				notExists(db.select({ id: member.id }).from(member).where(eq(member.userId, user.id))),
				notExists(db.select({ id: account.id }).from(account).where(eq(account.userId, user.id))),
			),
		)
		.run();
}

export type AgentKeyInfo = KeyGrantInfo & {
	id: string;
	/** The key's first characters, as shown in settings. */
	start: string;
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number | null;
};

/** An MCP client's OAuth approval pinned to this agent. The client name is what it asserted. */
export interface AgentOAuthGrantInfo {
	consentId: string;
	clientId: string;
	clientName: string | null;
	redirectUri: string | null;
	allowedAt: number;
	/** Who approved it. */
	approvedBy: string;
	/** That they are no longer an owner or admin, so the approval no longer counts. */
	ended: boolean;
}

export interface AgentInfo {
	/** The agent's user id. */
	id: string;
	/** Its membership's id, which mailboxes are given to. */
	memberId: string;
	name: string;
	createdAt: number;
	keys: AgentKeyInfo[];
	/** MCP clients approved to use Mail as this agent. */
	grants: AgentOAuthGrantInfo[];
	/** What it may send. */
	policy: AgentPolicy;
	/** What addresses it may make for itself. */
	addressPolicy: AgentAddressPolicy;
	/** How many of those it holds now. */
	liveAddresses: number;
	/** When it was paused and by whom, by name while their account lasts; null while it runs. */
	paused: AgentPauseInfo | null;
}

export interface AgentPauseInfo {
	at: number;
	by: string | null;
}

/**
 * What this agent's membership may send: its policy, or, for an agent made before each was made
 * with one, the defaults of that time. Read as the agent sends, so a change counts from its next
 * message.
 */
export async function agentPolicyOf(db: Database, memberId: string): Promise<AgentPolicy> {
	const { agentPolicy } = schema;
	const row = await db.select().from(agentPolicy).where(eq(agentPolicy.memberId, memberId)).get();
	return row ? readPolicy(row) : DEFAULT_AGENT_POLICY;
}

type PolicyFields = Pick<
	AgentPolicy,
	"sendPerDay" | "approval" | "anyRecipient" | "allowed" | "webhookHosts"
>;

const sorted = (list: readonly string[]) => [...new Set(list)].sort();

/**
 * Saves only the fields of an agent's sending policy that the page changed from what it loaded
 * (changedFields), and only if nobody saved the policy in between. Resolves to the policy now
 * stored, or to null when nothing was changed.
 */
async function changePolicy(
	db: Database,
	memberId: string,
	body: {
		sendPerDay: number;
		allowed: string[];
		approval?: AgentPolicy["approval"] | undefined;
		anyRecipient?: boolean | undefined;
		webhookHosts?: string[] | undefined;
	},
	loaded:
		| PolicyFields
		| (Omit<PolicyFields, "webhookHosts"> & { webhookHosts?: string[] | undefined }),
	by: string,
): Promise<AgentPolicy | null> {
	const { agentPolicy } = schema;
	const row = await db.select().from(agentPolicy).where(eq(agentPolicy.memberId, memberId)).get();
	const current = row ? readPolicy(row) : DEFAULT_AGENT_POLICY;
	const entries = sorted(body.allowed);
	const changed = changedFields<PolicyFields>(
		{
			sendPerDay: body.sendPerDay,
			approval: body.approval ?? approvalOfList(entries),
			anyRecipient: body.anyRecipient,
			allowed: entries,
			webhookHosts: body.webhookHosts && sorted(body.webhookHosts),
		},
		{
			...loaded,
			allowed: sorted(loaded.allowed),
			webhookHosts: loaded.webhookHosts && sorted(loaded.webhookHosts),
		},
		{ ...current, allowed: sorted(current.allowed), webhookHosts: sorted(current.webhookHosts) },
	);
	if (Object.keys(changed).length === 0) return null;
	const merged = { ...current, ...changed };
	if (merged.approval === "unlisted" && merged.allowed.length === 0) {
		throw new APIError("BAD_REQUEST", {
			message:
				"List at least one address or domain its mail goes to on its own, or choose that all of it waits.",
		});
	}
	if (changed.webhookHosts && !row?.webhookHostsSeeded) {
		throw new APIError("CONFLICT", {
			message: "Load the existing webhook hosts before changing them.",
		});
	}
	const values = {
		...(changed.sendPerDay !== undefined && { sendPerDay: changed.sendPerDay }),
		...(changed.approval !== undefined && { approval: changed.approval }),
		...(changed.anyRecipient !== undefined && { anyRecipient: changed.anyRecipient }),
		...(changed.allowed && { allowed: JSON.stringify(changed.allowed) }),
		...(changed.webhookHosts && {
			webhookHosts: JSON.stringify(changed.webhookHosts),
			webhookHostsSeeded: true,
		}),
		updatedBy: by,
		updatedAt: new Date(),
	};
	// Written only over the row that was read, so a save in between is not undone either.
	const stored = row
		? await db
				.update(agentPolicy)
				.set(values)
				.where(and(eq(agentPolicy.memberId, memberId), eq(agentPolicy.updatedAt, row.updatedAt)))
				.returning()
				.get()
		: await db
				.insert(agentPolicy)
				.values({
					memberId,
					sendPerDay: merged.sendPerDay,
					approval: merged.approval,
					anyRecipient: merged.anyRecipient,
					allowed: JSON.stringify(merged.allowed),
					...values,
				})
				.onConflictDoNothing()
				.returning()
				.get();
	if (!stored) throw new APIError("CONFLICT", { message: POLICY_CHANGED_MESSAGE });
	return readPolicy(stored);
}

/** As changePolicy, for the addresses an agent may make for itself. */
async function changeAddressPolicy(
	db: Database,
	memberId: string,
	wanted: AgentAddressPolicy,
	loaded: AgentAddressPolicy,
	by: string,
): Promise<AgentAddressPolicy | null> {
	const { agentAddressPolicy } = schema;
	const row = await db
		.select()
		.from(agentAddressPolicy)
		.where(eq(agentAddressPolicy.memberId, memberId))
		.get();
	const current = await addressPolicyOf(db, memberId);
	const changed = changedFields<AgentAddressPolicy>(wanted, loaded, {
		...current,
		domains: sorted(current.domains),
	});
	if (Object.keys(changed).length === 0) return null;
	const merged = { ...current, ...changed };
	const values = {
		...(changed.maxLive !== undefined && { maxLive: changed.maxLive }),
		...(changed.maxDays !== undefined && { maxDays: changed.maxDays }),
		...(changed.domains && { domains: JSON.stringify(changed.domains) }),
		updatedBy: by,
		updatedAt: new Date(),
	};
	const stored = row
		? await db
				.update(agentAddressPolicy)
				.set(values)
				.where(
					and(
						eq(agentAddressPolicy.memberId, memberId),
						eq(agentAddressPolicy.updatedAt, row.updatedAt),
					),
				)
				.returning({ memberId: agentAddressPolicy.memberId })
				.get()
		: await db
				.insert(agentAddressPolicy)
				.values({
					memberId,
					maxLive: merged.maxLive,
					maxDays: merged.maxDays,
					domains: JSON.stringify(merged.domains),
					...values,
				})
				.onConflictDoNothing()
				.returning({ memberId: agentAddressPolicy.memberId })
				.get();
	if (!stored) throw new APIError("CONFLICT", { message: POLICY_CHANGED_MESSAGE });
	return merged;
}

/** Open one agent's settings even if the workspace object cannot supply its old URLs yet. */
export async function settingsPolicy(db: Database, workspaceId: string, memberId: string) {
	const { agentPolicy } = schema;
	const row = await db.select().from(agentPolicy).where(eq(agentPolicy.memberId, memberId)).get();
	if (!row?.webhookHostsSeeded) {
		try {
			const { webhooksStub } = await import("../webhooks");
			await webhooksStub(workspaceId).seedWebhookHosts(memberId);
			return await agentPolicyOf(db, memberId);
		} catch (error) {
			console.error("agents: could not read existing webhook hosts", {
				name: error instanceof Error ? error.name : "unknown",
			});
			return { ...(row ? readPolicy(row) : DEFAULT_AGENT_POLICY), webhookHostsPending: true };
		}
	}
	return row ? readPolicy(row) : DEFAULT_AGENT_POLICY;
}

// Each answers as the zod schema before it did, since better-call sends the words of every issue
// to the page (agent-auth-parity.test.ts).
const agentName = text({ trim: true, min: 1, max: MAX_AGENT_NAME });
const id = text({ min: 1, max: 64 });
const keyExpiry = integer(
	{ positive: true },
	[
		(value) => Number.isFinite(value) && value <= MAX_AGENT_KEY_EXPIRY,
		"The expiry must be a representable date",
	],
	[(value) => value > Date.now(), "The expiry must be in the future"],
);
const keyScope = oneOf(["full", "codes", "draft-replies"]);
const keyRecipients = list(v.pipe(zodEmail(), v.trim(), v.toLowerCase()), { max: 50 });

/** Exported for the parity test (agent-auth-parity.test.ts), not for other modules. */
export const AgentsAsked = record({ organizationId: id });
export const NewAgent = record({
	organizationId: id,
	name: agentName,
	expiresAt: v.optional(keyExpiry),
	scope: v.optional(keyScope),
	recipients: v.optional(keyRecipients),
	mailboxId: v.optional(id),
});
export const AgentRenamed = record({ agentId: id, name: agentName });
export const OneAgent = record({ agentId: id });
export const PolicyGiven = record({
	agentId: id,
	...agentPolicyEntries,
	before: agentPolicyBefore,
});
export const AddressPolicyGiven = record({
	agentId: id,
	...agentAddressPolicyEntries,
	before: agentAddressPolicyBefore,
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Of the fields a page sent, those it changed from what it loaded. Each of them must still be as
 * the page loaded it, or already as it asks; otherwise the save is refused, so a limit someone
 * tightened in the meantime is never put back. The fields it left alone keep their current value.
 */
function changedFields<T extends object>(
	wanted: Partial<T>,
	before: Partial<T>,
	current: T,
): Partial<T> {
	const changed: Partial<T> = {};
	for (const key of Object.keys(wanted) as (keyof T)[]) {
		const next = wanted[key];
		if (next === undefined || same(next, before[key])) continue;
		if (!same(current[key], before[key]) && !same(current[key], next)) {
			throw new APIError("CONFLICT", { message: POLICY_CHANGED_MESSAGE });
		}
		changed[key] = next;
	}
	return changed;
}
export const NewKey = record({
	agentId: id,
	expiresAt: v.optional(keyExpiry),
	scope: v.optional(keyScope),
	recipients: v.optional(keyRecipients),
	mailboxId: v.optional(id),
});
export const OneKey = record({ keyId: id });
export const OneGrant = record({ agentId: id, consentId: text({ min: 1, max: 256 }) });

function keyGrant(body: {
	expiresAt?: number | undefined;
	scope?: KeyGrantInfo["scope"] | undefined;
	recipients?: string[] | undefined;
	mailboxId?: string | undefined;
}): KeyGrantInfo & { expiresAt: Date | null } {
	if (body.scope !== "codes" && body.recipients?.length) {
		throw new APIError("BAD_REQUEST", { message: "Only a codes-only key can list recipients" });
	}
	const recipients =
		body.scope === "codes" && body.recipients?.length ? [...new Set(body.recipients)].sort() : null;
	const expiresAt = body.expiresAt === undefined ? null : new Date(body.expiresAt);
	if (body.scope === "draft-replies") {
		if (!body.mailboxId) {
			throw new APIError("BAD_REQUEST", { message: "A draft-replies key needs one mailbox" });
		}
		return { scope: body.scope, recipients: null, mailboxId: body.mailboxId, expiresAt };
	}
	if (body.mailboxId !== undefined) {
		throw new APIError("BAD_REQUEST", {
			message: "Only a draft-replies key can be pinned to a mailbox",
		});
	}
	return { scope: body.scope ?? "full", recipients, expiresAt };
}

export function agentMembers({ db }: { db: Database }) {
	const {
		agentAddressPolicy,
		agentKey,
		agentPause,
		agentPolicy,
		mailbox,
		mailboxAccess,
		mailDomain,
		member,
		user,
	} = schema;
	const pauser = alias(user, "pauser");

	async function pauseOf(memberId: string): Promise<AgentPauseInfo | null> {
		const row = await db
			.select({ at: agentPause.pausedAt, by: pauser.name })
			.from(agentPause)
			.leftJoin(pauser, eq(pauser.id, agentPause.pausedBy))
			.where(eq(agentPause.memberId, memberId))
			.get();
		return row ? { at: row.at.getTime(), by: row.by } : null;
	}

	async function requireAdmin(organizationId: string, userId: string) {
		const row = await db
			.select({ role: member.role })
			.from(member)
			.where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
			.get();
		if (!row || !isAdminRole(toRole(row.role))) {
			throw new APIError("FORBIDDEN", { message: "Only workspace admins can manage agents" });
		}
	}

	/** What a new key may do, for the agent with this membership, or null for one being made. */
	async function checkedGrant(
		organizationId: string,
		memberId: string | null,
		body: Parameters<typeof keyGrant>[0],
	) {
		const grant = keyGrant(body);
		if (grant.scope === "draft-replies") {
			const found = await db
				.select({ reader: mailboxAccess.memberId })
				.from(mailbox)
				.leftJoin(
					mailboxAccess,
					and(eq(mailboxAccess.mailboxId, mailbox.id), eq(mailboxAccess.memberId, memberId ?? "")),
				)
				.where(and(eq(mailbox.id, grant.mailboxId), eq(mailbox.organizationId, organizationId)))
				.get();
			if (!found) throw new APIError("NOT_FOUND", { message: "Mailbox not found" });
			// The key reads only what its agent was given, so without that it could do nothing.
			if (found.reader === null) {
				throw new APIError("BAD_REQUEST", {
					message:
						"This agent can't read that mailbox. Give it the mailbox first, then make the key.",
				});
			}
		}
		return grant;
	}

	/**
	 * An agent and its workspace, for an admin of that workspace. Only an account this plugin made,
	 * under an agent's address: deleting an agent deletes its account, which must never be a person's.
	 */
	async function agentForAdmin(agentId: string, userId: string) {
		const agent = await db
			.select({
				id: user.id,
				name: user.name,
				memberId: member.id,
				organizationId: member.organizationId,
			})
			.from(member)
			.innerJoin(user, eq(member.userId, user.id))
			.where(
				and(
					eq(member.userId, agentId),
					eq(member.role, AGENT_ROLE),
					like(user.email, `%@${AGENT_EMAIL_DOMAIN}`),
				),
			)
			.get();
		if (!agent) throw new APIError("NOT_FOUND", { message: "That agent was deleted" });
		await requireAdmin(agent.organizationId, userId);
		return agent;
	}

	/** Notes in an agent's log what the person signed in did to it. */
	async function noteChange(
		agent: { memberId: string; organizationId: string },
		userId: string,
		action: AgentLogNote["action"],
		more: Pick<AgentLogNote, "targetId" | "detail"> = {},
	) {
		await noteAgent(db, {
			workspaceId: agent.organizationId,
			agentMemberId: agent.memberId,
			by: { userId },
			action,
			...more,
		});
	}

	async function insertKey(
		agentId: string,
		organizationId: string,
		grant: ReturnType<typeof keyGrant> = keyGrant({}),
	) {
		const { expiresAt, ...keyGrantInfo } = grant;
		const key = await newKey(grant.scope !== "full" || expiresAt !== null);
		const createdAt = new Date();
		const keyId = crypto.randomUUID();
		await db
			.insert(agentKey)
			.values({
				id: keyId,
				userId: agentId,
				organizationId,
				...key,
				createdAt,
				expiresAt,
				scope: grant.scope === "full" ? null : grant.scope,
				recipients: grant.recipients ? JSON.stringify(grant.recipients) : null,
				mailboxId: grant.scope === "draft-replies" ? grant.mailboxId : null,
			})
			.run();
		const info: AgentKeyInfo = {
			id: keyId,
			start: key.start,
			createdAt: createdAt.getTime(),
			lastUsedAt: null,
			...keyGrantInfo,
			expiresAt: expiresAt?.getTime() ?? null,
		};
		return { info, secret: key.secret };
	}

	return {
		id: "agent-members",
		schema: {
			agentKey: {
				fields: {
					userId: {
						type: "string",
						required: true,
						references: { model: "user", field: "id", onDelete: "cascade" },
						index: true,
					},
					organizationId: {
						type: "string",
						required: true,
						references: { model: "organization", field: "id", onDelete: "cascade" },
						index: true,
					},
					start: { type: "string", required: true },
					hash: { type: "string", required: true, unique: true },
					createdAt: { type: "date", required: true },
					lastUsedAt: { type: "date", required: false },
					expiresAt: { type: "date", required: false },
					scope: { type: "string", required: false },
					recipients: { type: "string", required: false },
					mailboxId: { type: "string", required: false },
				},
			},
		},
		endpoints: {
			listAgents: createAuthEndpoint(
				"/agents/list",
				{
					method: "GET",
					query: AgentsAsked,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const { organizationId } = ctx.query;
					await requireAdmin(organizationId, ctx.context.session.user.id);
					const rows = await db
						.select({
							id: user.id,
							memberId: member.id,
							name: user.name,
							createdAt: member.createdAt,
							sendPerDay: agentPolicy.sendPerDay,
							allowed: agentPolicy.allowed,
							approval: agentPolicy.approval,
							webhookHosts: agentPolicy.webhookHosts,
							webhookHostsSeeded: agentPolicy.webhookHostsSeeded,
							anyRecipient: agentPolicy.anyRecipient,

							address: {
								maxLive: agentAddressPolicy.maxLive,
								maxDays: agentAddressPolicy.maxDays,
								domains: agentAddressPolicy.domains,
							},
							key: {
								id: agentKey.id,
								start: agentKey.start,
								createdAt: agentKey.createdAt,
								lastUsedAt: agentKey.lastUsedAt,
								expiresAt: agentKey.expiresAt,
								scope: agentKey.scope,
								recipients: agentKey.recipients,
								mailboxId: agentKey.mailboxId,
							},
							pausedAt: agentPause.pausedAt,
							pausedBy: pauser.name,
						})
						.from(member)
						.innerJoin(user, eq(member.userId, user.id))
						.leftJoin(agentPause, eq(agentPause.memberId, member.id))
						.leftJoin(pauser, eq(pauser.id, agentPause.pausedBy))
						.leftJoin(agentKey, eq(agentKey.userId, user.id))
						.leftJoin(agentPolicy, eq(agentPolicy.memberId, member.id))
						.leftJoin(agentAddressPolicy, eq(agentAddressPolicy.memberId, member.id))
						.where(
							and(
								eq(member.organizationId, organizationId),
								eq(member.role, AGENT_ROLE),
								like(user.email, `%@${AGENT_EMAIL_DOMAIN}`),
							),
						)
						.orderBy(asc(user.name), asc(agentKey.createdAt))
						.all();
					const memberIds = [...new Set(rows.map((row) => row.memberId))];
					const live = await liveAddressCounts(db, memberIds, new Date());
					const consents = memberIds.length
						? await db
								.select({
									id: schema.oauthConsent.id,
									clientId: schema.oauthConsent.clientId,
									referenceId: schema.oauthConsent.referenceId,
									approvedBy: schema.user.name,
									approverRole: schema.member.role,
									scopes: schema.oauthConsent.scopes,
									createdAt: schema.oauthConsent.createdAt,
									updatedAt: schema.oauthConsent.updatedAt,
									clientName: schema.oauthClient.name,
									redirectUris: schema.oauthClient.redirectUris,
								})
								.from(schema.oauthConsent)
								.innerJoin(
									schema.oauthClient,
									eq(schema.oauthClient.clientId, schema.oauthConsent.clientId),
								)
								.innerJoin(schema.user, eq(schema.user.id, schema.oauthConsent.userId))
								.leftJoin(
									schema.member,
									and(
										eq(schema.member.userId, schema.oauthConsent.userId),
										eq(schema.member.organizationId, organizationId),
									),
								)
								.where(inArray(schema.oauthConsent.referenceId, memberIds))
								.all()
						: [];
					const grantsByMember = new Map<string, AgentOAuthGrantInfo[]>();
					for (const consent of consents) {
						if (!consent.referenceId || !strings(consent.scopes).includes(MCP_SCOPE)) continue;
						const grant: AgentOAuthGrantInfo = {
							consentId: consent.id,
							clientId: consent.clientId,
							clientName: consent.clientName?.trim() || null,
							redirectUri: strings(consent.redirectUris)[0] ?? null,
							allowedAt: Math.max(consent.createdAt.getTime(), consent.updatedAt.getTime()),
							approvedBy: consent.approvedBy,
							ended: consent.approverRole === null || !isAdminRole(toRole(consent.approverRole)),
						};
						grantsByMember.set(consent.referenceId, [
							...(grantsByMember.get(consent.referenceId) ?? []),
							grant,
						]);
					}
					const agents = new Map<string, AgentInfo>();
					for (const row of rows) {
						const agent = agents.get(row.id) ?? {
							id: row.id,
							memberId: row.memberId,
							name: row.name,
							createdAt: row.createdAt.getTime(),
							keys: [],
							grants: [],
							policy: {
								...(row.sendPerDay === null || row.allowed === null
									? DEFAULT_AGENT_POLICY
									: readPolicy({
											sendPerDay: row.sendPerDay,
											allowed: row.allowed,
											approval: row.approval,
											webhookHosts: row.webhookHosts,
											anyRecipient: row.anyRecipient,
										})),
								...(!row.webhookHostsSeeded && { webhookHostsPending: true }),
							},
							addressPolicy: row.address
								? {
										maxLive: row.address.maxLive,
										maxDays: row.address.maxDays,
										domains: readDomains(row.address.domains),
									}
								: DEFAULT_AGENT_ADDRESS_POLICY,
							liveAddresses: live.get(row.memberId) ?? 0,
							paused:
								row.pausedAt === null ? null : { at: row.pausedAt.getTime(), by: row.pausedBy },
						};
						if (agent.grants.length === 0) {
							agent.grants = grantsByMember.get(row.memberId) ?? [];
						}
						agents.set(row.id, agent);
						if (row.key) {
							const grant = storedGrant(row.key.scope, row.key.recipients, row.key.mailboxId);
							if (!grant) continue;
							agent.keys.push({
								id: row.key.id,
								start: row.key.start,
								createdAt: row.key.createdAt.getTime(),
								lastUsedAt: row.key.lastUsedAt?.getTime() ?? null,
								expiresAt: row.key.expiresAt?.getTime() ?? null,
								...grant,
							});
						}
					}
					return ctx.json([...agents.values()].sort(byName));
				},
			),

			createAgent: createAuthEndpoint(
				"/agents/create",
				{
					method: "POST",
					body: NewAgent,
					// A key reads mail until it is revoked, even after the session that made it is gone,
					// so making one takes a recent sign-in: a stolen cookie can't leave a key behind.
					use: [freshSessionMiddleware],
				},
				async (ctx) => {
					const { organizationId, name } = ctx.body;
					await requireAdmin(organizationId, ctx.context.session.user.id);
					const grant = await checkedGrant(organizationId, null, ctx.body);
					const existing = await db
						.select({ n: count() })
						.from(member)
						.where(and(eq(member.organizationId, organizationId), eq(member.role, AGENT_ROLE)))
						.get();
					if ((existing?.n ?? 0) >= MAX_AGENTS_PER_WORKSPACE) {
						throw new APIError("BAD_REQUEST", {
							message: `A workspace can have ${MAX_AGENTS_PER_WORKSPACE} agents`,
						});
					}

					const agentId = crypto.randomUUID();
					const memberId = crypto.randomUUID();
					const now = new Date();
					await db.batch([
						db.insert(user).values({
							id: agentId,
							name,
							email: `${agentId}@${AGENT_EMAIL_DOMAIN}`,
							emailVerified: false,
							image: null,
							createdAt: now,
							updatedAt: now,
						}),
						db.insert(member).values({
							id: memberId,
							organizationId,
							userId: agentId,
							role: AGENT_ROLE,
							createdAt: now,
						}),
						// Its policy from the start, said outright: an agent without a row is one from
						// before agents sent on their own, whose mail all waits.
						db.insert(agentPolicy).values({
							memberId,
							sendPerDay: NEW_AGENT_POLICY.sendPerDay,
							allowed: JSON.stringify(NEW_AGENT_POLICY.allowed),
							approval: NEW_AGENT_POLICY.approval,
							webhookHostsSeeded: true,
							updatedBy: ctx.context.session.user.id,
							updatedAt: now,
						}),
					]);
					const key = await insertKey(agentId, organizationId, grant);
					// Together, so the log keeps them in this order.
					const by = { userId: ctx.context.session.user.id };
					const note = { workspaceId: organizationId, agentMemberId: memberId, by };
					await noteAgent(
						db,
						{ ...note, action: "agent.made", detail: name },
						{ ...note, action: "key.made", targetId: key.info.id, detail: key.info.start },
					);
					const agent: AgentInfo = {
						id: agentId,
						memberId,
						name,
						createdAt: now.getTime(),
						keys: [key.info],
						grants: [],
						policy: NEW_AGENT_POLICY,
						addressPolicy: DEFAULT_AGENT_ADDRESS_POLICY,
						liveAddresses: 0,
						paused: null,
					};
					return ctx.json({ agent, key: key.secret });
				},
			),

			updateAgent: createAuthEndpoint(
				"/agents/update",
				{
					method: "POST",
					body: AgentRenamed,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					await db
						.update(user)
						.set({ name: ctx.body.name, updatedAt: new Date() })
						.where(eq(user.id, agent.id))
						.run();
					if (ctx.body.name !== agent.name) {
						await noteChange(agent, ctx.context.session.user.id, "agent.renamed", {
							detail: ctx.body.name,
						});
					}
					return ctx.json({ id: agent.id, name: ctx.body.name });
				},
			),

			getAgentPolicy: createAuthEndpoint(
				"/agents/policy",
				{ method: "GET", query: OneAgent, use: [sessionMiddleware] },
				async (ctx) => {
					const agent = await agentForAdmin(ctx.query.agentId, ctx.context.session.user.id);
					return ctx.json(await settingsPolicy(db, agent.organizationId, agent.memberId));
				},
			),

			setAgentPolicy: createAuthEndpoint(
				"/agents/set-policy",
				{
					method: "POST",
					body: PolicyGiven,
					// Letting an agent mail more people without approval is as much a grant as a key, so a
					// stolen cookie can't do it either.
					use: [freshSessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					if (ctx.body.before) {
						const policy = await changePolicy(
							db,
							agent.memberId,
							ctx.body,
							ctx.body.before,
							ctx.context.session.user.id,
						);
						if (policy) {
							await noteChange(agent, ctx.context.session.user.id, "policy.changed", {
								detail: `${policy.anyRecipient ? "Any recipient and webhook host allowed." : "Target restrictions on."} ${policySummary(policy)} Webhook hosts: ${policy.webhookHosts.join(", ") || "none"}.`,
							});
						}
						return ctx.json({
							id: agent.id,
							policy: policy ?? (await agentPolicyOf(db, agent.memberId)),
						});
					}
					const entries = [...new Set(ctx.body.allowed)].sort();
					// Always one of the three from here on, so the row no longer reads as one from
					// before the choice: a person has now said what this agent may do.
					const approval = ctx.body.approval ?? approvalOfList(entries);
					if (approval === "unlisted" && entries.length === 0) {
						throw new APIError("BAD_REQUEST", {
							message:
								"List at least one address or domain its mail goes to on its own, or choose that all of it waits.",
						});
					}
					if (ctx.body.webhookHosts) {
						const current = await db
							.select({ seeded: agentPolicy.webhookHostsSeeded })
							.from(agentPolicy)
							.where(eq(agentPolicy.memberId, agent.memberId))
							.get();
						if (!current?.seeded)
							throw new APIError("CONFLICT", {
								message: "Load the existing webhook hosts before changing them.",
							});
					}
					const values = {
						sendPerDay: ctx.body.sendPerDay,
						allowed: JSON.stringify(entries),
						approval,
						anyRecipient: ctx.body.anyRecipient,
						...(ctx.body.webhookHosts && {
							webhookHosts: JSON.stringify([...new Set(ctx.body.webhookHosts)].sort()),
							webhookHostsSeeded: true,
						}),
						updatedBy: ctx.context.session.user.id,
						updatedAt: new Date(),
					};
					const stored = await db
						.insert(agentPolicy)
						.values({ memberId: agent.memberId, ...values })
						.onConflictDoUpdate({ target: agentPolicy.memberId, set: values })
						.returning()
						.get();
					if (!stored) throw new Error("Agent policy was not saved");
					const policy = readPolicy(stored);
					await noteChange(agent, ctx.context.session.user.id, "policy.changed", {
						detail: `${policy.anyRecipient ? "Any recipient and webhook host allowed." : "Target restrictions on."} ${policySummary(policy)} Webhook hosts: ${policy.webhookHosts.join(", ") || "none"}.`,
					});
					return ctx.json({ id: agent.id, policy });
				},
			),

			setAgentAddressPolicy: createAuthEndpoint(
				"/agents/set-address-policy",
				{
					method: "POST",
					body: AddressPolicyGiven,
					// Letting an agent take mail at addresses of its own is as much a grant as a key.
					use: [freshSessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					const domains = [...new Set(ctx.body.domains)].sort();
					const loaded = ctx.body.before;
					// Only domains the workspace has proved now. One proved later is given then.
					const proved =
						domains.length === 0
							? []
							: await db
									.select({ name: mailDomain.name })
									.from(mailDomain)
									.where(
										and(
											eq(mailDomain.organizationId, agent.organizationId),
											isNotNull(mailDomain.verifiedAt),
											inArray(mailDomain.name, domains),
										),
									)
									.all();
					if (proved.length !== domains.length) {
						throw new APIError("BAD_REQUEST", {
							message: "Choose among the domains this workspace has proved.",
						});
					}
					if (loaded) {
						const addressPolicy = await changeAddressPolicy(
							db,
							agent.memberId,
							{ maxLive: ctx.body.maxLive, maxDays: ctx.body.maxDays, domains },
							{ ...loaded, domains: [...new Set(loaded.domains)].sort() },
							ctx.context.session.user.id,
						);
						if (addressPolicy) {
							await noteChange(agent, ctx.context.session.user.id, "address-policy.changed", {
								detail: addressPolicySummary(addressPolicy),
							});
						}
						return ctx.json({
							id: agent.id,
							addressPolicy: addressPolicy ?? (await addressPolicyOf(db, agent.memberId)),
						});
					}
					const values = {
						maxLive: ctx.body.maxLive,
						maxDays: ctx.body.maxDays,
						domains: JSON.stringify(domains),
						updatedBy: ctx.context.session.user.id,
						updatedAt: new Date(),
					};
					await db
						.insert(agentAddressPolicy)
						.values({ memberId: agent.memberId, ...values })
						.onConflictDoUpdate({ target: agentAddressPolicy.memberId, set: values })
						.run();
					const addressPolicy: AgentAddressPolicy = {
						maxLive: ctx.body.maxLive,
						maxDays: ctx.body.maxDays,
						domains,
					};
					await noteChange(agent, ctx.context.session.user.id, "address-policy.changed", {
						detail: addressPolicySummary(addressPolicy),
					});
					return ctx.json({ id: agent.id, addressPolicy });
				},
			),

			pauseAgent: createAuthEndpoint(
				"/agents/pause",
				{
					method: "POST",
					body: OneAgent,
					// Stopping an agent takes nothing from anyone, so it needs no recent sign-in: it
					// should be quick.
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					// Paused again, it stays paused as it first was.
					const { meta } = await db
						.insert(agentPause)
						.values({
							memberId: agent.memberId,
							pausedBy: ctx.context.session.user.id,
							pausedAt: new Date(),
						})
						.onConflictDoNothing()
						.run();
					if (meta.changes > 0) {
						await noteChange(agent, ctx.context.session.user.id, "agent.paused");
					}
					return ctx.json({ id: agent.id, paused: await pauseOf(agent.memberId) });
				},
			),

			resumeAgent: createAuthEndpoint(
				"/agents/resume",
				{
					method: "POST",
					body: OneAgent,
					// It gives the agent's keys back, as much a grant as a new key.
					use: [freshSessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					const { meta } = await db
						.delete(agentPause)
						.where(eq(agentPause.memberId, agent.memberId))
						.run();
					if (meta.changes > 0) {
						await noteChange(agent, ctx.context.session.user.id, "agent.resumed");
					}
					return ctx.json({ id: agent.id, paused: null });
				},
			),

			createAgentKey: createAuthEndpoint(
				"/agents/create-key",
				{
					method: "POST",
					body: NewKey,
					use: [freshSessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					const keys = await db
						.select({ n: count() })
						.from(agentKey)
						.where(eq(agentKey.userId, agent.id))
						.get();
					if ((keys?.n ?? 0) >= MAX_KEYS_PER_AGENT) {
						throw new APIError("BAD_REQUEST", {
							message: `An agent can have ${MAX_KEYS_PER_AGENT} keys. Revoke one first.`,
						});
					}
					const grant = await checkedGrant(agent.organizationId, agent.memberId, ctx.body);
					const key = await insertKey(agent.id, agent.organizationId, grant);
					await noteChange(agent, ctx.context.session.user.id, "key.made", {
						targetId: key.info.id,
						detail: key.info.start,
					});
					return ctx.json({ key: key.info, secret: key.secret });
				},
			),

			revokeAgentKey: createAuthEndpoint(
				"/agents/revoke-key",
				{
					method: "POST",
					body: OneKey,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const key = await db
						.select({
							id: agentKey.id,
							organizationId: agentKey.organizationId,
							start: agentKey.start,
							memberId: member.id,
						})
						.from(agentKey)
						.leftJoin(
							member,
							and(
								eq(member.userId, agentKey.userId),
								eq(member.organizationId, agentKey.organizationId),
							),
						)
						.where(eq(agentKey.id, ctx.body.keyId))
						.get();
					if (!key) throw new APIError("NOT_FOUND", { message: "That key was revoked" });
					await requireAdmin(key.organizationId, ctx.context.session.user.id);
					await db.delete(agentKey).where(eq(agentKey.id, key.id)).run();
					if (key.memberId) {
						const agent = { memberId: key.memberId, organizationId: key.organizationId };
						await noteChange(agent, ctx.context.session.user.id, "key.revoked", {
							targetId: key.id,
							detail: key.start,
						});
					}
					// The webhooks made with it go with it, as whoever held it may have made them.
					const { removeKeyWebhooks } = await import("../webhooks");
					await removeKeyWebhooks(key.organizationId, key.id);
					return ctx.json({ id: key.id });
				},
			),

			revokeAgentOAuthGrant: createAuthEndpoint(
				"/agents/revoke-oauth-grant",
				{
					method: "POST",
					body: OneGrant,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					const consent = await db
						.select({ id: schema.oauthConsent.id, clientId: schema.oauthConsent.clientId })
						.from(schema.oauthConsent)
						.where(
							and(
								eq(schema.oauthConsent.id, ctx.body.consentId),
								eq(schema.oauthConsent.referenceId, agent.memberId),
							),
						)
						.get();
					if (!consent) throw new APIError("NOT_FOUND", { message: "That grant was revoked" });
					const tokenRows = and(
						eq(schema.oauthAccessToken.clientId, consent.clientId),
						eq(schema.oauthAccessToken.referenceId, agent.memberId),
					);
					const refreshRows = and(
						eq(schema.oauthRefreshToken.clientId, consent.clientId),
						eq(schema.oauthRefreshToken.referenceId, agent.memberId),
					);
					await db.batch([
						db.delete(schema.oauthAccessToken).where(tokenRows),
						db.delete(schema.oauthRefreshToken).where(refreshRows),
						db.delete(schema.oauthConsent).where(eq(schema.oauthConsent.id, consent.id)),
					]);
					await noteChange(agent, ctx.context.session.user.id, "grant.revoked", {
						targetId: consent.id,
						detail: consent.clientId,
					});
					// Webhooks made under this exact grant go with it, as a pasted key's do with it.
					const { removeKeyWebhooks } = await import("../webhooks");
					await removeKeyWebhooks(agent.organizationId, `oauth:${consent.id}`);
					return ctx.json({ id: consent.id });
				},
			),

			deleteAgent: createAuthEndpoint(
				"/agents/delete",
				{
					method: "POST",
					body: OneAgent,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					// The account goes with its membership, keys and the mailboxes it was given.
					await db.batch([
						db.delete(agentKey).where(eq(agentKey.userId, agent.id)),
						db.delete(member).where(eq(member.userId, agent.id)),
						db.delete(user).where(eq(user.id, agent.id)),
					]);
					// And the webhooks it made for itself. Imported here, as the webhooks object reads
					// this module.
					const { removeAgentWebhooks } = await import("../webhooks");
					await removeAgentWebhooks(agent.organizationId, agent.memberId);
					// Its log too, as no page shows it once the agent is gone.
					await dropAgentLog(db, agent.organizationId, agent.memberId);
					return ctx.json({ id: agent.id });
				},
			),
		},

		hooks: {
			before: [
				{
					// Nobody signs up, signs in, recovers, verifies or is invited under an agent's
					// address, and no one takes one as their own.
					matcher: (ctx) => EMAIL_FIELDS.has(ctx.path ?? ""),
					handler: createAuthMiddleware(async (ctx) => {
						const field = EMAIL_FIELDS.get(ctx.path) ?? "email";
						const email: unknown = ctx.body?.[field];
						if (typeof email === "string" && isAgentEmail(email)) {
							throw new APIError("BAD_REQUEST", {
								message: "That address belongs to an agent",
							});
						}
					}),
				},
				{
					// Agents are managed in their own settings, where deleting one also revokes its keys.
					// An agent's role never changes: as an admin, a key would manage the workspace.
					matcher: (ctx) =>
						ctx.path === "/organization/update-member-role" ||
						ctx.path === "/organization/remove-member",
					handler: createAuthMiddleware(async (ctx) => {
						const memberId: unknown = ctx.body?.memberId ?? ctx.body?.memberIdOrEmail;
						if (typeof memberId !== "string") return;
						const target = await db
							.select({ role: member.role, email: user.email })
							.from(member)
							.innerJoin(user, eq(member.userId, user.id))
							.where(or(eq(member.id, memberId), eq(user.email, memberId.trim().toLowerCase())))
							.all();
						if (target.some(isAgentMember)) {
							throw new APIError("FORBIDDEN", {
								message: "Manage agents in the workspace's agent settings",
							});
						}
					}),
				},
			],
			after: [
				{
					// A deleted workspace takes its agents' memberships and keys with it. The agents
					// themselves belonged nowhere else, so they go too.
					matcher: (ctx) => ctx.path === "/organization/delete",
					handler: createAuthMiddleware(() => deleteOrphanedAgents(db)),
				},
			],
		},

		rateLimit: [
			// Each key is a credential; nobody needs many.
			{ pathMatcher: (path) => path === "/agents/create", window: 60, max: 10 },
			{ pathMatcher: (path) => path === "/agents/create-key", window: 60, max: 20 },
		],
	} satisfies BetterAuthPlugin;
}

/** Paths that take an address, and the body field it is in. */
const EMAIL_FIELDS: ReadonlyMap<string, string> = new Map([
	["/sign-up/email", "email"],
	["/sign-in/email", "email"],
	["/request-password-reset", "email"],
	["/send-verification-email", "email"],
	["/change-email", "newEmail"],
	["/organization/invite-member", "email"],
]);
