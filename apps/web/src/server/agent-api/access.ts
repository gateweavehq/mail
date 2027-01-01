import { eq } from "drizzle-orm";
import type { AgentLogAction } from "../../lib/agent-log";
import { currentCaller } from "../access";
import { noteAgent } from "../agent-log";
import { audienceStub } from "../audience";
import { db } from "../auth";
import { findAgentByCredential } from "../auth/agent-credentials";
import { AGENT_PAUSED, findAgentByKey, isAgentKey, settingsPolicy } from "../auth/agents";
import { schema } from "../db";
import { listDirectory } from "../directory";
import { addressPolicyOf } from "../directory/agent-address-store";
import { type AgentAddressAction, agentAddressesAnswer } from "../directory/agent-addresses";
import {
	listMessages,
	listThreads,
	openAttachment,
	openMessage,
	openThread,
} from "../mailbox/read";
import { type OutboxAction, outboxAnswer } from "../mailbox/send";
import { appOrigin } from "../origin";
import { allowAgentWait } from "../rate-limit";
import type { Asker, Refused } from "../webhooks";
import { webhooksStub } from "../webhooks";
import { AGENT_KEY_EXPIRED, CODES_ONLY, DRAFT_REPLIES_ONLY, type KeyGrantInfo } from "./key-grant";
import { type AgentWebhookPatch, type Answer, ApiError, type MailAccess } from "./mail-access";

/** What an agent is told when its key no longer works. */
const REVOKED = "That agent key doesn't work: it was revoked, or its agent deleted.";

export { AGENT_KEY_EXPIRED, type KeyGrantInfo, keyRefusal } from "./key-grant";

/** Why a request has no agent to act for: no key at all, one that doesn't work, or a paused one. */
export type NoAgent =
	| { hadKey: false }
	| { hadKey: true; paused: boolean; expired?: undefined }
	| { hadKey: true; expired: true; paused?: undefined };

/**
 * The agent whose key a request bears as its bearer token, with the key, or why there is none.
 * Session cookies never count here.
 */
export async function agentOfRequest(
	request: Request,
): Promise<({ key: string; userId: string; slug: string } & KeyGrantInfo) | NoAgent> {
	const key = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
	if (key === undefined) return { hadKey: false };
	const agent = isAgentKey(key) ? await findAgentByKey(db, key) : null;
	if (!agent) return { hadKey: true, paused: false };
	if ("expired" in agent) return { hadKey: true, expired: true };
	if ("paused" in agent) return { hadKey: true, paused: true };
	const { keyId: _keyId, workspaceId: _workspaceId, ...verified } = agent;
	return { key, ...verified };
}

/** What a request without an agent to act for is told, and with which status. */
export function noAgentAnswer(
	why: NoAgent,
	without: string,
): { error: string; status: 401 | 403; challenge: string } {
	if (why.hadKey && why.expired) {
		return {
			error: AGENT_KEY_EXPIRED,
			status: 401,
			challenge: 'Bearer realm="Gateweave Mail", error="invalid_token"',
		};
	}
	if (why.hadKey && why.paused) {
		return { error: AGENT_PAUSED, status: 403, challenge: 'Bearer realm="Gateweave Mail"' };
	}
	return why.hadKey
		? {
				error: REVOKED,
				status: 401,
				challenge: 'Bearer realm="Gateweave Mail", error="invalid_token"',
			}
		: { error: without, status: 401, challenge: 'Bearer realm="Gateweave Mail"' };
}

/**
 * What the agent with this key may do, in its workspace, as its own routes let it. Every call goes
 * through the functions those routes call, and they read the request's own `Authorization` through
 * `currentCaller`: the key, which the gateway checked, is all that decides.
 */
