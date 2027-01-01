import { DurableObject } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";
import { canReadMailbox } from "../../lib/roles";
import type { WebhookFields, WebhookPatchFields } from "../../lib/webhook-input";
import {
	MAX_AGENT_WEBHOOKS,
	MAX_WEBHOOKS,
	type SentEventType,
	WEBHOOK_TEST_EVENT,
	type Webhook,
	type WebhookActor,
	type WebhookDelivery,
	type WebhookEventType,
	type WebhookPayload,
} from "../../lib/webhooks";
import { SENT_UNTRUSTED, UNTRUSTED } from "../agent-api/untrusted";
import { agentKeyExpired, isAgentMembership, pausedAmong } from "../auth/agents";
import { consentsStillApproved } from "../auth/grants";
import { type BackupRow, readForBackup } from "../backup-read";
import { createDb, schema } from "../db";
import { countAlarmStep } from "../jobs";
import type { SentFacts } from "../mailbox/events";
import { decoded, sender } from "../mailbox/people";
import { keysDone } from "../reseal-state";
import { isSealer, type Sealer, sealerFor } from "../secrets";
import { secretsKeys } from "../secrets-key";
import { toRole } from "../workspaces";
import { migrate } from "./schema";
import {
	attempt,
	DELIVERY_RETENTION_MS,
	DELIVERY_TIMEOUT_MS,
	newSecret,
	type Outcome,
	RETRY_DELAYS_MS,
	SECRET_PREFIX,
	secretStart,
	urlRefusal,
} from "./signing";
import { webhookHost, webhookTargets } from "./targets";

/**
 * What a mailbox hands over of mail it stored, or of mail it sends. Header values are as written,
 * not decoded. Each has its own id: the same each time the mailbox hands it over, so it is queued
 * once.
 */
export type MailEvent = ReceivedEvent | SentEvent;

export interface ReceivedEvent {
	id: string;
	type: "message.received";
	message: {
		id: string;
		threadId: string;
		arrivedAt: number;
		from: string | null;
		subject: string | null;
		date: string | null;
		envelopeTo: string;
		size: number;
		dmarc: string | null;
		verifiedDomain: string | null;
	};
}

export interface SentEvent {
	id: string;
	type: SentEventType;
	/** When it happened. */
	at: number;
	sent: SentFacts;
}

/** A member as the workspace has them now, for naming who wrote, approved or rejected mail. */
type Known = { name: string; agent: boolean };

/** D1 binds at most 100 values in a statement; a few are the workspace's. */
const IDS_AT_ONCE = 90;

/** What the gateway knows of the workspace a change is for, and where people reach the app. */
export interface WebhookLink {
	workspaceId: string;
	slug: string;
	origin: string;
}

export type Refused = {
	ok: false;
	status: 400 | 403 | 404 | 409;
	error: string;
	refusedHost?: string;
};

/**
 * Who asks: an owner or admin, for every webhook of the workspace, or an agent, for its own, with
 * the key it asks with.
 */
export type Asker = { admin: true; userId?: string } | { agent: string; key: string };

const agentOf = (asker: Asker): string | null => ("agent" in asker ? asker.agent : null);

/** What an admin may not do to a webhook an agent made for itself. */
const AGENTS_OWN =
	"Only the agent that made this webhook can change where it goes and what it hears. You can pause, test or delete it.";
const AGENTS_SECRET = "Only the agent that made this webhook can give it a new secret.";
const ADMINS_PAUSE = "An admin paused this webhook, so only an admin can resume it.";
/** Why an agent's own delivery goes no further. */
const KEY_GONE = "The key that made the webhook was revoked.";
const KEY_EXPIRED = "The key that made the webhook has expired.";
const APPROVAL_ENDED = "Whoever approved the agent's client is no longer an admin.";
const PAUSED = "The agent was paused.";
const UNREAD = "The agent may no longer read that mailbox.";
/** How long what D1 said of agents' keys and mailboxes counts, while a round of deliveries goes. */
const READERS_FRESH_MS = 10_000;

type Fields = WebhookFields;
type Patch = WebhookPatchFields;

/** How many of each webhook's deliveries the settings page shows. */
const RECENT_DELIVERIES = 10;
/** How many deliveries one round of the alarm sends, and how many at once. */
const BATCH_SIZE = 50;
const CONCURRENCY = 10;
/** How long a claimed delivery is left alone while it is sent, should this object stop meanwhile. */
const CLAIM_MS = DELIVERY_TIMEOUT_MS + 60_000;
/** How soon the alarm runs again when D1 didn't answer it. */
const D1_RETRY_MS = 60_000;
/** Why a delivery wasn't sent when its webhook's secret wouldn't open. Retried, as the key may come back. */
const SECRET_LOST =
	"The webhook's secret can't be opened: this server no longer has the SECRETS_KEY it was sealed with. Give the webhook a new secret.";

/** Where a webhook's secret is sealed: the seal names it, so that it opens for no other row. */
const secretPlace = (id: string) => `webhook.${id}.secret`;

/**
 * What the object holds after sealing its secrets under the current `SECRETS_KEY`: how many still
 * need the previous one, and how many open with neither. `keys` names the current and previous
 * keys it judged by (`keysDone`), or is null when it has no previous key: an object that runs with
 * other keys than the one asking, as during a deploy, hasn't said anything about the asker's.
 */
export interface SecretsStatus {
	left: number;
	unopened: number;
	/** Sealed again from under another key since the object woke, which seals too (AGT-420). */
	resealed: number;
	keys: string | null;
	/** True when there is a current key but no sealer could be made from it (AGT-420). */
	unsealable?: true;
}

// Types, not interfaces, so that SQLite's rows can be read as them.
type WebhookRow = {
	id: string;
	url: string;
	events: string;
	mailboxIds: string | null;
	active: number;
	/** Sealed under SECRETS_KEY, or as made when the deployment has none (see `#stored`). */
	secret: string;
	secretStart: string;
	agentMemberId: string | null;
	agentKeyId: string | null;
	addedBy: string | null;
	pausedByAdmin: number;
	createdAt: number;
	updatedAt: number;
};

/** An active webhook, as `accept` reads it. */
type Listening = {
	id: string;
	events: WebhookEventType[];
	agent: string | null;
	key: string | null;
};

/**
 * Of some agents' keys, those that still work; of some agents and mailboxes, as `pair` names them,
 * where the agent may read the mailbox now; and of those agents, the ones paused.
 */
type Readers = {
	keys: Set<string>;
	/** Of `keys`, those past their expiry. Their webhooks stay, and hear nothing. */
	expired: Set<string>;
	/** Of `keys`, the grants whose approver is no longer an admin. */
	ended: Set<string>;
	reading: Set<string>;
	paused: Set<string>;
};

type DeliveryRow = {
	id: string;
	webhookId: string;
	event: string;
	status: string;
	attempts: number;
	responseStatus: number | null;
	error: string | null;
	nextAttemptAt: number | null;
	createdAt: number;
	updatedAt: number;
};

type Claim = {
	id: string;
	/** This round's mark on the delivery: what it records counts only while the mark is still there. */
	token: string;
	attempts: number;
	mailboxId: string | null;
	agent: string | null;
	key: string | null;
};

const WEBHOOK_COLUMNS = `id, url, events, mailbox_ids AS mailboxIds, active, secret,
	secret_start AS secretStart,
	agent_member_id AS agentMemberId, agent_key_id AS agentKeyId, paused_by_admin AS pausedByAdmin,
	added_by AS addedBy, created_at AS createdAt, updated_at AS updatedAt`;
const DELIVERY_COLUMNS = `id, webhook_id AS webhookId, event, status, attempts,
	response_status AS responseStatus, error, next_attempt_at AS nextAttemptAt,
	created_at AS createdAt, updated_at AS updatedAt`;

const refused = (status: Refused["status"], error: string): Refused => ({
	ok: false,
	status,
	error,
});

/** The exact host must be an allowed domain; a single email address grants no webhook access. */
function refusedTarget(url: string, targets: string[] | null): Refused | null {
	if (!URL.canParse(url)) return refused(400, "Enter an http or https URL.");
	if (targets === null) return null;
	const host = webhookHost(url);
	if (targets.includes(host)) return null;
	return {
		ok: false,
		status: 403,
		refusedHost: host,
		error: `Webhook host ${host} is not allowed. Ask an owner or admin to add ${host} to the agent's webhook hosts or turn off target restrictions for this agent.`,
	};
}

/**
 * A workspace's webhooks, with their secrets, and the deliveries on their way to them. Mailboxes
 * hand it what they stored, from an outbox of their own; it queues one delivery for each webhook
 * that listens, and sends them from its alarm, retrying for about 17 hours. Only the Worker reaches
 * it: the gateway, after checking that an owner or admin asks; the agent API, for an agent's own,
 * with the agent's key; and the workspace's mailboxes.
 */