export function accessFor(
	slug: string,
	key: string,
	grant: KeyGrantInfo = { scope: "full", recipients: null },
): MailAccess {
	const draftOnly = grant.scope === "draft-replies";
	const internal = {
		permitCodesOnly: grant.scope === "codes",
		permitDraftReplies: draftOnly,
		// The gateway verified this credential before the call; direct reads must not fall back
		// to whatever cookies or bearer token the outer request carried.
		credential: key,
	};
	// Sends and address changes keep their own scoped permission decisions. What must travel is
	// only which credential the gateway verified, never a wider verification-code or draft grant.
	const verified = { credential: key };
	/**
	 * Whether the agent was paused since the request began. A route finds no caller then, as for a
	 * key revoked, so this tells the agent which it was: a paused one keeps its key.
	 */
	const pausedSince = async () => {
		const agent = await findAgentByCredential(db, key);
		return agent !== null && "paused" in agent;
	};
	const caller = async () => {
		const found = await currentCaller(slug, internal);
		if (!found) {
			if (await pausedSince()) throw new ApiError(AGENT_PAUSED, 403);
			// Revoked since the request began, or its agent removed.
			throw new ApiError(REVOKED, 401);
		}
		return found.membership;
	};
	/** A page a route gave, or none: as the agent may no longer read it, or as it was paused. */
	const unlessPaused = async <T>(page: T | null): Promise<T | null> => {
		if (page === null && (await pausedSince())) throw new ApiError(AGENT_PAUSED, 403);
		return page;
	};
	/** Asks one of the agent's routes, with its key, as its own request would. */
	const ask = async (
		path: string,
		answerOf: (request: Request) => Promise<Response>,
		body: unknown,
	): Promise<Answer> => {
		const request = new Request(`${appOrigin()}${path}`, {
			method: body === null ? "GET" : "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			...(body === null ? {} : { body: JSON.stringify(body) }),
		});
		const response = await answerOf(request);
		if ((response.status === 401 || response.status === 404) && (await pausedSince())) {
			return { status: 403, body: { ok: false, error: AGENT_PAUSED } };
		}
		return {
			status: response.status,
			body: (await response.json().catch(() => ({}))) as Record<string, unknown>,
		};
	};
	const mailboxPath = (mailboxId: string, rest: string) =>
		`/api/mail/${encodeURIComponent(slug)}/${encodeURIComponent(mailboxId)}/${rest}`;
	/** The workspace's webhooks object, asked as this agent with this key, for its own only. */
	const hooks = async () => {
		const [{ workspaceId, memberId }, agent] = await Promise.all([
			caller(),
			findAgentByCredential(db, key),
		]);
		if (!agent) throw new ApiError(REVOKED, 401);
		// Paused or expired after `caller` looked.
		if ("expired" in agent) throw new ApiError(AGENT_KEY_EXPIRED, 401);
		if ("paused" in agent) throw new ApiError(AGENT_PAUSED, 403);
		const asker: Asker = { agent: memberId, key: agent.keyId };
		/** Notes in the agent's log what it did to one of its webhooks. */
		const note = (action: AgentLogAction, id: string | null, detail: string | null = null) =>
			noteAgent(db, {
				workspaceId,
				agentMemberId: memberId,
				by: "agent",
				action,
				targetId: id,
				detail,
			});
		return {
			stub: webhooksStub(workspaceId),
			asker,
			link: { workspaceId, slug, origin: appOrigin() },
			note,
			async refusal(result: Refused, id: string | null = null) {
				if (result.refusedHost !== undefined) await note("webhook.refused", id, result.refusedHost);
				return new ApiError(result.error, result.status);
			},
		};
	};

	const access: MailAccess = {
		listsMailboxes: grant.scope === "full",
		keyRecipients() {
			return grant.recipients;
		},
		async mailboxes() {
			const { workspaceId, memberId, role } = await caller();
			const now = Date.now();
			const { mailboxAccess } = schema;
			const [directory, grants] = await Promise.all([
				listDirectory(db, workspaceId, { memberId, role }),
				db
					.select({ mailboxId: mailboxAccess.mailboxId, send: mailboxAccess.send })
					.from(mailboxAccess)
					.where(eq(mailboxAccess.memberId, memberId))
					.all(),
			]);
			const sends = new Set(grants.filter((grant) => grant.send).map((grant) => grant.mailboxId));
			return directory.mailboxes
				.filter((box) => !draftOnly || box.id === grant.mailboxId)
				.map((box) => ({
					id: box.id,
					name: box.name,
					addresses: box.addresses
						.filter(
							(address) =>
								address.domainProved && (address.expiresAt === null || address.expiresAt > now),
						)
						.map(({ id, address, expiresAt }) => ({ id, address, expiresAt })),
					maySend: !draftOnly && sends.has(box.id),
				}));
		},
		async policies() {
			const { memberId, workspaceId } = await caller();
			const [sending, addresses] = await Promise.all([
				settingsPolicy(db, workspaceId, memberId),
				addressPolicyOf(db, memberId),
			]);
			return { sending, addresses };
		},
		async startWait() {
			const { memberId } = await caller();
			return allowAgentWait(memberId);
		},
		verificationMessages: async (mailboxId, before) =>
			unlessPaused(await listMessages(slug, mailboxId, before, internal)),
		verificationMessage: async (mailboxId, messageId) =>
			unlessPaused(await openMessage(slug, mailboxId, messageId, "code.read", internal)),
		messages: async (mailboxId, before) =>
			unlessPaused(await listMessages(slug, mailboxId, before, internal)),
		threads: async (mailboxId, before, query) =>
			unlessPaused(await listThreads(slug, mailboxId, before, query, internal)),
		thread: async (mailboxId, threadId, before) =>
			unlessPaused(await openThread(slug, mailboxId, threadId, before, internal)),
		message: async (mailboxId, messageId, reading) =>
			unlessPaused(await openMessage(slug, mailboxId, messageId, reading, internal)),
		attachment: async (mailboxId, messageId, index, maxBytes) =>
			unlessPaused(await openAttachment(slug, mailboxId, messageId, index, maxBytes, internal)),
		addresses: (mailboxId, action: AgentAddressAction | null) =>
			ask(
				mailboxPath(mailboxId, "addresses"),
				(request) => agentAddressesAnswer(request, slug, mailboxId, verified),
				action,
			),
		outbox: (mailboxId, action: OutboxAction, reply) =>
			ask(
				mailboxPath(mailboxId, "outbox"),
				// Handed over as it is, as a message's files would be written out and read again.
				(request) => outboxAnswer(request, slug, mailboxId, action, reply, undefined, verified),
				{},
			),
		async webhooks() {
			const { stub, asker } = await hooks();
			return stub.list(asker);
		},
		async createWebhook(fields) {
			const { stub, asker, link, note, refusal } = await hooks();
			const made = await stub.create(link, fields, asker);
			if (!made.ok) throw await refusal(made);
			// Its host, as a URL's path or query can hold a token of the receiver's.
			await note("webhook.made", made.webhook.id, new URL(made.webhook.url).host);
			return { webhook: made.webhook, secret: made.secret };
		},
		async updateWebhook(id, patch, renew) {
			const { stub, asker, link, note, refusal } = await hooks();
			const changed = await stub.update(link, id, patch, asker, renew);
			if (!changed.ok) throw await refusal(changed, id);
			await note("webhook.changed", id, webhookChange(patch, renew));
			return { webhook: changed.webhook, secret: changed.secret };
		},
		async deleteWebhook(id) {
			const { stub, asker, note, refusal } = await hooks();
			const removed = await stub.remove(id, asker);
			if (!removed.ok) throw await refusal(removed, id);
			await note("webhook.deleted", id);
		},
		async testWebhook(id) {
			const { stub, asker, link, note, refusal } = await hooks();
			const queued = await stub.test(link, id, asker);
			if (!queued.ok) throw await refusal(queued, id);
			await note("webhook.tested", id);
		},
		// Read as the key's workspace, which `caller` checks, a paused agent's too.
		async templates() {
			const { workspaceId } = await caller();
			return audienceStub(workspaceId).list();
		},
		async template(name, version) {
			const { workspaceId } = await caller();
			return audienceStub(workspaceId).find(name, version);
		},
	};
	if (grant.scope === "full") return access;
	const blocked = async (): Promise<never> => {
		throw new ApiError(draftOnly ? DRAFT_REPLIES_ONLY : CODES_ONLY, 403);
	};
	// Only the verification path remains: mailbox selection, bounded waiting, message metadata,
	// and opening the matched message for its code. Everything that reads or writes more is blocked
	// inside the access layer too, not only by REST or MCP dispatch; those generic reads also keep
	// the key's default, refused authorization rather than the internal verification permission.
	const restricted = {
		...access,
		policies: blocked,
		threads: blocked,
		thread: blocked,
		messages: blocked,
		message: blocked,
		attachment: blocked,
		addresses: blocked,
		outbox: blocked,
		webhooks: blocked,
		createWebhook: blocked,
		updateWebhook: blocked,
		deleteWebhook: blocked,
		testWebhook: blocked,
		templates: blocked,
		template: blocked,
	};
	if (!draftOnly) return restricted;
	return {
		...restricted,
		startWait: blocked,
		verificationMessages: blocked,
		verificationMessage: blocked,
		message: async (mailboxId, messageId, reading) =>
			unlessPaused(await openMessage(slug, mailboxId, messageId, reading, internal)),
		suggestReply: (mailboxId, messageId, text, draftId) =>
			ask(
				mailboxPath(mailboxId, "outbox"),
				(request) =>
					outboxAnswer(
						request,
						slug,
						mailboxId,
						undefined,
						undefined,
						{
							messageId,
							text,
							draftId,
						},
						verified,
					),
				{},
			),
	};
}

/** What a change to a webhook was, in a few words, for the agent's log. */
export function webhookChange(patch: AgentWebhookPatch, renew: boolean): string {
	const said = [
		patch.url !== undefined && `where it goes: ${new URL(patch.url).host}`,
		patch.events !== undefined && "what it hears of",
		patch.mailboxIds !== undefined && "its mailboxes",
		patch.active === false && "paused",
		patch.active === true && "resumed",
		renew && "a new secret",
	];
	return said.filter((part) => part !== false).join(", ");
}