export class Webhooks extends DurableObject<Cloudflare.Env> {
	#resealed = 0;

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		migrate(ctx.storage);
		// Secrets kept as made, from before they were sealed or while the deployment had no key, and
		// those under the key before the current one, are sealed under the current one as it wakes.
		void ctx.blockConcurrencyWhile(async () => {
			try {
				await this.#sealSecrets();
			} catch (error) {
				// Waking goes on: what isn't sealed now is sealed the next time, or by the daily run.
				console.error("webhooks: sealing secrets as the object woke failed", {
					name: error instanceof Error ? error.name : "unknown",
				});
			}
		});
	}

	/**
	 * Seals what secrets need it, as waking does, and says what is left: for the daily run, which
	 * asks each workspace's object after `SECRETS_KEY` changed (`resealWebhooks`).
	 */
	async secretsStatus(): Promise<SecretsStatus> {
		return this.#sealSecrets();
	}

	/** Reads for Gateweave Backup, run together and rolled back (`../backup-read.ts`). */
	backupRead(statements: unknown): BackupRow[][] {
		return readForBackup(this.ctx.storage, statements);
	}

	/** The webhooks the asker may see, oldest first, with each one's latest deliveries. */
	list(asker: Asker): { webhooks: Webhook[]; deliveries: WebhookDelivery[] } {
		const sql = this.ctx.storage.sql;
		const agent = agentOf(asker);
		const rows = (
			agent === null
				? sql.exec<WebhookRow>(`SELECT ${WEBHOOK_COLUMNS} FROM webhook ORDER BY created_at, id`)
				: sql.exec<WebhookRow>(
						`SELECT ${WEBHOOK_COLUMNS} FROM webhook WHERE agent_member_id = ?
						ORDER BY created_at, id`,
						agent,
					)
		).toArray();
		const deliveries = rows.flatMap((row) =>
			sql
				.exec<DeliveryRow>(
					`SELECT ${DELIVERY_COLUMNS} FROM delivery WHERE webhook_id = ?
					ORDER BY created_at DESC, id LIMIT ?`,
					row.id,
					RECENT_DELIVERIES,
				)
				.toArray()
				.map(toDelivery),
		);
		return { webhooks: rows.map(toWebhook), deliveries };
	}

	/**
	 * Adds a webhook, with a new secret that only this answer gives: the workspace's own for an
	 * admin, the agent's own for an agent, which lasts as long as the key it was made with. Each kind
	 * counts against its own limit.
	 */
	async create(
		link: WebhookLink,
		fields: Fields,
		asker: Asker,
	): Promise<{ ok: true; webhook: Webhook; secret: string } | Refused> {
		const target = refusedTarget(fields.url, await this.#targets(asker));
		if (target) return target;
		const refusal = this.#urlRefusal(fields.url, link, asker);
		if (refusal) return refused(400, refusal);
		const sql = this.ctx.storage.sql;
		const id = crypto.randomUUID();
		const secret = newSecret();
		// Sealed before the write, which stays one synchronous step.
		const stored = await this.#stored(id, secret);
		const now = Date.now();
		const agent = agentOf(asker);
		const key = "key" in asker ? asker.key : null;
		return this.ctx.storage.transactionSync(() => {
			const { n } = sql
				.exec<{ n: number }>("SELECT count(*) AS n FROM webhook WHERE agent_member_id IS ?", agent)
				.one();
			if (agent === null && n >= MAX_WEBHOOKS) {
				return refused(409, `A workspace can have at most ${MAX_WEBHOOKS} webhooks.`);
			}
			if (agent !== null && n >= MAX_AGENT_WEBHOOKS) {
				return refused(409, `An agent can have at most ${MAX_AGENT_WEBHOOKS} webhooks of its own.`);
			}
			// WEB-342: the same webhook again, as when the answer to adding it was lost, is not a second
			// one that tells the same URL everything twice. In this same step, so two at once add one.
			const same = sameWebhook(
				sql
					.exec<{ id: string; url: string; events: string; mailboxIds: string | null }>(
						"SELECT id, url, events, mailbox_ids AS mailboxIds FROM webhook WHERE agent_member_id IS ? AND url = ?",
						agent,
						fields.url,
					)
					.toArray(),
				fields,
			);
			if (same) {
				return refused(
					409,
					`A webhook to this URL for these events already exists (${same}). Its secret was shown when it was added; renew it there if it is lost.`,
				);
			}
			this.#remember(link, asker);
			sql.exec(
				`INSERT INTO webhook (id, url, events, mailbox_ids, active, secret, secret_start,
					agent_member_id, agent_key_id, added_by, created_at, updated_at)
				VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				fields.url,
				JSON.stringify(fields.events),
				fields.mailboxIds === null ? null : JSON.stringify(fields.mailboxIds),
				stored,
				secretStart(secret),
				agent,
				key,
				"userId" in asker ? (asker.userId ?? null) : null,
				now,
				now,
			);
			const row = this.#row(id);
			if (!row) throw new Error("The webhook just added isn't there");
			return { ok: true as const, webhook: toWebhook(row), secret };
		});
	}

	/**
	 * Changes a webhook. Of what it had yet to deliver, it drops what it no longer wants: everything
	 * once it is paused, and what tells of a mailbox or an event it no longer hears. A new URL takes
	 * the rest. With `renew`, it gets a new secret too, which only this answer gives. An admin only
	 * pauses, resumes or tests one an agent made for itself, and the agent can't resume what an
	 * admin paused.
	 */
	async update(
		link: WebhookLink,
		id: string,
		patch: Patch,
		asker: Asker,
		renew = false,
	): Promise<{ ok: true; webhook: Webhook; secret: string | null } | Refused> {
		const sql = this.ctx.storage.sql;
		const secret = renew ? newSecret() : null;
		const stored = secret === null ? null : await this.#stored(id, secret);
		const changesTarget = (row: WebhookRow) =>
			(patch.url !== undefined && patch.url !== row.url) || (patch.active === true && !row.active);
		const before = this.#row(id, asker);
		if (!before) return refused(404, "No such webhook.");
		const targets = changesTarget(before) ? await this.#targets(asker) : null;
		const now = Date.now();
		const result = this.ctx.storage.transactionSync(() => {
			const row = this.#row(id, asker);
			if (!row) return refused(404, "No such webhook.");
			if (changesTarget(row)) {
				const target = refusedTarget(patch.url ?? row.url, targets);
				if (target) return target;
			}
			if (patch.url !== undefined && patch.url !== row.url) {
				const refusal = this.#urlRefusal(patch.url, link, asker);
				if (refusal) return refused(400, refusal);
			}
			const agents = row.agentMemberId !== null;
			const redirects =
				patch.url !== undefined || patch.events !== undefined || patch.mailboxIds !== undefined;
			if ("admin" in asker && agents && redirects) return refused(409, AGENTS_OWN);
			if ("admin" in asker && agents && renew) return refused(409, AGENTS_SECRET);
			if ("agent" in asker && row.pausedByAdmin === 1 && patch.active === true) {
				return refused(409, ADMINS_PAUSE);
			}
			this.#remember(link, asker);
			const mailboxIds =
				patch.mailboxIds === undefined
					? row.mailboxIds
					: patch.mailboxIds === null
						? null
						: JSON.stringify(patch.mailboxIds);
			// An admin's pause of an agent's own holds until an admin resumes it.
			const pausedByAdmin =
				"admin" in asker && agents && patch.active !== undefined
					? patch.active
						? 0
						: 1
					: row.pausedByAdmin;
			sql.exec(
				`UPDATE webhook SET url = ?, events = ?, mailbox_ids = ?, active = ?, secret = ?,
					secret_start = ?, paused_by_admin = ?, updated_at = ?
				WHERE id = ?`,
				patch.url ?? row.url,
				patch.events ? JSON.stringify(patch.events) : row.events,
				mailboxIds,
				patch.active === undefined ? row.active : patch.active ? 1 : 0,
				stored ?? row.secret,
				secret === null ? row.secretStart : secretStart(secret),
				pausedByAdmin,
				now,
				id,
			);
			this.#dropUnwanted(id, now);
			const changed = this.#row(id);
			if (!changed) throw new Error("The webhook just changed isn't there");
			return { ok: true as const, webhook: toWebhook(changed), secret };
		});
		if (result.ok && (renew || (patch.url !== undefined && patch.url !== before.url))) {
			await this.#changedTarget(id);
		}
		return result;
	}

	/** A new address or secret: the failures before it are not this webhook's any more. */
	async #changedTarget(webhookId: string): Promise<void> {
		const { noticeWebhookChanged } = await import("../notices");
		await noticeWebhookChanged(webhookId);
	}

	/** Deletes a webhook and what it had not delivered, and says which agent's it was, if any. */
	remove(id: string, asker: Asker): { ok: true; agentMemberId: string | null } | Refused {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => {
			const row = this.#row(id, asker);
			if (!row) return refused(404, "No such webhook.");
			sql.exec("DELETE FROM delivery WHERE webhook_id = ?", id);
			sql.exec("DELETE FROM webhook WHERE id = ?", id);
			return { ok: true as const, agentMemberId: row.agentMemberId };
		});
	}

	/** Replaces a webhook's secret. Deliveries fail until the receiver has the new one. */
	async rotate(
		id: string,
		asker: Asker,
	): Promise<{ ok: true; webhook: Webhook; secret: string } | Refused> {
		const sql = this.ctx.storage.sql;
		const secret = newSecret();
		const stored = await this.#stored(id, secret);
		const result = this.ctx.storage.transactionSync(() => {
			const row = this.#row(id, asker);
			if (!row) return refused(404, "No such webhook.");
			// The agent couldn't learn it, and would no longer know its deliveries for Mail's.
			if ("admin" in asker && row.agentMemberId !== null) return refused(409, AGENTS_SECRET);
			sql.exec(
				"UPDATE webhook SET secret = ?, secret_start = ?, updated_at = ? WHERE id = ?",
				stored,
				secretStart(secret),
				Date.now(),
				id,
			);
			const changed = this.#row(id);
			if (!changed) throw new Error("The webhook just changed isn't there");
			return { ok: true as const, webhook: toWebhook(changed), secret };
		});
		if (result.ok) await this.#changedTarget(id);
		return result;
	}

	/**
	 * Queues a `webhook.test` delivery, whatever the webhook listens to, one at a time, and says
	 * which agent's webhook it is, if any.
	 */
	async test(
		link: WebhookLink,
		id: string,
		asker: Asker,
	): Promise<{ ok: true; agentMemberId: string | null } | Refused> {
		const sql = this.ctx.storage.sql;
		const targets = await this.#targets(asker);
		const now = Date.now();
		const queued = this.ctx.storage.transactionSync(() => {
			const row = this.#row(id, asker);
			if (!row) return refused(404, "No such webhook.");
			const target = refusedTarget(row.url, targets);
			if (target) return target;
			if (row.active !== 1) return refused(409, "Resume the webhook first.");
			const waiting = sql
				.exec(
					"SELECT 1 FROM delivery WHERE webhook_id = ? AND event = ? AND status = 'pending' LIMIT 1",
					id,
					WEBHOOK_TEST_EVENT,
				)
				.toArray();
			if (waiting.length > 0) return refused(409, "A test is already on its way.");
			this.#remember(link, asker);
			const payload: WebhookPayload = {
				type: WEBHOOK_TEST_EVENT,
				timestamp: new Date(now).toISOString(),
				data: { workspace: { id: link.workspaceId, slug: link.slug }, webhookId: id },
			};
			this.#queue(id, WEBHOOK_TEST_EVENT, null, JSON.stringify(payload), now);
			return { ok: true as const, agentMemberId: row.agentMemberId };
		});
		if (queued.ok) await this.#alarmBy(now);
		return queued;
	}

	/**
	 * Sends a failed delivery again, from its first try: the same body under the same `webhook-id`,
	 * so a receiver that did get it can tell. Only of a webhook that runs and still listens to what
	 * it tells of. An agent's own still goes only as `#deliverDue` lets it then. Says which agent's
	 * webhook it is, if any.
	 */
	async redeliver(
		deliveryId: string,
		asker: Asker,
	): Promise<{ ok: true; agentMemberId: string | null } | Refused> {
		const sql = this.ctx.storage.sql;
		const targets = await this.#targets(asker);
		const now = Date.now();
		const check = (): { ok: true; agentMemberId: string | null } | Refused => {
			const delivery = sql
				.exec<{ webhookId: string; status: string; event: string; mailboxId: string | null }>(
					`SELECT webhook_id AS webhookId, status, event, mailbox_id AS mailboxId FROM delivery
					WHERE id = ?`,
					deliveryId,
				)
				.toArray()[0];
			const row = delivery ? this.#row(delivery.webhookId, asker) : null;
			if (!delivery || !row) return refused(404, "No such delivery.");
			if (delivery.status !== "failed") return refused(409, "Only a failed delivery goes again.");
			const target = refusedTarget(row.url, targets);
			if (target) return target;
			if (row.active !== 1) return refused(409, "Resume the webhook first.");
			const reason = unwanted(row, delivery);
			if (reason) return refused(409, reason);
			return { ok: true, agentMemberId: row.agentMemberId };
		};
		const allowed = check();
		if (!allowed.ok) return allowed;
		// The alarm first: should setting it fail, the delivery is still failed and can be sent again,
		// and an alarm with nothing due does nothing.
		await this.#alarmBy(now);
		// Asked again, as the webhook could have changed while the alarm was set. A new round marks it
		// as its own, so one that claimed it before it failed records nothing over this one.
		return this.ctx.storage.transactionSync(() => {
			const still = check();
			if (!still.ok) return still;
			sql.exec(
				`UPDATE delivery SET status = 'pending', attempts = 0, response_status = NULL, error = NULL,
					next_attempt_at = ?, claim = NULL, updated_at = ?
				WHERE id = ? AND status = 'failed'`,
				now,
				now,
				deliveryId,
			);
			return still;
		});
	}

	/** Removes the webhooks an agent made for itself, and what they had not delivered. */
	removeAgent(memberId: string): void {
		this.ctx.storage.transactionSync(() => this.#forget("agent_member_id", memberId));
	}

	/** Removes the webhooks an agent made with this key, as when the key is revoked. */
	removeKey(keyId: string): void {
		this.ctx.storage.transactionSync(() => this.#forget("agent_key_id", keyId));
	}

	/**
	 * Removes the webhooks of agents' keys that no longer work, as the page does before it lists
	 * them, should removing them when the key went have failed.
	 */
	async prune(): Promise<void> {
		const keys = this.ctx.storage.sql
			.exec<{ key: string }>(
				"SELECT DISTINCT agent_key_id AS key FROM webhook WHERE agent_key_id IS NOT NULL",
			)
			.toArray()
			.map((row) => row.key);
		if (keys.length === 0) return;
		const working = await this.#workingKeys(keys);
		this.ctx.storage.transactionSync(() => {
			for (const key of keys) if (!working.has(key)) this.#forget("agent_key_id", key);
		});
	}

	/**
	 * Takes what a mailbox of the workspace stored, and queues a delivery of each event for every
	 * webhook that listens to it there: of an agent's own, only those whose key still works, of an
	 * agent that may read the mailbox now, and not of what it did itself. An event handed over again
	 * is queued once. Throws when it can't tell, which has the mailbox hand the events over again
	 * later.
	 */
	async accept(workspaceId: string, mailboxId: string, events: MailEvent[]): Promise<void> {
		const listening = this.#listening(mailboxId);
		if (listening.length === 0) return;
		const origin = this.#meta("origin");
		if (!origin) return;
		// Only the people of events some webhook will be told of are looked up.
		const named = events.filter(
			(event) =>
				event.type !== "message.received" &&
				listening.some((hook) => hook.events.includes(event.type)) &&
				this.ctx.storage.sql.exec("SELECT 1 FROM seen_event WHERE id = ?", event.id).toArray()
					.length === 0,
		);
		const agents = [...new Set(listening.flatMap((hook) => hook.agent ?? []))];
		const keys = [...new Set(listening.flatMap((hook) => hook.key ?? []))];
		// Named as they are now, and only while they are there: a deleted workspace sends nothing.
		const db = createDb(this.env.DB);
		const [workspace, mailbox, members, readers] = await Promise.all([
			db
				.select({ slug: schema.organization.slug })
				.from(schema.organization)
				.where(eq(schema.organization.id, workspaceId))
				.get(),
			db
				.select({ name: schema.mailbox.name })
				.from(schema.mailbox)
				.where(
					and(eq(schema.mailbox.id, mailboxId), eq(schema.mailbox.organizationId, workspaceId)),
				)
				.get(),
			this.#members(workspaceId, named),
			this.#readers(
				workspaceId,
				keys,
				agents.map((agent) => ({ agent, mailboxId })),
				agents,
			),
		]);
		if (!workspace) {
			await this.destroy();
			return;
		}
		if (!mailbox) return;
		const sql = this.ctx.storage.sql;
		const now = Date.now();
		const queued = this.ctx.storage.transactionSync(() => {
			// A key revoked, or gone with its agent, takes the webhooks made with it.
			for (const key of keys) if (!readers.keys.has(key)) this.#forget("agent_key_id", key);
			let any = false;
			for (const event of events) {
				if (sql.exec("SELECT 1 FROM seen_event WHERE id = ?", event.id).toArray().length > 0) {
					continue;
				}
				// As the webhooks are now: one may have changed while the names were looked up, and an
				// agent's made meanwhile isn't known to hear the mailbox.
				const hooks = this.#listening(mailboxId).filter(
					(hook) => hook.events.includes(event.type) && hears(hook, event, mailboxId, readers),
				);
				if (hooks.length === 0) continue;
				sql.exec("INSERT INTO seen_event (id, at) VALUES (?, ?)", event.id, now);
				const where = {
					workspace: { id: workspaceId, slug: workspace.slug },
					mailbox: { id: mailboxId, name: mailbox.name },
					origin,
				};
				const body = (named: boolean) =>
					JSON.stringify(
						event.type === "message.received"
							? received(event, where)
							: sentPayload(event, where, members, named),
					);
				// An agent's own names no one, as the agent API names no member.
				const told = body(true);
				const unnamed = hooks.some((hook) => hook.agent !== null) ? body(false) : told;
				for (const hook of hooks) {
					const payload = hook.agent === null ? told : unnamed;
					this.#queue(hook.id, event.type, mailboxId, payload, now);
				}
				any = true;
			}
			return any;
		});
		if (queued) {
			await this.#alarmBy(now);
			return;
		}
		// All handed over before, perhaps by a call that ended before it set the alarm: what waits is
		// sent all the same.
		const due = this.#soonestDue();
		if (due !== null) await this.#alarmBy(due);
	}

	/** Removes every webhook and delivery, as when the workspace is deleted. */
	async destroy(): Promise<void> {
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
		// Empty again, for anything still on its way to this object.
		migrate(this.ctx.storage);
	}

	/** Sends what is due, drops what is past its time, and sets the alarm for what comes next. */
	/**
	 * A step of the alarm that failed on our side three times in a row is noted in D1 until it works
	 * again, for GET /health/jobs (AGT-420).
	 */
	#countStep(step: string, outcome: "ok" | "idle" | "failed"): Promise<void> {
		return countAlarmStep(
			this.ctx.storage,
			this.env.DB,
			`webhooks:${this.ctx.id.name ?? this.ctx.id.toString()}`,
			step,
			outcome,
		);
	}

	override async alarm(): Promise<void> {
		const workspaceId = this.#meta("workspace");
		if (workspaceId) {
			let there: { id: string } | undefined;
			try {
				there = await createDb(this.env.DB)
					.select({ id: schema.organization.id })
					.from(schema.organization)
					.where(eq(schema.organization.id, workspaceId))
					.get();
			} catch (error) {
				// Cloudflare stops retrying an alarm that keeps throwing after a few minutes, and nothing
				// else may set it again, so this one sets its next round itself.
				console.error("webhooks: D1 didn't answer; trying again in a minute", {
					name: error instanceof Error ? error.name : "unknown",
				});
				await this.#alarmBy(Date.now() + D1_RETRY_MS);
				// Noted in the object only: D1 is what failed, so a third time may not reach it either.
				await this.#countStep("alarm", "failed");
				return;
			}
			if (!there) {
				await this.destroy();
				return;
			}
		}
		const sql = this.ctx.storage.sql;
		const now = Date.now();
		sql.exec(
			"DELETE FROM delivery WHERE status != 'pending' AND updated_at < ?",
			now - DELIVERY_RETENTION_MS,
		);
		sql.exec("DELETE FROM seen_event WHERE at < ?", now - DELIVERY_RETENTION_MS);
		const tally = { tried: 0, lost: 0 };
		const more = await this.#deliverDue(tally);
		await this.#countStep("alarm", "ok");
		// A receiver that refuses is its owner's to fix; a signing secret that won't open is ours. A
		// round that came to no secret, as when D1 didn't say who may read, says nothing of them.
		await this.#countStep(
			"deliveries",
			tally.lost > 0 ? "failed" : tally.tried === 0 ? "idle" : "ok",
		);
		const next = sql
			.exec<{ due: number | null; finished: number | null; seen: number | null }>(
				`SELECT (SELECT min(next_attempt_at) FROM delivery WHERE status = 'pending') AS due,
					(SELECT min(updated_at) FROM delivery WHERE status != 'pending') AS finished,
					(SELECT min(at) FROM seen_event) AS seen`,
			)
			.one();
		// A change may have set the alarm while this ran, and the soonest wins.
		const times = [
			more ? Date.now() : null,
			next.due,
			next.finished === null ? null : next.finished + DELIVERY_RETENTION_MS,
			next.seen === null ? null : next.seen + DELIVERY_RETENTION_MS,
			await this.ctx.storage.getAlarm(),
		].filter((at): at is number => at !== null);
		if (times.length > 0) await this.ctx.storage.setAlarm(Math.min(...times));
	}

	/** Sends the deliveries that are due. Says whether more were due than one round sends. */
	async #deliverDue(tally: { tried: number; lost: number }): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		const claims = this.ctx.storage.transactionSync(() => {
			const now = Date.now();
			const due = sql
				.exec<Omit<Claim, "token">>(
					`SELECT delivery.id, delivery.attempts + 1 AS attempts, delivery.mailbox_id AS mailboxId,
						webhook.agent_member_id AS agent, webhook.agent_key_id AS key
					FROM delivery LEFT JOIN webhook ON webhook.id = delivery.webhook_id
					WHERE delivery.status = 'pending' AND delivery.next_attempt_at <= ?
					ORDER BY delivery.next_attempt_at LIMIT ?`,
					now,
					BATCH_SIZE,
				)
				.toArray();
			// Out of the way while they are sent; should this object stop, they are tried again.
			return due.map((row): Claim => {
				const token = crypto.randomUUID();
				sql.exec(
					"UPDATE delivery SET next_attempt_at = ?, claim = ?, updated_at = ? WHERE id = ?",
					now + CLAIM_MS,
					token,
					now,
					row.id,
				);
				return { ...row, token };
			});
		});
		// Asked again as the round goes on, since slow receivers can make it long.
		let readers: { at: number; known: Promise<Readers | null> } | null = null;
		const readersNow = () => {
			if (!readers || Date.now() - readers.at > READERS_FRESH_MS) {
				readers = { at: Date.now(), known: this.#readersOf(claims) };
			}
			return readers.known;
		};
		// Where each agent's webhooks may go now: its limits may have changed since a webhook was made.
		const hosts = new Map<string, { at: number; known: Promise<string[] | null | undefined> }>();
		const hostsNow = (agent: string) => {
			let held = hosts.get(agent);
			if (!held || Date.now() - held.at > READERS_FRESH_MS) {
				const known = this.#policy(agent).catch((error: unknown) => {
					console.error("webhooks: D1 didn't answer; an agent's deliveries wait", {
						name: error instanceof Error ? error.name : "unknown",
					});
					return undefined;
				});
				held = { at: Date.now(), known };
				hosts.set(agent, held);
			}
			return held.known;
		};
		let next = 0;
		const worker = async () => {
			while (next < claims.length) {
				const claim = claims[next++];
				if (!claim) break;
				// An agent's own goes only while its key works, only of a mailbox it may still read, and
				// only to a host it may still use.
				let targets: string[] | null = null;
				if (claim.agent !== null) {
					const known = await readersNow();
					// Not known now: tried again once its claim runs out.
					if (!known) continue;
					const why =
						claim.key === null || !known.keys.has(claim.key)
							? KEY_GONE
							: known.expired.has(claim.key)
								? KEY_EXPIRED
								: known.ended.has(claim.key)
									? APPROVAL_ENDED
									: known.paused.has(claim.agent)
										? PAUSED
										: claim.mailboxId !== null &&
												!known.reading.has(pair(claim.agent, claim.mailboxId))
											? UNREAD
											: null;
					if (why) {
						this.#failOne(claim.id, why, Date.now(), claim.token);
						continue;
					}
					const allowed = await hostsNow(claim.agent);
					if (allowed === undefined) continue;
					targets = allowed;
				}
				// It may have waited behind slow receivers, and its webhook may have been paused, changed
				// or deleted, or its secret replaced, since.
				const sending = this.#stillToSend(claim);
				if (!sending) continue;
				if ("unwanted" in sending) {
					// It goes no further, rather than being claimed again.
					this.#failOne(claim.id, sending.unwanted, Date.now(), claim.token);
					continue;
				}
				const target = refusedTarget(sending.url, targets);
				if (target) {
					this.#failOne(claim.id, target.error, Date.now(), claim.token);
					continue;
				}
				let secret: string;
				tally.tried++;
				try {
					secret = await this.#opened(sending.webhookId, sending.secret);
				} catch {
					tally.lost++;
					const lost: Outcome = { ok: false, responseStatus: null, error: SECRET_LOST };
					this.ctx.storage.transactionSync(() => this.#record(claim, lost, Date.now()));
					// Every later try fails the same way until someone gives it a new secret: say so.
					await this.#tellOwners(sending.webhookId, sending.url, claim, lost);
					continue;
				}
				const outcome = await attempt({
					id: claim.id,
					payload: sending.payload,
					secret,
					url: sending.url,
				});
				this.ctx.storage.transactionSync(() => this.#record(claim, outcome, Date.now()));
				await this.#tellOwners(sending.webhookId, sending.url, claim, outcome);
			}
		};
		await Promise.all(Array.from({ length: Math.min(CONCURRENCY, claims.length) }, worker));
		return claims.length === BATCH_SIZE;
	}

	/**
	 * The body, stored secret and URL a claimed delivery goes out with now; why its webhook, as it
	 * is now, no longer wants it; or null when it is no longer waiting at all.
	 */
	#stillToSend(
		claim: Claim,
	):
		| { payload: string; secret: string; url: string; webhookId: string }
		| { unwanted: string }
		| null {
		const delivery = this.ctx.storage.sql
			.exec<{ payload: string; event: string; mailboxId: string | null; webhookId: string }>(
				`SELECT payload, event, mailbox_id AS mailboxId, webhook_id AS webhookId FROM delivery
				WHERE id = ? AND status = 'pending' AND claim = ?`,
				claim.id,
				claim.token,
			)
			.toArray()[0];
		if (!delivery) return null;
		const webhook = this.#row(delivery.webhookId);
		if (!webhook) return { unwanted: "The webhook was deleted." };
		const reason = unwanted(webhook, delivery);
		if (reason) return { unwanted: reason };
		return {
			payload: delivery.payload,
			secret: webhook.secret,
			url: webhook.url,
			webhookId: webhook.id,
		};
	}

	/**
	 * Which keys of agents' own webhooks still work, and which agents may still read what their
	 * claimed deliveries tell of; null when D1 didn't say.
	 */
	async #readersOf(claims: Claim[]): Promise<Readers | null> {
		const keys = [...new Set(claims.flatMap((claim) => claim.key ?? []))];
		const pairs = claims.flatMap((claim) =>
			claim.agent !== null && claim.mailboxId !== null
				? [{ agent: claim.agent, mailboxId: claim.mailboxId }]
				: [],
		);
		const agents = [...new Set(claims.flatMap((claim) => claim.agent ?? []))];
		const workspaceId = this.#meta("workspace");
		if (!workspaceId) return null;
		try {
			return await this.#readers(workspaceId, keys, pairs, agents);
		} catch (error) {
			console.error("webhooks: D1 didn't answer; an agent's deliveries wait", {
				name: error instanceof Error ? error.name : "unknown",
			});
			return null;
		}
	}

	/**
	 * Owners and admins hear once when a delivery has failed all its tries, and again only after the
	 * webhook took one (AGT-420). Claimed in D1 by the webhook's id; never throws.
	 */
	async #tellOwners(webhookId: string, url: string, claim: Claim, outcome: Outcome): Promise<void> {
		const workspaceId = this.#meta("workspace");
		if (!workspaceId) return;
		const { noticeWebhookFailing, noticeWebhookWorked } = await import("../notices");
		if (outcome.ok) await noticeWebhookWorked(webhookId);
		else if (RETRY_DELAYS_MS[claim.attempts - 1] === undefined)
			await noticeWebhookFailing({
				workspaceId,
				webhookId,
				url,
				secretLost: outcome.error === SECRET_LOST,
			});
	}

	#record(claim: Claim, outcome: Outcome, now: number): void {
		const delay = RETRY_DELAYS_MS[claim.attempts - 1];
		const status = outcome.ok ? "delivered" : delay === undefined ? "failed" : "pending";
		// Paused or deleted while it was being sent, or since sent again and claimed by another round:
		// left as that made it.
		this.ctx.storage.sql.exec(
			`UPDATE delivery SET status = ?, attempts = ?, response_status = ?, error = ?,
				next_attempt_at = ?, updated_at = ?
			WHERE id = ? AND status = 'pending' AND claim = ?`,
			status,
			claim.attempts,
			outcome.responseStatus,
			outcome.error,
			status === "pending" && delay !== undefined ? now + delay : null,
			now,
			claim.id,
			claim.token,
		);
	}

	/**
	 * The active webhooks that hear of this mailbox's mail, with what they listen to and the agent
	 * that made each for itself, with its key.
	 */
	#listening(mailboxId: string): Listening[] {
		return this.ctx.storage.sql
			.exec<{
				id: string;
				events: string;
				mailboxIds: string | null;
				agent: string | null;
				key: string | null;
			}>(
				`SELECT id, events, mailbox_ids AS mailboxIds, agent_member_id AS agent,
					agent_key_id AS key
				FROM webhook WHERE active = 1`,
			)
			.toArray()
			.filter(
				(row) =>
					row.mailboxIds === null || (JSON.parse(row.mailboxIds) as string[]).includes(mailboxId),
			)
			.map((row) => ({
				id: row.id,
				events: JSON.parse(row.events) as WebhookEventType[],
				agent: row.agent,
				key: row.key,
			}));
	}

	#queue(
		webhookId: string,
		event: string,
		mailboxId: string | null,
		payload: string,
		now: number,
	): void {
		this.ctx.storage.sql.exec(
			`INSERT INTO delivery (id, webhook_id, event, mailbox_id, payload, status, attempts,
				next_attempt_at, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
			crypto.randomUUID(),
			webhookId,
			event,
			mailboxId,
			payload,
			now,
			now,
			now,
		);
	}

	/** Fails what a webhook had yet to deliver and, as it is now, no longer wants. */
	#dropUnwanted(webhookId: string, now: number): void {
		const webhook = this.#row(webhookId);
		if (!webhook) return;
		const waiting = this.ctx.storage.sql
			.exec<{ id: string; event: string; mailboxId: string | null }>(
				`SELECT id, event, mailbox_id AS mailboxId FROM delivery
				WHERE webhook_id = ? AND status = 'pending'`,
				webhookId,
			)
			.toArray();
		for (const delivery of waiting) {
			const reason = unwanted(webhook, delivery);
			if (reason) this.#failOne(delivery.id, reason, now);
		}
	}

	/** Fails a delivery still waiting; with a round's token, only while that round holds it. */
	#failOne(id: string, error: string, now: number, token?: string): void {
		this.ctx.storage.sql.exec(
			`UPDATE delivery SET status = 'failed', error = ?, next_attempt_at = NULL, updated_at = ?
			WHERE id = ? AND status = 'pending' AND (? IS NULL OR claim = ?)`,
			error,
			now,
			id,
			token ?? null,
			token ?? null,
		);
	}

	/** A webhook, if there is one with this id that the asker, when named, may see. */
	#row(id: string, asker?: Asker): WebhookRow | null {
		const row = this.ctx.storage.sql
			.exec<WebhookRow>(`SELECT ${WEBHOOK_COLUMNS} FROM webhook WHERE id = ?`, id)
			.toArray()[0];
		if (!row) return null;
		const agent = asker ? agentOf(asker) : null;
		return agent === null || row.agentMemberId === agent ? row : null;
	}

	/** Removes agents' own webhooks, by the agent or the key that made them, and their deliveries. */
	#forget(column: "agent_member_id" | "agent_key_id", value: string): void {
		const sql = this.ctx.storage.sql;
		sql.exec(
			`DELETE FROM delivery WHERE webhook_id IN (SELECT id FROM webhook WHERE ${column} = ?)`,
			value,
		);
		sql.exec(`DELETE FROM webhook WHERE ${column} = ?`, value);
	}

	/**
	 * Keeps which workspace this is and where the app is, as the gateway last said. An agent's
	 * request only says so when nobody has: where it came in is the agent's to choose.
	 */
	#remember(link: WebhookLink, asker: Asker): void {
		const sql = this.ctx.storage.sql;
		sql.exec(
			`INSERT OR ${"admin" in asker ? "REPLACE" : "IGNORE"} INTO meta (key, value)
			VALUES ('workspace', ?), ('origin', ?)`,
			link.workspaceId,
			link.origin,
		);
	}

	/**
	 * Why a webhook can't point at this URL: never at Mail itself, as the app's origin is known; for
	 * an agent's own, only over https.
	 */
	#urlRefusal(url: string, link: WebhookLink, asker: Asker): string | null {
		if ("admin" in asker) return urlRefusal(url, link.origin);
		if (new URL(url).protocol !== "https:") return "Use an https URL.";
		return urlRefusal(url, this.#meta("origin") ?? link.origin);
	}

	async #targets(asker: Asker): Promise<string[] | null> {
		if ("admin" in asker) return null;
		return this.#policy(asker.agent);
	}

	/** Lets agent settings incorporate existing URLs before an owner sees or replaces the list. */
	async seedWebhookHosts(memberId: string): Promise<void> {
		await this.#policy(memberId);
	}

	#policy(memberId: string) {
		const workspaceId = this.ctx.id.name;
		if (!workspaceId) throw new Error("A webhooks object without a name");
		return webhookTargets(createDb(this.env.DB), workspaceId, memberId, () =>
			this.ctx.storage.sql
				.exec<{ url: string }>(
					"SELECT url FROM webhook WHERE agent_member_id = ? ORDER BY created_at, id",
					memberId,
				)
				.toArray()
				.map((row) => row.url),
		);
	}

	/** A sealer for this workspace's secrets, or null when the deployment can't seal. */
	async #sealer(): Promise<Sealer | null> {
		// The object's name is its workspace's id, which no caller can choose for another.
		const workspaceId = this.ctx.id.name;
		if (!workspaceId) throw new Error("A webhooks object without a name");
		const sealer = await sealerFor(this.env, workspaceId);
		return isSealer(sealer) ? sealer : null;
	}

	/**
	 * What the row keeps of a new secret: sealed under `SECRETS_KEY`, or as made when the deployment
	 * has none, which `#sealSecrets` seals once it has.
	 */
	async #stored(id: string, secret: string): Promise<string> {
		const sealer = await this.#sealer();
		return sealer ? sealer.seal(secretPlace(id), secret) : secret;
	}

	/** The secret a delivery is signed with. Throws when no key this server has opens it. */
	async #opened(id: string, stored: string): Promise<string> {
		if (stored.startsWith(SECRET_PREFIX)) return stored;
		const sealer = await this.#sealer();
		if (!sealer) throw new Error("No SECRETS_KEY to open a webhook's secret with");
		return sealer.open(secretPlace(id), stored);
	}

	/**
	 * Seals under the current `SECRETS_KEY` each secret kept as made or under another key, and says
	 * how many still need the previous key and how many open with neither. Each is sealed only if
	 * its row didn't change meanwhile: a secret made since is sealed already.
	 */
	async #sealSecrets(): Promise<SecretsStatus> {
		const { current, previous } = await secretsKeys(this.env);
		const sealer = current ? await this.#sealer() : null;
		if (!current) return { left: 0, unopened: 0, resealed: 0, keys: null };
		if (!sealer) return { left: 0, unopened: 0, resealed: 0, keys: null, unsealable: true };
		const sql = this.ctx.storage.sql;
		const under = `v2.${current.id}.`;
		const rows = sql
			.exec<{ id: string; secret: string }>(
				"SELECT id, secret FROM webhook WHERE substr(secret, 1, ?) != ?",
				under.length,
				under,
			)
			.toArray();
		const sealed: { id: string; was: string; now: string }[] = [];
		const unopened = new Set<string>();
		for (const row of rows) {
			let secret: string;
			try {
				secret = await this.#opened(row.id, row.secret);
			} catch {
				unopened.add(row.id);
				continue;
			}
			try {
				sealed.push({
					id: row.id,
					was: row.secret,
					now: await sealer.seal(secretPlace(row.id), secret),
				});
			} catch {
				// Opened but not sealed: it stays as it is, and is counted below if the previous key is
				// still what it needs.
			}
		}
		if (sealed.length > 0) {
			this.ctx.storage.transactionSync(() => {
				for (const { id, was, now } of sealed) {
					sql.exec("UPDATE webhook SET secret = ? WHERE id = ? AND secret = ?", now, id, was);
				}
			});
			// One kept as made needs no key to open, so it says nothing of the previous one.
			this.#resealed += sealed.filter(({ was }) => !was.startsWith(SECRET_PREFIX)).length;
		}
		if (unopened.size > 0) {
			console.error("webhooks: secrets that open with neither key", { count: unopened.size });
		}
		// What opens with nothing this server has can't be helped by keeping the previous key.
		const before = previous ? `v2.${previous.id}.` : null;
		const left = before
			? sql
					.exec<{ id: string }>(
						"SELECT id FROM webhook WHERE substr(secret, 1, ?) = ?",
						before.length,
						before,
					)
					.toArray()
					.filter(({ id }) => !unopened.has(id)).length
			: 0;
		return {
			left,
			unopened: unopened.size,
			resealed: this.#resealed,
			keys: previous ? keysDone(current.id, previous.id) : null,
		};
	}

	#meta(key: "workspace" | "origin"): string | null {
		return (
			this.ctx.storage.sql
				.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
				.toArray()[0]?.value ?? null
		);
	}

	/** When the soonest delivery still waiting is due, or null when none waits. */
	#soonestDue(): number | null {
		return this.ctx.storage.sql
			.exec<{ due: number | null }>(
				"SELECT min(next_attempt_at) AS due FROM delivery WHERE status = 'pending'",
			)
			.one().due;
	}

	/** The members events about sent mail name, by membership, as the workspace has them now. */
	async #members(workspaceId: string, events: MailEvent[]): Promise<Map<string, Known>> {
		const ids = [
			...new Set(
				events.flatMap((event) =>
					event.type === "message.received"
						? []
						: [event.sent.message.writtenBy, event.sent.message.approvedBy, event.sent.by],
				),
			),
		].filter((id) => id !== null);
		const db = createDb(this.env.DB);
		const { member, user } = schema;
		const rows = await inChunks(ids, (some) =>
			db
				.select({ id: member.id, name: user.name, role: member.role })
				.from(member)
				.innerJoin(user, eq(member.userId, user.id))
				.where(and(eq(member.organizationId, workspaceId), inArray(member.id, some)))
				.all(),
		);
		// As stored, not as `toRole` reads a role it doesn't know, which is for what they may do.
		return new Map(
			rows.map((row) => [row.id, { name: row.name, agent: isAgentMembership(row.role) }]),
		);
	}

	/**
	 * Which of these agents' credentials are still there, each with whether it has expired: a revoked
	 * key or OAuth grant, or one gone with its agent, isn't.
	 */
	async #workingKeys(keys: string[]): Promise<Map<string, boolean>> {
		const db = createDb(this.env.DB);
		const { agentKey, oauthConsent } = schema;
		const pasted = keys.filter((key) => !key.startsWith("oauth:"));
		const grants = keys
			.filter((key) => key.startsWith("oauth:"))
			.map((key) => key.slice("oauth:".length));
		const [keysWorking, grantsWorking] = await Promise.all([
			inChunks(pasted, (some) =>
				db
					.select({ id: agentKey.id, expiresAt: agentKey.expiresAt })
					.from(agentKey)
					.where(inArray(agentKey.id, some))
					.all(),
			),
			inChunks(grants, (some) =>
				db
					.select({ id: oauthConsent.id })
					.from(oauthConsent)
					.where(inArray(oauthConsent.id, some))
					.all(),
			),
		]);
		return new Map([
			...keysWorking.map((row) => [row.id, agentKeyExpired(row.expiresAt)] as const),
			...grantsWorking.map((row) => [`oauth:${row.id}`, false] as const),
		]);
	}

	/**
	 * Of these OAuth grants, those whose approver is no longer an admin. Their client can't call, and
	 * hears of no mail either, but its webhooks stay, for when that person is an admin again.
	 */
	async #endedApprovals(keys: string[]): Promise<Set<string>> {
		const grants = keys.filter((key) => key.startsWith("oauth:"));
		const db = createDb(this.env.DB);
		const approved = new Set(
			await inChunks(
				grants.map((key) => key.slice("oauth:".length)),
				(some) => consentsStillApproved(db, some),
			),
		);
		return new Set(grants.filter((key) => !approved.has(key.slice("oauth:".length))));
	}

	/**
	 * Of these agents' keys, those that still work; of each agent and mailbox, whether the agent may
	 * read that mailbox now, as `canReadMailbox` decides for its routes; and of these agents and
	 * those, which are paused.
	 */
	async #readers(
		workspaceId: string,
		keys: string[],
		pairs: { agent: string; mailboxId: string }[],
		others: string[] = [],
	): Promise<Readers> {
		const reading = new Set<string>();
		const agents = [...new Set([...pairs.map((one) => one.agent), ...others])];
		if (keys.length === 0 && agents.length === 0) {
			const none = new Set<string>();
			return { keys: none, expired: none, ended: none, reading, paused: none };
		}
		const mailboxIds = [...new Set(pairs.map((one) => one.mailboxId))];
		const db = createDb(this.env.DB);
		const { mailbox, mailboxAccess, member } = schema;
		const [working, ended, roles, grants, boxes, paused] = await Promise.all([
			this.#workingKeys(keys),
			this.#endedApprovals(keys),
			inChunks(agents, (some) =>
				db
					.select({ id: member.id, role: member.role })
					.from(member)
					.where(and(eq(member.organizationId, workspaceId), inArray(member.id, some)))
					.all(),
			),
			inChunks(agents, (some) =>
				db
					.select({ memberId: mailboxAccess.memberId, mailboxId: mailboxAccess.mailboxId })
					.from(mailboxAccess)
					.where(inArray(mailboxAccess.memberId, some))
					.all(),
			),
			inChunks(mailboxIds, (some) =>
				db
					.select({ id: mailbox.id, everyone: mailbox.everyone })
					.from(mailbox)
					.where(and(eq(mailbox.organizationId, workspaceId), inArray(mailbox.id, some)))
					.all(),
			),
			inChunks(agents, async (some) => [...(await pausedAmong(db, some))]),
		]);
		const roleOf = new Map(roles.map((row) => [row.id, toRole(row.role)]));
		const granted = new Set(grants.map((row) => pair(row.memberId, row.mailboxId)));
		const everyone = new Map(boxes.map((row) => [row.id, row.everyone]));
		for (const { agent, mailboxId } of pairs) {
			const role = roleOf.get(agent);
			const open = everyone.get(mailboxId);
			if (role === undefined || open === undefined) continue;
			const readable = canReadMailbox(role, {
				everyone: open,
				granted: granted.has(pair(agent, mailboxId)),
			});
			if (readable) reading.add(pair(agent, mailboxId));
		}
		const expired = new Set([...working].flatMap(([id, past]) => (past ? [id] : [])));
		return { keys: new Set(working.keys()), expired, ended, reading, paused: new Set(paused) };
	}

	/** Has the alarm run by then, unless it runs sooner anyway. */
	async #alarmBy(at: number): Promise<void> {
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > at) await this.ctx.storage.setAlarm(at);
	}
}

/** An agent and a mailbox, as `Readers` keeps them. Both are UUIDs. */
const pair = (agent: string, mailboxId: string) => `${agent}/${mailboxId}`;

/**
 * Whether a webhook that listens to an event's type hears of this one: an agent's own only while
 * its key works, of a mailbox the agent may read, and not of what it did itself, such as holding
 * mail it wrote or sending what needed no approval.
 */
function hears(hook: Listening, event: MailEvent, mailboxId: string, readers: Readers): boolean {
	if (hook.agent === null) return true;
	if (hook.key === null || !readers.keys.has(hook.key)) return false;
	if (readers.expired.has(hook.key) || readers.ended.has(hook.key)) return false;
	if (readers.paused.has(hook.agent)) return false;
	if (!readers.reading.has(pair(hook.agent, mailboxId))) return false;
	return event.type === "message.received" || event.sent.by !== hook.agent;
}

/** Reads ids a statement at a time, as D1 binds at most 100 values in one. */
async function inChunks<T>(ids: string[], read: (some: string[]) => Promise<T[]>): Promise<T[]> {
	const all: T[] = [];
	for (let at = 0; at < ids.length; at += IDS_AT_ONCE) {
		all.push(...(await read(ids.slice(at, at + IDS_AT_ONCE))));
	}
	return all;
}

/** Where an event happened, and where people reach the app. */
interface Where {
	workspace: { id: string; slug: string };
	mailbox: { id: string; name: string };
	origin: string;
}

/** Where to open a thread in the app. */
function threadUrl(where: Where, threadId: string): string {
	const path = [where.workspace.slug, "mailboxes", where.mailbox.id, "threads", threadId]
		.map(encodeURIComponent)
		.join("/");
	return new URL(`/${path}`, where.origin).href;
}

/** The body of a `message.received` delivery: what a listing shows of it, marked untrusted. */
function received(event: ReceivedEvent, where: Where): WebhookPayload {
	const message = event.message;
	const arrivedAt = new Date(message.arrivedAt).toISOString();
	return {
		type: "message.received",
		timestamp: arrivedAt,
		data: {
			workspace: where.workspace,
			mailbox: where.mailbox,
			message: {
				id: message.id,
				threadId: message.threadId,
				arrivedAt,
				from: sender(message.from),
				subject: decoded(message.subject),
				date: message.date,
				cameTo: message.envelopeTo
					.split(",")
					.map((address) => address.trim().toLowerCase())
					.filter(Boolean),
				verifiedDomain: message.verifiedDomain,
				dmarc: message.dmarc,
				size: message.size,
				url: threadUrl(where, message.threadId),
			},
			untrusted: UNTRUSTED,
		},
	};
}

/**
 * The body of a delivery about mail the workspace sends: the message as it was then, who did what
 * the event tells of, and for a recipient's server, what it did. Without `named`, members are
 * given by id, and whether they are an agent, but not by name.
 */
function sentPayload(
	event: SentEvent,
	where: Where,
	members: Map<string, Known>,
	named: boolean,
): WebhookPayload {
	const { message, by, recipient } = event.sent;
	const actor = (id: string | null): WebhookActor | null => {
		if (id === null) return null;
		const known = members.get(id);
		return { id, name: (named && known?.name) || null, agent: known?.agent ?? null };
	};
	return {
		type: event.type,
		timestamp: new Date(event.at).toISOString(),
		data: {
			workspace: where.workspace,
			mailbox: where.mailbox,
			message: {
				id: message.id,
				threadId: message.threadId,
				writtenAt: new Date(message.writtenAt).toISOString(),
				from: sender(message.from),
				to: message.to.map((address) => address.trim().toLowerCase()),
				cc: message.cc.map((address) => address.trim().toLowerCase()),
				subject: decoded(message.subject),
				writtenBy: actor(message.writtenBy),
				approvedBy: actor(message.approvedBy),
				context: message.context ?? null,
				url: threadUrl(where, message.threadId),
			},
			by: actor(by),
			recipient: recipient && { ...recipient, at: new Date(recipient.at).toISOString() },
			untrusted: SENT_UNTRUSTED,
		},
	};
}

/** Why a webhook, as it is now, no longer wants a delivery it had yet to send; null when it does. */
function unwanted(
	webhook: Pick<WebhookRow, "active" | "events" | "mailboxIds">,
	delivery: { event: string; mailboxId: string | null },
): string | null {
	if (webhook.active !== 1) return "The webhook was paused.";
	// A test goes whatever the webhook listens to.
	if (delivery.event === WEBHOOK_TEST_EVENT) return null;
	if (!(JSON.parse(webhook.events) as string[]).includes(delivery.event)) {
		return "The webhook no longer listens to that event.";
	}
	if (
		delivery.mailboxId !== null &&
		webhook.mailboxIds !== null &&
		!(JSON.parse(webhook.mailboxIds) as string[]).includes(delivery.mailboxId)
	) {
		return "The webhook no longer hears that mailbox.";
	}
	return null;
}

function toWebhook(row: WebhookRow): Webhook {
	return {
		id: row.id,
		url: row.url,
		events: JSON.parse(row.events) as WebhookEventType[],
		mailboxIds: row.mailboxIds === null ? null : (JSON.parse(row.mailboxIds) as string[]),
		active: row.active === 1,
		secretStart: row.secretStart,
		agentMemberId: row.agentMemberId,
		...(row.addedBy !== null && { addedBy: row.addedBy }),
		pausedByAdmin: row.pausedByAdmin === 1,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

function toDelivery(row: DeliveryRow): WebhookDelivery {
	return {
		...row,
		event: row.event as WebhookDelivery["event"],
		status: row.status as WebhookDelivery["status"],
	};
}

/** The id of a webhook that already sends these events of these mailboxes to this URL, if any. */
export function sameWebhook(
	rows: { id: string; url: string; events: string; mailboxIds: string | null }[],
	fields: { url: string; events: readonly string[]; mailboxIds: readonly string[] | null },
): string | null {
	const setOf = (list: readonly string[] | null) =>
		list === null ? null : [...new Set(list)].sort().join(",");
	const events = setOf(fields.events);
	const boxes = setOf(fields.mailboxIds);
	const found = rows.find(
		(row) =>
			row.url === fields.url &&
			setOf(JSON.parse(row.events) as string[]) === events &&
			setOf(row.mailboxIds === null ? null : (JSON.parse(row.mailboxIds) as string[])) === boxes,
	);
	return found?.id ?? null;
}
