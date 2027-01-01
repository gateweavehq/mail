import { DurableObject } from "cloudflare:workers";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import PostalMime, { type Attachment } from "postal-mime";
import type { DeliveryState } from "../../lib/delivery";
import {
	DIRECT_FULL_CODE,
	DIRECT_SENDER_CODE,
	DIRECT_UNAVAILABLE_CODE,
	HELD_LEFT_CODE,
	HELD_PAUSED_CODE,
	type SendState,
	type SendStatus,
	type SentContext,
	SUPPRESSED_CODE,
} from "../../lib/outbox";
import { KEY_CHANGED, RESEND_CODE, type SendsWith } from "../../lib/providers";
import type { SentEventType } from "../../lib/webhooks";
import { heldWriters } from "../auth/agents";
import { type BackupRow, readForBackup } from "../backup-read";
import { createDb, schema } from "../db";
import { DEFAULT_DNS_RESOLVER, dnsLookup } from "../directory/dns";
import { clearTrouble, countAlarmStep, MAIL_SEND, noteTrouble } from "../jobs";
import { ownObjects } from "../jurisdiction";
import { openProviderKey } from "../providers/keys";
import { RESEND_API, type ResendFailure, sendWithResend } from "../providers/resend";
import { sealedUnderUnknown } from "../reseal-state";
import { secretsKeys } from "../secrets-key";
import { suppressedAmong } from "../suppressions";
import type { MailEvent } from "../webhooks/durable-object";
import { bodyHash } from "./body";
import type { SentFile } from "./compose";
import { type Copy, cameAlso } from "./copies";
import {
	DELIVERIES_JSON,
	type DeliveryEvent,
	RECIPIENT_COUNT,
	recordDelivery,
	recordRecipient,
} from "./deliveries";
import {
	copyOutcome,
	errorCode,
	notStored,
	type Outcome,
	outcomeOf,
	providerTrouble,
	resendOutcome,
	STALE_SENDING_MS,
	sendAttemptStateOf,
	senderOutcome,
	WAITS_MS,
} from "./delivery";
import {
	type DirectOutcome,
	deliverHere,
	deliversDirectly,
	goesDirectly,
	isOwnSender,
	type Sender,
} from "./direct";
import { listed, type SentFacts, writeSentEvent } from "./events";
import { base64Size, bytesOfBase64 } from "./files";
import { HEADER_BLOCK_LIMIT } from "./headers";
import type { HistoryBundle } from "./history";
import {
	assertHistoryPlace,
	cleanHistory,
	type HistoryPlace,
	type HistoryWrites,
	historyDue,
	inspectHistoryKeys,
	type PublishResult,
	publishHistory as publishArchive,
	historyBundle as readArchive,
	historyInfo as readArchiveInfo,
	rekeyHistory,
} from "./history-pointer";
import { indexBatch, MATCHING_THREADS, nextRebuild, rebuildBatch } from "./indexing";
import { receivedFromKeptHeader } from "./people";
import {
	dropStale,
	type KeyIds,
	oldestStale,
	type Resealed,
	type ResealStatus,
	rekeyedName,
	resealBatch,
	resealStatus,
	type Sealer,
	sealedName,
	waitsUnderPrevious,
} from "./resealing";
import { LINKED_THREADS, migrate } from "./schema";
import { type RawRef, rawMail, SealError } from "./sealed";
import { ftsWords, searchable } from "./search";
import { checkOldSenders, nextSenderCheck, pendingSenders } from "./sender-index";
import { mailboxStub } from "./store";
import { MAX_REFERENCES, messageIds, subjectKey } from "./thread";
import { mergeReads } from "./thread-reads";

/** When the mailbox last refused mail for want of space, in its key-value storage. */
/** When a step of the alarm failed, how soon it comes again (AGT-420). */
const ALARM_RETRY_MS = 60 * 1000;
const REFUSED_FULL_AT = "refused-full-at";

/** What a mailbox holds, as its page shows it. */
export interface MailboxStorage {
	used: number;
	limit: number;
	/** When mail was last refused because the mailbox was full; null once mail has arrived since. */
	refusedAt: number | null;
}

/** How much one mailbox may hold unless `MAILBOX_BYTES` says otherwise, counting messages on their way in. */
export const MAILBOX_BYTES = 1024 * 1024 * 1024;

/** How much a mailbox may hold here: `MAILBOX_BYTES` when it is set to a whole number, or 1 GiB. */
export function mailboxLimit(env: Cloudflare.Env): number {
	const set = Number(env.MAILBOX_BYTES?.trim() || Number.NaN);
	return Number.isSafeInteger(set) && set >= 0 ? set : MAILBOX_BYTES;
}

/** How long a delivery may take between being given a place and saying it's there. */
export const PENDING_MS = 15 * 60 * 1000;

/** Give R2 three seconds to settle an old From while the sender waits for an answer. */
const INLINE_SENDER_CHECK_MS = 3000;

/** How long mail waits to be tried again when D1 doesn't say whether the agent who wrote it is paused. */
const PAUSE_UNKNOWN_MS = 60 * 1000;

/** The most messages or threads one listing returns. */
export const MAX_LISTED = 100;

/** A thread a listing shows: one with a message out of the Trash. */
const OUT_OF_TRASH = `EXISTS (SELECT 1 FROM message
	WHERE message.thread_id = thread.id AND message.state = 'stored' AND message.trashed_at IS NULL)`;

/** How long a message stays in the Trash before it is deleted for good. */
export const TRASH_MS = 30 * 24 * 60 * 60 * 1000;

/** How many the alarm deletes for good at a time, as resealing does. */
const PURGE_BATCH = 20;

/** The most senders a thread's listing names. */
const MAX_SENDERS = 5;

/** What `cameAlso` reads of a received message. */
const COPY = `envelope_to AS envelopeTo, came_for AS cameFor, verified_domain AS verifiedDomain,
	arrived_at AS arrivedAt, addressed`;

/** How many of a thread's first messages its listing looks through for senders. */
const SENDERS_READ = 200;

/** How long after a message is stored the alarm indexes it, so that a burst is indexed together. */
const INDEX_DELAY_MS = 1000;

/** How long indexing waits after R2 failed to give it a message's mail. */
const INDEX_RETRY_MS = 60_000;

/**
 * How long after mail kept as it came is found, or after a run sealed some of it, the alarm seals
 * more, so that a mailbox that has just woken answers what woke it first.
 */
const RESEAL_DELAY_MS = 2000;

/** How long sealing waits after R2 failed it. */
const RESEAL_RETRY_MS = 60_000;

/** How many events one round hands to the workspace's webhooks. */
const EVENT_BATCH = 100;

/** How long the outbox waits after the workspace's webhooks couldn't take its events. */
const EVENT_RETRY_MS = 60_000;

/**
 * How long after something becomes of mail the mailbox sends the alarm tells the workspace's
 * webhooks, so that a burst of delivery events is told together. Mail that comes is told of as it
 * is indexed.
 */
const TELL_DELAY_MS = 1000;

/** What `email()` knows of a message before storing it. */
export interface Arrival {
	workspaceId: string;
	mailboxId: string;
	/** From `deliveryKey`: the same for every delivery of one message. */
	key: string;
	size: number;
	envelopeFrom: string;
	envelopeTo: string;
	from: string | null;
	/** Parsed from the full From before its listing is shortened. */
	senderAddress?: string | null;
	subject: string | null;
	date: string | null;
	messageId: string | null;
	// These two are missing from a Worker older than threads, which can still be running while a
	// deploy reaches every place. The object then finds the message's own id in `messageId`, and it
	// is stored without references.
	/** The id in `messageId`, from `ownId`. */
	ownId?: string | null;
	/** The ids it replies to or follows, from `referencedIds`. */
	references?: string[];
	/**
	 * The DMARC result of the server that took the mail: Cloudflare's, from `cloudflareVerdict`, or
	 * Resend's, from its API.
	 */
	dmarc: string | null;
	/** The domain the message is proved to come from, from `verifiedDomain` or `resendVerifiedDomain`. */
	verifiedDomain: string | null;
	/**
	 * Whether that sender is proved to have addressed it to `envelopeTo` (`Judge`). Missing from a
	 * Worker older than it, during a deploy, which proves nothing.
	 */
	addressed?: boolean;
	/**
	 * The membership of the agent that made the address it came to, when one did. Missing from a
	 * Worker older than agents' pages, during a deploy.
	 */
	cameFor?: string | null;
	/**
	 * How its raw mail will be sealed, from `RawMail.newSeal`, or null when it is kept as it comes.
	 * Missing from a Worker older than sealing, which writes it as it comes.
	 */
	seal?: string | null;
}

/**
 * Where to write a message's raw mail, and the seal to write it with: the one the arrival gave,
 * kept with its row. An object older than sealing gives none, and its mail is written as it comes.
 */
export type Begun =
	{ ok: true; id: string; object: string; seal: string | null } | { ok: false; reason: "full" };

/** A message the mailbox sends: the copy it keeps, and what Email Service is asked to send. */
export interface Sending {
	workspaceId: string;
	mailboxId: string;
	/** The membership of whoever sends it. */
	sentBy: string;
	/** The copy, as raw mail. */
	raw: string;
	/** Its headers as the copy has them. */
	from: string;
	subject: string;
	date: string;
	/** The address it is sent from, and those it goes to, joined. */
	envelopeFrom: string;
	envelopeTo: string;
	/** Mail's own id for it. */
	ownId: string;
	/** The ids it follows, which thread it. */
	references: string[];
	/**
	 * What the `EMAIL` binding's `send()` is given, and what Resend's request is made from, but for
	 * its files, which each try reads from the copy.
	 */
	request: EmailMessageBuilder;
	/** The files the copy carries, in its order, to find them there at each try. */
	files: SentFile[];
	/** How it goes: by its domain's setting when it was written. */
	provider: SendsWith;
	/** The draft's own id, which makes a second send of it the first one's. */
	draft: string;
	/** What the draft asks to send; the same draft with another is refused, not sent (WEB-342). */
	draftSum?: string;
	/**
	 * Whether it waits for a person to approve it before anything is sent, as an agent's mail to
	 * someone it isn't allowed to write to does.
	 */
	hold: boolean;
	/** What its writer said it was for, if anything. Optional, as a Worker on older code sends none. */
	context?: SentContext | null;
}

/** The states a person may discard a message the mailbox sent from. */
const DISCARDABLE = new Set(["held", "refused", "uncertain", "waiting", "discarded"]);
/** States a message can be in while some of its recipients have it and the others don't yet. */
const UNSENT_REACHED = new Set(["refused", "uncertain", "waiting"]);

/** A message waiting for a person to approve it, as the mailbox's page lists it. */
export type Awaiting = {
	id: string;
	threadId: string;
	subject: string | null;
	sentBy: string | null;
	arrivedAt: number;
};

/** An event in the outbox, with what its message is now; the message's fields are null once it's gone. */
type EventRow = {
	id: string;
	type: string;
	at: number;
	/** For mail the mailbox sends: its `SentFacts`, as JSON. */
	data: string | null;
	messageId: string | null;
	threadId: string | null;
	arrivedAt: number | null;
	fromHeader: string | null;
	subject: string | null;
	date: string | null;
	envelopeTo: string | null;
	size: number | null;
	dmarc: string | null;
	verifiedDomain: string | null;
	state: string | null;
};

/** A message as a try finds it. */
type Trying = {
	request: string;
	attempts: number;
	provider: string;
	workspaceId: string | null;
	idempotencyKey: string | null;
	/** 1 when a try under its idempotency key may have sent it. */
	maybeSent: number;
	/** Which saving of the workspace's Resend key the last try used. */
	keyVersion: string | null;
	/** The files its copy carries, as JSON, which the try reads from there. */
	files: string;
	/** 1 when it goes straight to mailboxes here, 0 through its provider, null until decided. */
	direct: number | null;
	/** When this try began, which tells it from any other: only this try may record how it went. */
	attemptedAt: number;
};

/** Who a message goes to, To and Cc, as its request names them. */
function addressesOf(request: EmailMessageBuilder): string[] {
	return [...listed(request.to), ...listed(request.cc)];
}

/** What became of a recipient of mail delivered here, to record with how the try went. */
type Recorded = Extract<DirectOutcome, { state: DeliveryState }>;

/** What a try records of a recipient, here or given up on. */
type Kept = { recipient: string; state: DeliveryState; detail: string | null };

/** How handing a message over went. */
type Delivered =
	| { ok: true; providerId: string | null; recipients?: Kept[] }
	| {
			ok: false;
			/** Recipients of mail delivered here whose record this try settles. */
			recipients?: Kept[];
			outcome: Outcome;
			detail: string | null;
			/** Whether Resend turned the request down, which spends its key. */
			answered: boolean;
			/** Whether this try may have sent it. */
			maybeSent: boolean;
	  };

export type Sent =
	| ({ ok: true; id: string; threadId: string } & SendStatus)
	// "busy": a send of the same draft is still storing its copy.
	| { ok: false; reason: "full" | "busy" }
	// "changed": this draft was sent before with other content, which has gone or may have.
	| { ok: false; reason: "changed"; first: SendState };

// Types, not interfaces, so that SQLite's rows can be read as them.

/** One message as a listing shows it. Header values are as sent, not decoded. */
export type StoredSummary = {
	id: string;
	threadId: string;
	arrivedAt: number;
	size: number;
	from: string | null;
	subject: string | null;
	date: string | null;
	dmarc: string | null;
	verifiedDomain: string | null;
	/** For a message the mailbox sent, the membership of whoever sent it. */
	sentBy: string | null;
	/** For a message the mailbox sent, its `SendStatus` as JSON. */
	sending: string | null;
	/** For a message that waited for approval, the membership of whoever approved it. */
	approvedBy: string | null;
	/** For a message the mailbox sent, its recipients' `Delivery` records as a JSON array. */
	deliveries: string;
	/** For a message the mailbox sent, how many addresses it went to; 0 for any other. */
	recipients: number;
	/**
	 * The envelope's recipients: for mail that arrived, the one address it was delivered to; for
	 * mail the mailbox sent, everyone it went to, separated by commas.
	 */
	envelopeTo: string;
	/**
	 * For a message the mailbox sent, what its writer said it was for, as JSON (`SentContext`).
	 * Missing from an object still on older code, during a deploy.
	 */
	context?: string | null;
};

export type StoredMessage = StoredSummary & {
	object: string;
	/** How its raw mail is sealed, as `RawRef` has it. */
	seal: string | null;
	envelopeFrom: string;
	messageId: string | null;
};

/** Where a listing goes on from: the last message it showed. */
export interface Cursor {
	arrivedAt: number;
	id: string;
}

/** Where a listing of threads goes on from: the last thread it showed. */
export interface ThreadCursor {
	latestAt: number;
	id: string;
}

/** One thread as a listing shows it. Header values are as sent, not decoded. */
export interface ThreadSummary {
	id: string;
	latestAt: number;
	count: number;
	/** Whether mail came in that the reader asked for hasn't read; absent when nobody was named. */
	unread?: boolean;
	/**
	 * The newest message's, like the proved domain beside it: anyone who knows a message's id and
	 * subject can start its thread, and their subject mustn't seem to come from whoever was proved.
	 */
	subject: string | null;
	/** The From headers of its first messages, each once, in the order they first wrote. */
	senders: (string | null)[];
	/** The domain its newest message is proved to come from. */
	latestVerifiedDomain: string | null;
}

/** A thread's own row. */
type ThreadRow = { id: string; latestAt: number; count: number };

/** A message in the Trash, as its page lists it. */
export type TrashedSummary = StoredSummary & {
	trashedAt: number;
	trashedBy: string | null;
	fromImport: number;
};

/** A page of a thread. */
export interface ThreadMessages {
	/** How many messages it has, on every page. */
	count: number;
	/** Its newest message's, as in `ThreadSummary`. */
	subject: string | null;
	/** Newest first. */
	messages: StoredSummary[];
}

const SUMMARY = `id, thread_id AS threadId, arrived_at AS arrivedAt, size, from_header AS "from",
	subject, date_header AS date, dmarc, verified_domain AS verifiedDomain, sent_by AS sentBy,
	(SELECT json_object('state', state, 'code', code, 'nextAt', next_at, 'detail', detail) FROM outgoing
		WHERE outgoing.message = message.id) AS sending,
	(SELECT approved_by FROM outgoing WHERE outgoing.message = message.id) AS approvedBy,
	${DELIVERIES_JSON} AS deliveries, ${RECIPIENT_COUNT} AS recipients, envelope_to AS envelopeTo,
	context`;

/**
 * One mailbox: its messages' index in SQLite, their raw mail in R2 under
 * `<workspace>/<mailbox>/`. Each mailbox has its own instance, named by the mailbox's id.
 *
 * It has no route of its own. The Worker reaches it after checking who is asking: `email()` after
 * looking the address up in the directory, pages after checking membership.
 *
 * Every R2 object is named here before it is written, as a pending message, and an alarm removes
 * those that never arrive. So R2 holds nothing the mailbox doesn't know about, and removing a
 * mailbox's prefix removes all of it. The `held` row keeps what the messages add up to, through
 * triggers, so that a delivery doesn't have to count them.
 *
 * Search indexes a message after it is stored, in the alarm, so a delivery never waits for its
 * mail to be parsed.
 */
export class Mailbox extends DurableObject<Cloudflare.Env> {
	/** Deliveries of one message finish one at a time, so a retry can't pass another unnoticed. */
	#finishing = new Map<string, Promise<unknown>>();
	#archiveWrites: HistoryWrites = {
		inFlight: new Set<string>(),
		schedule: (at) => this.#alarmBy(at),
	};

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		migrate(ctx.storage);
		// Messages that wait to be indexed, as after an upgrade, or when the object went away before
		// it set its alarm, are indexed soon. An index finds them.
		const waiting = ctx.storage.sql
			.exec("SELECT 1 FROM message WHERE state = 'stored' AND search_id IS NULL LIMIT 1")
			.toArray();
		if (waiting.length > 0) void ctx.blockConcurrencyWhile(() => this.#indexSoon());
		// So does the rebuild of search version 2, after the upgrade or one cut off.
		const rebuildAt = nextRebuild(ctx.storage, Date.now() + INDEX_DELAY_MS);
		if (rebuildAt !== null) void ctx.blockConcurrencyWhile(() => this.#alarmBy(rebuildAt));
		const senderAt = nextSenderCheck(ctx.storage.sql);
		if (senderAt !== null)
			void ctx.blockConcurrencyWhile(() => this.#alarmBy(Math.max(Date.now(), senderAt)));
		// Mail kept as it came is sealed once the deployment has a key, and the originals of what was
		// sealed are deleted when their window has passed, as after a stop between the two. So a
		// mailbox seals its old mail as it wakes, which any mail, read or alarm does. Mail under the
		// previous key is sealed again from the same alarm, which the daily run sets.
		const sealAt = this.#sealingDue();
		if (sealAt !== null) void ctx.blockConcurrencyWhile(() => this.#alarmBy(sealAt));
		const historyAt = historyDue(ctx.storage, this.#archiveWrites.inFlight);
		if (historyAt !== null)
			void ctx.blockConcurrencyWhile(() => this.#alarmBy(Math.max(Date.now(), historyAt)));
	}

	async #historyPlace(place: HistoryPlace): Promise<void> {
		assertHistoryPlace(this.ctx.storage, this.ctx.id.name, place);
		const found = await createDb(this.env.DB)
			.select({ id: schema.mailbox.id })
			.from(schema.mailbox)
			.where(
				and(
					eq(schema.mailbox.id, place.mailboxId),
					eq(schema.mailbox.organizationId, place.workspaceId),
				),
			)
			.limit(1);
		if (!found.length) throw new Error("Mailbox unavailable");
	}

	/** Internal RPCs; callers still check workspace membership and mailbox read access. */
	async historyInfo(place: HistoryPlace) {
		await this.#historyPlace(place);
		return readArchiveInfo(this.ctx.storage, rawMail(this.env), place);
	}

	async historyBundle(place: HistoryPlace): Promise<HistoryBundle | null> {
		await this.#historyPlace(place);
		return readArchive(this.ctx.storage, rawMail(this.env), place);
	}

	async publishHistory(
		place: HistoryPlace,
		input: Uint8Array<ArrayBuffer>,
		expected: string | null,
	): Promise<PublishResult> {
		await this.#historyPlace(place);
		this.#place(place.workspaceId, place.mailboxId);
		try {
			const result = await publishArchive(
				this.ctx.storage,
				rawMail(this.env),
				place,
				input,
				expected,
				() => this.#historyPlace(place),
				this.#archiveWrites,
			);
			if (result.status === "published") {
				try {
					await sealedUnderUnknown(createDb(this.env.DB), place.mailboxId);
				} catch {
					console.error("mailbox: noting archive key status failed");
				}
			}
			return result;
		} finally {
			const due = historyDue(this.ctx.storage, this.#archiveWrites.inFlight);
			if (due !== null) await this.#alarmBy(due);
		}
	}

	/** Reads for Gateweave Backup, run together and rolled back (`../backup-read.ts`). */
	backupRead(statements: unknown): BackupRow[][] {
		return readForBackup(this.ctx.storage, statements);
	}

	/** The ids of the deployment's keys, or null when it has no key to seal with. */
	async #keyIds(): Promise<KeyIds | null> {
		const { current, previous } = await secretsKeys(this.env);
		return current ? { current: current.id, previous: previous?.id ?? null } : null;
	}

	/**
	 * When the alarm next has mail to seal, or originals of sealed mail to delete, or null when it
	 * has neither.
	 */
	#sealingDue(): number | null {
		const sql = this.ctx.storage.sql;
		const stale = oldestStale(this.ctx.storage);
		const unsealed =
			rawMail(this.env).canSeal() &&
			sql
				.exec(
					`SELECT 1 FROM message INDEXED BY message_unsealed
					WHERE state = 'stored' AND seal IS NULL AND seal_failed_at IS NULL LIMIT 1`,
				)
				.toArray().length > 0;
		const times = [
			stale === null ? null : Math.max(stale + PENDING_MS, Date.now()),
			unsealed ? Date.now() + RESEAL_DELAY_MS : null,
		].filter((at): at is number => at !== null);
		return times.length > 0 ? Math.min(...times) : null;
	}

	/**
	 * What this mailbox still holds under the key before the current one, for the daily run, which
	 * also wakes it to seal that again: null when the deployment has no previous key. Mail R2
	 * failed on too often is tried again.
	 */
	async resealStatus(): Promise<(ResealStatus & { due: number }) | null> {
		const keys = await this.#keyIds();
		if (!keys?.previous) return null;
		const status = resealStatus(this.ctx.storage, { ...keys, previous: keys.previous });
		const archive = await inspectHistoryKeys(
			this.ctx.storage,
			rawMail(this.env),
			this.#placeOf(),
			keys.current,
			keys.previous,
		);
		// An archive that doesn't open is in both of its counts.
		const due = status.left + status.unopened + archive.left;
		status.left += archive.left;
		status.unopened += archive.unopened;
		if (waitsUnderPrevious(this.ctx.storage, keys)) {
			await this.#alarmBy(Date.now() + RESEAL_DELAY_MS);
		}
		if (archive.left > 0) await this.#alarmBy(Date.now() + RESEAL_DELAY_MS);
		return { ...status, due };
	}

	/**
	 * After a delivery that a Worker sealed under another key than the current one, as during a
	 * deploy, says to the daily run that this mailbox needs the previous key again, even if it had
	 * said it didn't. Never throws: the mail is kept either way.
	 */
	async #notAllUnderCurrent(id: string): Promise<void> {
		const seal = this.ctx.storage.sql
			.exec<{ seal: string | null }>("SELECT seal FROM message WHERE id = ?", id)
			.toArray()[0]?.seal;
		if (typeof seal !== "string") return;
		const keys = await this.#keyIds();
		const mailboxId = this.ctx.id.name;
		if (!keys || seal.startsWith(`v2.${keys.current}.`) || !mailboxId) return;
		try {
			await sealedUnderUnknown(createDb(this.env.DB), mailboxId);
		} catch (error) {
			console.error("mailbox: noting mail under an older key failed", {
				name: error instanceof Error ? error.name : "unknown",
			});
		}
	}

	/** What the alarm seals mail with. */
	#sealer(): Sealer {
		const raw = rawMail(this.env);
		return {
			copy: (from, object) => raw.sealedCopy(from, object),
			remove: (objects) => this.env.RAW_MAIL.delete(objects),
		};
	}

	/** Which of these addresses wrote mail this mailbox still keeps, out of the Trash. */
	async receivedFrom(addresses: string[]): Promise<{ found: string[]; pending: string[] }> {
		if (!addresses.length) return { found: [], pending: [] };
		const placeholders = addresses.map(() => "?").join(", ");
		const known = () =>
			this.ctx.storage.sql
				.exec<{ address: string }>(
					`SELECT DISTINCT sender_address AS address FROM message
			WHERE state = 'stored' AND trashed_at IS NULL AND sent_by IS NULL AND sender_check_at IS NULL
				AND sender_address IN (${placeholders})`,
					...addresses,
				)
				.toArray()
				.map(({ address }) => address);
		const found = known();
		const missing = addresses.filter((address) => !found.includes(address));
		if (!missing.length) return { found, pending: [] };
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				this.#checkOldSenders(missing),
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, INLINE_SENDER_CHECK_MS);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
		const confirmed = known();
		const pending = pendingSenders(
			this.ctx.storage.sql,
			addresses.filter((address) => !confirmed.includes(address)),
		);
		const next = nextSenderCheck(this.ctx.storage.sql);
		if (next !== null) await this.#alarmBy(Math.max(Date.now(), next));
		return { found: confirmed, pending };
	}

	#checkOldSenders(wanted?: string[]): Promise<void> {
		const raw = rawMail(this.env);
		return checkOldSenders(
			this.ctx.storage,
			async (ref) => {
				const object = await raw.get(ref, {
					offset: 0,
					length: Math.min(HEADER_BLOCK_LIMIT, ref.size),
				});
				return object?.body ?? null;
			},
			Date.now(),
			wanted,
		);
	}

	/**
	 * How much the mailbox holds, of how much it may, and when it last turned mail away for want of
	 * space, if nothing has arrived since.
	 */
	storage(): MailboxStorage {
		const held = this.ctx.storage.sql
			.exec<{ bytes: number; latest: number }>("SELECT bytes, latest FROM held")
			.one();
		const refusedAt = this.ctx.storage.kv.get<number>(REFUSED_FULL_AT) ?? null;
		return {
			used: held.bytes,
			limit: mailboxLimit(this.env),
			refusedAt: refusedAt !== null && refusedAt > held.latest ? refusedAt : null,
		};
	}

	/** Gives a message a place in R2, or says the mailbox is full. */
	async begin(arrival: Arrival): Promise<Begun> {
		const sql = this.ctx.storage.sql;
		// Read and written before anything is awaited, so two deliveries can't both take the last space.
		const held = sql
			.exec<{ bytes: number; latest: number }>("SELECT bytes, latest FROM held")
			.one();
		if (held.bytes + arrival.size > mailboxLimit(this.env)) {
			// A sender is only told to try later, so the mailbox's page says it for them.
			this.ctx.storage.kv.put(REFUSED_FULL_AT, Date.now());
			return { ok: false, reason: "full" };
		}
		this.#place(arrival.workspaceId, arrival.mailboxId);
		const id = crypto.randomUUID();
		const object = `${arrival.workspaceId}/${arrival.mailboxId}/${id}.eml`;
		// Later than everything before it, so the order of arrival is the order shown even when two
		// arrive within a millisecond.
		const arrivedAt = Math.max(Date.now(), held.latest + 1);
		const seal = typeof arrival.seal === "string" ? arrival.seal : null;
		sql.exec(
			`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from,
				envelope_to, from_header, subject, date_header, message_id, dmarc, verified_domain,
				own_id, subject_key, came_for, seal, addressed, sender_address, sender_check_at,
				sender_check_started)
			VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			arrival.key,
			object,
			arrival.size,
			arrivedAt,
			arrival.envelopeFrom,
			arrival.envelopeTo,
			arrival.from,
			arrival.subject,
			arrival.date,
			arrival.messageId,
			arrival.dmarc,
			arrival.verifiedDomain,
			arrival.ownId ?? messageIds(arrival.messageId)[0] ?? null,
			subjectKey(arrival.subject),
			arrival.cameFor ?? null,
			seal,
			arrival.addressed === true ? 1 : 0,
			arrival.senderAddress === undefined
				? receivedFromKeptHeader(arrival.from)
				: arrival.senderAddress,
			arrival.senderAddress === undefined ? 0 : null,
			arrival.senderAddress === undefined ? arrivedAt : null,
		);
		for (const ref of (arrival.references ?? []).slice(-MAX_REFERENCES)) {
			sql.exec("INSERT OR IGNORE INTO message_reference (message, ref) VALUES (?, ?)", id, ref);
		}
		if ((await this.ctx.storage.getAlarm()) === null) {
			await this.ctx.storage.setAlarm(Date.now() + PENDING_MS);
		}
		return { ok: true, id, object, seal };
	}

	/**
	 * Says a message's raw mail is in R2. A message already stored with the same delivery key and
	 * the same body is a retry, and this copy goes. With another body it is a different message,
	 * which stays, so someone who guessed a mail's headers can't get it dropped. "gone" means the
	 * mailbox no longer knows the delivery, and nothing keeps its mail.
	 */
	async finish(id: string): Promise<"stored" | "duplicate" | "gone"> {
		const row = this.ctx.storage.sql
			.exec<{ key: string }>(
				"SELECT delivery_key AS key FROM message WHERE id = ? AND state = 'pending'",
				id,
			)
			.toArray()[0];
		if (!row) return "gone";
		const key = row.key;
		const before = this.#finishing.get(key) ?? Promise.resolve();
		const turn = before.catch(() => {}).then(() => this.#finishOne(id, key));
		this.#finishing.set(key, turn);
		try {
			const result = await turn;
			if (result === "stored") {
				await this.#indexSoon();
				await this.#notAllUnderCurrent(id);
			}
			return result;
		} finally {
			if (this.#finishing.get(key) === turn) this.#finishing.delete(key);
		}
	}

	async #finishOne(id: string, key: string): Promise<"stored" | "duplicate" | "gone"> {
		const sql = this.ctx.storage.sql;
		const mine = sql
			.exec<Copy & RawRef>(
				`SELECT object, size, seal, ${COPY} FROM message WHERE id = ? AND state = 'pending'`,
				id,
			)
			.toArray()[0];
		if (!mine) return "gone";
		const earlier = sql
			.exec("SELECT 1 FROM message WHERE delivery_key = ? AND state = 'stored' LIMIT 1", key)
			.toArray();
		if (earlier.length === 0) return this.#store(id);

		const raw = rawMail(this.env);
		const myHash = await bodyHash(raw, mine);
		if (myHash === null) throw new Error("A delivered message isn't in R2");
		// The first message under a key was stored without its body's hash, as there was nothing to
		// compare it with then.
		const unhashed = sql
			.exec<{ id: string } & RawRef>(
				`SELECT id, object, size, seal FROM message
				WHERE delivery_key = ? AND state = 'stored' AND body_hash IS NULL`,
				key,
			)
			.toArray();
		for (const other of unhashed) {
			const hash = await bodyHash(raw, other);
			if (hash !== null) sql.exec("UPDATE message SET body_hash = ? WHERE id = ?", hash, other.id);
		}
		const kept = sql
			.exec<Copy & { id: string }>(
				`SELECT id, ${COPY} FROM message
				WHERE delivery_key = ? AND body_hash = ? AND state = 'stored' LIMIT 1`,
				key,
				myHash,
			)
			.toArray()[0];
		if (kept) {
			this.#cameAlso(kept, mine);
			// The mail goes before its row. Should deleting it fail, the row is still pending, and the
			// alarm removes both.
			await this.env.RAW_MAIL.delete(mine.object);
			sql.exec("DELETE FROM message WHERE id = ? AND state = 'pending'", id);
			return "duplicate";
		}
		sql.exec("UPDATE message SET body_hash = ? WHERE id = ?", myHash, id);
		return this.#store(id);
	}

	/** Notes on the kept copy what another copy of the same mail adds to it (`cameAlso`). */
	#cameAlso(kept: Copy & { id: string }, copy: Copy) {
		const merged = cameAlso(kept, copy, Date.now());
		if (!merged) return;
		this.ctx.storage.sql.exec(
			"UPDATE message SET envelope_to = ?, came_for = ? WHERE id = ?",
			merged.envelopeTo,
			merged.cameFor,
			kept.id,
		);
	}

	/**
	 * Stores a pending message in a thread. It joins one when it names a stored message here, a
	 * stored message names it, or the two name the same message, which may be one this mailbox never
	 * got, such as mail its people sent from elsewhere. Their subjects must be the same, too, once
	 * `Re:` and its kin are off. A subject alone never joins a thread, as anyone can write one. A
	 * message that links threads merges them into the one that began first.
	 */
	#store(id: string): "stored" | "gone" {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => {
			const me = sql
				.exec<{
					ownId: string | null;
					subjectKey: string;
					arrivedAt: number;
					sentBy: string | null;
				}>(
					`SELECT own_id AS ownId, subject_key AS subjectKey, arrived_at AS arrivedAt,
						sent_by AS sentBy
					FROM message WHERE id = ? AND state = 'pending'`,
					id,
				)
				.toArray()[0];
			if (!me) return "gone";
			const [first, ...others] = sql
				.exec<{ id: string }>(
					LINKED_THREADS,
					me.subjectKey,
					id,
					// A message with no id of its own can't be named; null matches nothing.
					me.ownId,
					id,
				)
				.toArray()
				.map((row) => row.id);
			const threadId = first ?? crypto.randomUUID();
			if (!first) {
				sql.exec(
					"INSERT INTO thread (id, first_at, latest_at, count) VALUES (?, ?, ?, 0)",
					threadId,
					me.arrivedAt,
					me.arrivedAt,
				);
			}
			for (const other of others) {
				// One part at a time, as a reply may link more threads than a statement takes values.
				mergeReads(sql, threadId, [other], me.sentBy === null ? me.arrivedAt : null);
				sql.exec("UPDATE message SET thread_id = ? WHERE thread_id = ?", threadId, other);
				sql.exec("DELETE FROM thread WHERE id = ?", other);
			}
			sql.exec("UPDATE message SET state = 'stored', thread_id = ? WHERE id = ?", threadId, id);
			this.#refreshThread(threadId);
			// Told to the workspace's webhooks from the outbox, so mail that is kept is always told
			// of, and mail that isn't never is. Of what the mailbox sends, only one held for approval
			// is told of now; one sent is told of once a provider takes it.
			if (me.sentBy === null) {
				sql.exec(
					"INSERT INTO event (id, type, message, at) VALUES (?, 'message.received', ?, ?)",
					crypto.randomUUID(),
					id,
					Date.now(),
				);
			} else if (
				sql.exec<{ state: string }>("SELECT state FROM outgoing WHERE message = ?", id).toArray()[0]
					?.state === "held"
			) {
				writeSentEvent(sql, "message.held", id);
			}
			return "stored";
		});
	}

	/**
	 * Sends a message a person or an agent wrote. Its copy is stored first, in its thread, as mail
	 * that arrives is, and then Email Service is asked to send it; the answer says what became of
	 * it. One to `hold` is only stored, until a person approves it. The copy counts against the
	 * mailbox's space, so a full mailbox sends nothing.
	 */
	async send(sending: Sending): Promise<Sent> {
		const sql = this.ctx.storage.sql;
		const raw = rawMail(this.env);
		const seal = await raw.newSeal();
		// The same draft again, as when its answer was lost: what became of it, not a second send.
		const earlier = this.drafted(sending.draft, sending.draftSum);
		if (earlier) return earlier;
		// Mail writes its copies in ASCII, so their length is their size, without a second copy.
		const size = /[\u0080-￿]/.test(sending.raw)
			? new TextEncoder().encode(sending.raw).length
			: sending.raw.length;
		const held = sql
			.exec<{ bytes: number; latest: number }>("SELECT bytes, latest FROM held")
			.one();
		if (held.bytes + size > mailboxLimit(this.env)) return { ok: false, reason: "full" };
		this.#place(sending.workspaceId, sending.mailboxId);
		const id = crypto.randomUUID();
		const object = `${sending.workspaceId}/${sending.mailboxId}/${id}.eml`;
		const arrivedAt = Math.max(Date.now(), held.latest + 1);
		// Pending until its copy is in R2, as a delivery is, so the alarm clears it should R2 fail.
		this.ctx.storage.transactionSync(() => {
			sql.exec(
				`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from,
					envelope_to, from_header, subject, date_header, message_id, own_id, subject_key, sent_by,
					seal, context)
				VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				`sent:${id}`,
				object,
				size,
				arrivedAt,
				sending.envelopeFrom,
				sending.envelopeTo,
				sending.from,
				sending.subject,
				sending.date,
				`<${sending.ownId}>`,
				sending.ownId,
				subjectKey(sending.subject),
				sending.sentBy,
				seal,
				sending.context ? JSON.stringify(sending.context) : null,
			);
			for (const ref of sending.references.slice(-MAX_REFERENCES)) {
				sql.exec("INSERT OR IGNORE INTO message_reference (message, ref) VALUES (?, ?)", id, ref);
			}
			// Not tried yet: should nothing try it, the alarm finds it waiting after a while. One held
			// for approval is left alone by the alarm.
			sql.exec(
				`INSERT INTO outgoing (message, state, request, attempted_at, draft, provider, workspace_id,
					idempotency_key, files, draft_sum)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				sending.hold ? "held" : "sending",
				JSON.stringify(sending.request),
				sending.hold ? null : Date.now(),
				sending.draft,
				sending.provider,
				sending.workspaceId,
				id,
				// A gateway of the version before gives none.
				JSON.stringify(sending.files ?? []),
				sending.draftSum ?? null,
			);
		});
		await this.#alarmBy(Date.now() + PENDING_MS);
		await raw.put({ object, size, seal }, sending.raw);
		if (this.#store(id) === "gone") throw new Error("The copy was given up before it was stored");
		const threadId = sql
			.exec<{ threadId: string }>("SELECT thread_id AS threadId FROM message WHERE id = ?", id)
			.one().threadId;
		await this.#indexSoon();
		if (sending.hold) return { ok: true, id, threadId, ...this.#status(id) };
		return { ok: true, id, threadId, ...((await this.#tryNow(id, "first")) ?? this.#status(id)) };
	}

	/**
	 * Sends a message that waited for approval, once, as approved by this membership. Null when
	 * there is no such message here, or it isn't waiting, as when someone approved or rejected it
	 * first.
	 */
	async approve(id: string, approvedBy: string): Promise<SendStatus | null> {
		// A person who put the thread's mail in the Trash hasn't meant an answer to go out.
		if (this.threadHasTrash(id)) return null;
		return this.#tryNow(id, "approve", approvedBy);
	}

	/** Whether the thread of this message holds mail in the Trash. */
	threadHasTrash(id: string): boolean {
		return (
			this.ctx.storage.sql
				.exec(
					`SELECT 1 FROM message WHERE trashed_at IS NOT NULL AND state = 'stored'
					AND thread_id = (SELECT thread_id FROM message WHERE id = ?) LIMIT 1`,
					id,
				)
				.toArray().length > 0
		);
	}

	/** The messages waiting for approval, the oldest first, with how many there are. */
	awaiting(limit: number): { count: number; messages: Awaiting[] } {
		const sql = this.ctx.storage.sql;
		const count = sql
			.exec<{ n: number }>(
				`SELECT count(*) AS n FROM outgoing JOIN message ON message.id = outgoing.message
				WHERE outgoing.state = 'held' AND message.state = 'stored'`,
			)
			.one().n;
		const messages = sql
			.exec<Awaiting>(
				`SELECT message.id AS id, message.thread_id AS threadId, message.subject AS subject,
					message.sent_by AS sentBy, message.arrived_at AS arrivedAt
				FROM outgoing JOIN message ON message.id = outgoing.message
				WHERE outgoing.state = 'held' AND message.state = 'stored'
				ORDER BY message.arrived_at, message.id LIMIT ?`,
				limit,
			)
			.toArray();
		return { count, messages };
	}

	/**
	 * What became of the message sent from this draft, or null when none was. Asked before a send,
	 * so that sending a draft again doesn't count as another message, and again within it.
	 */
	drafted(draft: string, sum?: string): Sent | null {
		const earlier = this.ctx.storage.sql
			.exec<{
				id: string;
				state: string;
				threadId: string | null;
				sum: string | null;
				sending: string;
			}>(
				`SELECT message.id AS id, message.state AS state, message.thread_id AS threadId,
					outgoing.draft_sum AS sum, outgoing.state AS sending
				FROM outgoing JOIN message ON message.id = outgoing.message WHERE outgoing.draft = ?`,
				draft,
			)
			.toArray()[0];
		if (!earlier) return null;
		// WEB-342: the same draft with other content is not the first send again. It is refused,
		// never sent, and never answered as sent: the person learns the first text went (or may have).
		if (sum && earlier.sum && earlier.sum !== sum) {
			return { ok: false, reason: "changed", first: earlier.sending as SendState };
		}
		if (earlier.state !== "stored" || earlier.threadId === null) {
			return { ok: false, reason: "busy" };
		}
		return { ok: true, id: earlier.id, threadId: earlier.threadId, ...this.#status(earlier.id) };
	}

	/**
	 * Sends again a message that was refused, or that may or may not have gone, as this membership
	 * asks. Null when there is no such message here, or it isn't one of those.
	 */
	async sendAgain(id: string, by: string | null = null): Promise<SendStatus | null> {
		return this.#tryNow(id, "again", null, by ?? undefined);
	}

	/**
	 * Deletes a message that isn't sent, whether held for approval, refused, uncertain or waiting to
	 * be tried again, or discarded already when deleting its copy failed. With `onlyHeld`, only one
	 * held for approval, for someone who may reject it but not discard others' mail. False when there
	 * is no such message here, or it is sent or being sent, or a mailbox here has it already, as one
	 * delivered straight to some of its recipients while it waits for the others' does: it isn't
	 * unsent any more. `by` is the membership that discards it.
	 */
	async discard(id: string, onlyHeld = false, by: string | null = null): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		const row = sql
			.exec<{ state: string }>("SELECT state FROM outgoing WHERE message = ?", id)
			.toArray()[0];
		if (!row || !DISCARDABLE.has(row.state)) return false;
		if (this.#reachedAny(id)) return false;
		// Checked here, with nothing awaited before it's marked: one approved meanwhile isn't held.
		if (onlyHeld && row.state !== "held") return false;
		return this.remove(id, by);
	}

	/**
	 * Asks Email Service, or Resend, to send a stored message now, and records how that went. The try
	 * is recorded before either is asked, so that should this object stop while it waits, the alarm
	 * finds the message uncertain rather than trying it again, or for Resend, which knows it by its
	 * key, tries it again. A person's try starts the count of tries over.
	 *
	 * Only from the state the caller found it in, checked as it changes: the first try of a new
	 * message, the alarm's of one that waits, or a person's of one refused or uncertain. A message
	 * discarded, deleted or tried by someone else meanwhile isn't sent, and the answer is null.
	 *
	 * A person who sends again one that stopped because the Resend key changed takes the new key.
	 * `by`, when they are known, is told as who sent it, should this try send it.
	 */
	async #tryNow(
		id: string,
		from: "first" | "due" | "again" | "approve",
		approvedBy: string | null = null,
		by?: string,
	): Promise<SendStatus | null> {
		const sql = this.ctx.storage.sql;
		const now = Date.now();
		const found = {
			first: "state = 'sending' AND attempts = 0",
			due: "state = 'waiting'",
			again: "state IN ('refused', 'uncertain')",
			approve: "state = 'held'",
		}[from];
		const row = sql
			.exec<Trying>(
				`UPDATE outgoing SET state = 'sending', attempted_at = ?, next_at = NULL,
					attempts = CASE WHEN ? THEN 1 ELSE attempts + 1 END,
					approved_by = coalesce(?, approved_by), approved_at = coalesce(?, approved_at),
					key_version = CASE WHEN ? AND code = ? THEN NULL ELSE key_version END
				WHERE message = ? AND ${found}
				RETURNING request, attempts, provider, workspace_id AS workspaceId,
					idempotency_key AS idempotencyKey, maybe_sent AS maybeSent, key_version AS keyVersion,
					files, direct, attempted_at AS attemptedAt`,
				now,
				from === "again" || from === "approve" ? 1 : 0,
				approvedBy,
				approvedBy === null ? null : now,
				from === "again" ? 1 : 0,
				KEY_CHANGED,
				id,
			)
			.toArray()[0];
		if (!row) return null;
		await this.#alarmBy(now + STALE_SENDING_MS);
		// The gateway asked the suppression list before every other try; one that waited asks again.
		const result =
			(from === "due" ? await this.#suppressed(row) : null) ?? (await this.#deliver(id, row));
		// The provider refusing mail is the server's trouble, whoever the message is from: one line
		// with the code, and a note /health/jobs shows until a send leaves again. A recipient's own
		// refusal, or Mail's own stop before the provider, is neither (AGT-420).
		if (result.ok) {
			this.ctx.waitUntil(clearTrouble(createDb(this.env.DB), MAIL_SEND, "send"));
		} else if (
			result.outcome.state === "refused" &&
			result.outcome.code &&
			providerTrouble(result.outcome.code)
		) {
			console.error(`mail-send: the provider refused: ${result.outcome.code}`);
			this.ctx.waitUntil(noteTrouble(createDb(this.env.DB), MAIL_SEND, "send"));
		}
		if (result.ok) {
			const told = this.ctx.storage.transactionSync(() => {
				const sent = sql
					.exec(
						`UPDATE outgoing SET state = 'sent', code = NULL, detail = NULL, provider_id = ?,
							sent_at = ?
						WHERE message = ? AND state = 'sending' AND attempted_at = ? RETURNING message`,
						result.providerId,
						Date.now(),
						id,
						row.attemptedAt,
					)
					.toArray();
				if (sent.length === 0) return false;
				writeSentEvent(sql, "message.sent", id, by);
				// After it is sent, as a provider's events come after it took the message.
				this.#recordHere(id, result.recipients);
				return true;
			});
			if (told) await this.#tellSoon();
		} else {
			const { outcome } = result;
			const told = this.ctx.storage.transactionSync(() => {
				const changed =
					sql
						.exec(
							`UPDATE outgoing SET state = ?, code = ?, next_at = ?, detail = ?,
								maybe_sent = max(maybe_sent, ?),
								idempotency_key = CASE WHEN ? AND maybe_sent = 0 THEN ? ELSE idempotency_key END
							WHERE message = ? AND state = 'sending' AND attempted_at = ? RETURNING message`,
							outcome.state,
							outcome.code,
							outcome.state === "waiting" ? outcome.nextAt : null,
							result.detail,
							result.maybeSent ? 1 : 0,
							// Resend turned that request down, and would only give the same answer to its key
							// again, so the next try, after a fix, needs a new one. Unless an earlier try under
							// it may have sent the message: only that key keeps a try from sending it twice.
							result.answered ? 1 : 0,
							crypto.randomUUID(),
							id,
							row.attemptedAt,
						)
						.toArray().length > 0;
				// Those who have it already aren't given it again by the next try.
				if (changed) this.#recordHere(id, result.recipients);
				return changed && (result.recipients?.length ?? 0) > 0;
			});
			if (told) await this.#tellSoon();
			if (outcome.state === "waiting") await this.#alarmBy(outcome.nextAt);
		}
		return this.#status(id);
	}

	/**
	 * Stops a try when an address the message goes to came onto the workspace's suppression list
	 * since it was written, before any provider is asked. Null to go on: none did, or D1 didn't
	 * answer, when the provider's own list still stands. Never throws.
	 */
	async #suppressed(row: Trying): Promise<Delivered | null> {
		// Written before the object kept its workspace, and so checked as it was written.
		if (!row.workspaceId) return null;
		const request = JSON.parse(row.request) as EmailMessageBuilder;
		let found: unknown[];
		try {
			found = await suppressedAmong(
				createDb(this.env.DB),
				row.workspaceId,
				addressesOf(request),
				Date.now(),
			);
		} catch {
			return null;
		}
		if (found.length === 0) return null;
		return {
			ok: false,
			// One that may have gone through Resend stays uncertain, as a refusal would say it didn't.
			outcome: { state: row.maybeSent === 1 ? "uncertain" : "refused", code: SUPPRESSED_CODE },
			detail: null,
			answered: false,
			maybeSent: false,
		};
	}

	/**
	 * Of mail waiting to be tried again, puts what a paused agent wrote, or someone no longer a
	 * member, in a person's hands: held, as an agent's policy would hold it, for someone to approve
	 * or reject. Mail a person approved is theirs and goes on. Says which it took. When D1 doesn't
	 * say who is paused, it takes all that someone wrote, to try in a minute, rather than send what a
	 * paused agent wrote.
	 */
	async #holdPaused(ids: string[]): Promise<Set<string>> {
		const sql = this.ctx.storage.sql;
		const writers = new Map<string, string>();
		for (const id of ids) {
			const row = sql
				.exec<{ by: string | null; approvedBy: string | null }>(
					`SELECT message.sent_by AS by, outgoing.approved_by AS approvedBy
					FROM message JOIN outgoing ON outgoing.message = message.id WHERE message.id = ?`,
					id,
				)
				.toArray()[0];
			if (row?.by && row.approvedBy === null) writers.set(id, row.by);
		}
		if (writers.size === 0) return new Set();
		let paused: Awaited<ReturnType<typeof heldWriters>>;
		try {
			paused = await heldWriters(createDb(this.env.DB), [...new Set(writers.values())]);
		} catch (error) {
			console.error("mailbox: D1 didn't say which agents are paused; their mail waits", {
				name: error instanceof Error ? error.name : "unknown",
			});
			const later = Date.now() + PAUSE_UNKNOWN_MS;
			for (const id of writers.keys()) {
				sql.exec(
					"UPDATE outgoing SET next_at = ? WHERE message = ? AND state = 'waiting'",
					later,
					id,
				);
			}
			return new Set(writers.keys());
		}
		const taken = [...writers].filter(([, by]) => paused.has(by)).map(([id]) => id);
		const why = (id: string) =>
			paused.get(writers.get(id) ?? "") === "left" ? HELD_LEFT_CODE : HELD_PAUSED_CODE;
		const held = this.ctx.storage.transactionSync(() =>
			taken.filter((id) => {
				const changed =
					sql
						.exec(
							`UPDATE outgoing SET state = 'held', next_at = NULL, code = ?, detail = NULL
							WHERE message = ? AND state = 'waiting' RETURNING message`,
							why(id),
							id,
						)
						.toArray().length > 0;
				if (changed) writeSentEvent(sql, "message.held", id);
				return changed;
			}),
		);
		if (held.length > 0) await this.#tellSoon();
		return new Set(taken);
	}

	/** Whether a mailbox here has the message already, as one delivered straight to it does. */
	#reachedAny(id: string): boolean {
		return (
			this.ctx.storage.sql
				.exec("SELECT 1 FROM delivery WHERE message = ? AND state = 'delivered' LIMIT 1", id)
				.toArray().length > 0
		);
	}

	/** Records what became of recipients of mail delivered here. In the caller's transaction. */
	#recordHere(id: string, recipients: Kept[] | undefined): void {
		const at = Date.now();
		for (const { recipient, state, detail } of recipients ?? []) {
			recordRecipient(this.ctx.storage.sql, id, { recipient, state, at, detail });
		}
	}

	/**
	 * Delivers a message straight to the mailboxes here it goes to, when it goes that way (see
	 * `direct.ts`), and says how that went; null when it goes through its provider. Which way is
	 * decided at its first try and kept, so that no later try sends through a provider what a mailbox
	 * here already has. One that may have gone through Resend stays with it. Never throws.
	 */
	async #direct(id: string, row: Trying): Promise<Delivered | null> {
		if (row.direct === 0) return null;
		const sql = this.ctx.storage.sql;
		const message = sql
			.exec<RawRef & { sender: string }>(
				"SELECT object, size, seal, envelope_from AS sender FROM message WHERE id = ?",
				id,
			)
			.toArray()[0];
		const place = this.#placeOf();
		if (!message || !place || !row.workspaceId) {
			if (row.direct === null) return null;
			// Decided already, so never through a provider now.
			const outcome = copyOutcome("wrong", row.attempts, Date.now(), false);
			return { ok: false, outcome, detail: null, answered: false, maybeSent: false };
		}
		const db = createDb(this.env.DB);
		const sender: Sender = {
			address: message.sender,
			mailboxId: place.mailboxId,
			workspaceId: row.workspaceId,
		};
		const recipients = [
			...new Set(
				addressesOf(JSON.parse(row.request) as EmailMessageBuilder).map((address) =>
					address.trim().toLowerCase(),
				),
			),
		];
		if (row.direct === null) {
			let direct = false;
			if (deliversDirectly(this.env) && row.maybeSent === 0) {
				try {
					const lookUp = dnsLookup(this.env.DNS_RESOLVER_URL || DEFAULT_DNS_RESOLVER);
					direct = await goesDirectly(db, lookUp, sender, recipients, new Date());
				} catch (error) {
					// It still arrives through the provider, as before.
					console.error("mailbox: D1 didn't say where mail goes; it goes through its provider", {
						name: error instanceof Error ? error.name : "unknown",
					});
				}
			}
			// Only while this try still has it: one that took too long to decide may have been given up
			// on, and another try may have decided since. Then this one goes no further either way.
			const decided = sql
				.exec(
					`UPDATE outgoing SET direct = ?
					WHERE message = ? AND state = 'sending' AND direct IS NULL AND attempted_at = ?
					RETURNING direct`,
					direct ? 1 : 0,
					id,
					row.attemptedAt,
				)
				.toArray();
			if (decided.length === 0) {
				const outcome = { state: "uncertain", code: DIRECT_UNAVAILABLE_CODE } as const;
				return { ok: false, outcome, detail: null, answered: false, maybeSent: false };
			}
			if (!direct) return null;
		} else {
			let own: boolean;
			try {
				// Checked at every try, as the copies say the mail is proved to come from its domain.
				// Deciding checked it for the first.
				own = await isOwnSender(db, sender, new Date());
			} catch {
				const next = WAITS_MS.busy[row.attempts - 1];
				const code = DIRECT_UNAVAILABLE_CODE;
				return {
					ok: false,
					outcome:
						next === undefined
							? { state: "uncertain", code }
							: { state: "waiting", code, nextAt: Date.now() + next },
					detail: null,
					answered: false,
					maybeSent: false,
				};
			}
			if (!own) {
				const outcome = { state: "refused", code: DIRECT_SENDER_CODE } as const;
				return { ok: false, outcome, detail: null, answered: false, maybeSent: false };
			}
		}
		const now = Date.now();
		let raw: Uint8Array<ArrayBuffer> | null;
		try {
			raw = await rawMail(this.env).bytes(message);
		} catch (error) {
			const unopened = error instanceof SealError && error.kind === "unopened";
			return {
				ok: false,
				outcome: copyOutcome(unopened ? "wrong" : "unavailable", row.attempts, now, false),
				detail: null,
				answered: false,
				maybeSent: false,
			};
		}
		if (!raw) {
			const outcome = copyOutcome("wrong", row.attempts, now, false);
			return { ok: false, outcome, detail: null, answered: false, maybeSent: false };
		}
		// An earlier try's recipients that have it, or never will, aren't given it again.
		const settled = new Set(
			sql
				.exec<{ recipient: string }>(
					"SELECT recipient FROM delivery WHERE message = ? AND state <> 'deferred'",
					id,
				)
				.toArray()
				.map(({ recipient }) => recipient),
		);
		const outcomes = await deliverHere(
			db,
			raw,
			message.sender,
			recipients.filter((recipient) => !settled.has(recipient)),
			// A mailbox may send to its own address, and then stores what it sent as mail it got.
			(mailboxId) => (mailboxId === place.mailboxId ? this : mailboxStub(mailboxId)),
		);
		const recorded = outcomes.filter(
			(one): one is Recorded => one.state !== "full" && one.state !== "unavailable",
		);
		const left = outcomes.filter((one) => one.state === "full" || one.state === "unavailable");
		if (left.length === 0) return { ok: true, providerId: null, recipients: recorded };
		const code = left.some((one) => one.state === "full")
			? DIRECT_FULL_CODE
			: DIRECT_UNAVAILABLE_CODE;
		const next = WAITS_MS.busy[row.attempts - 1];
		if (next !== undefined) {
			return {
				ok: false,
				outcome: { state: "waiting", code, nextAt: now + next },
				detail: null,
				answered: false,
				maybeSent: false,
				recipients: recorded,
			};
		}
		// Out of tries: sent to those who have it, and not delivered to the rest.
		const failed = notStored(
			left.map(({ recipient, state }) => ({
				recipient,
				state: state === "full" ? "full" : "unavailable",
			})),
		);
		return { ok: true, providerId: null, recipients: [...recorded, ...failed] };
	}

	/**
	 * Notes on the sender's domain how a try that asked Email Service went. This is only a signal
	 * for the domain's settings: mail sending never depends on it, and a directory failure must not
	 * change what became of the message. The provider's code is kept, never its message, which may
	 * name people or mail.
	 */
	async #noteEmailServiceAttempt(
		request: EmailMessageBuilder,
		workspaceId: string | null,
		state: "succeeded" | "validation-error" | "transient-error" | "failed",
		error: unknown = null,
	): Promise<void> {
		if (!workspaceId) return;
		const from = typeof request.from === "string" ? request.from : request.from?.email;
		const domain = from?.slice(from.lastIndexOf("@") + 1).toLowerCase();
		if (!domain) return;
		const at = new Date();
		try {
			const { mailDomain } = schema;
			await createDb(this.env.DB)
				.update(mailDomain)
				.set({
					sendAttemptState: state,
					sendAttemptAt: at,
					sendAttemptError: state === "succeeded" ? null : errorCode(error),
				})
				.where(
					and(
						eq(mailDomain.organizationId, workspaceId),
						eq(mailDomain.name, domain),
						eq(mailDomain.sendsWith, "cloudflare"),
						or(isNull(mailDomain.sendAttemptAt), lt(mailDomain.sendAttemptAt, at)),
					),
				);
		} catch (writeError) {
			console.error("mailbox: noting a domain's send attempt failed", {
				name: writeError instanceof Error ? writeError.name : "unknown",
			});
		}
	}

	/**
	 * Stops a try through a provider when the address it goes from is no longer the mailbox's own on
	 * a proved domain, as after it waited for a person or for another try. Null to go on. Never
	 * throws: when D1 doesn't answer, nothing is sent either.
	 */
	async #senderGone(id: string, row: Trying): Promise<Delivered | null> {
		const message = this.ctx.storage.sql
			.exec<{ sender: string }>("SELECT envelope_from AS sender FROM message WHERE id = ?", id)
			.toArray()[0];
		const place = this.#placeOf();
		// Written before the object kept its place or workspace, and so checked only as it was written.
		if (!message || !place || !row.workspaceId) return null;
		let kind: "lost" | "unchecked";
		try {
			const sender: Sender = {
				address: message.sender,
				mailboxId: place.mailboxId,
				workspaceId: row.workspaceId,
			};
			if (await isOwnSender(createDb(this.env.DB), sender, new Date())) return null;
			kind = "lost";
		} catch {
			kind = "unchecked";
		}
		const outcome = senderOutcome(kind, row.attempts, Date.now(), row.maybeSent === 1);
		return { ok: false, outcome, detail: null, answered: false, maybeSent: false };
	}

	/** Hands a message to Email Service or Resend once, and says how that went. Never throws. */
	async #deliver(id: string, row: Trying): Promise<Delivered> {
		const direct = await this.#direct(id, row);
		if (direct) return direct;
		const lost = await this.#senderGone(id, row);
		if (lost) return lost;
		const written = JSON.parse(row.request) as EmailMessageBuilder;
		const kept = JSON.parse(row.files) as SentFile[];
		const files = kept.length > 0 ? await this.#filesOf(id, kept) : [];
		if (!Array.isArray(files)) {
			// Nothing was asked of a provider, though an earlier try through Resend may have sent it.
			return {
				ok: false,
				outcome: copyOutcome(files.unread, row.attempts, Date.now(), row.maybeSent === 1),
				detail: null,
				answered: false,
				maybeSent: false,
			};
		}
		const request = files.length > 0 ? { ...written, attachments: files } : written;
		if (row.provider !== "resend") {
			try {
				// The binding sends a string's content as it is, Base64 and all, whatever its docs say
				// (measured 2026-11-09), so the files go to it as bytes.
				const result = await this.env.EMAIL.send(
					files.length > 0
						? {
								...written,
								attachments: files.map((file) => ({
									...file,
									content:
										typeof file.content === "string" ? bytesOfBase64(file.content) : file.content,
								})),
							}
						: written,
				);
				this.ctx.waitUntil(this.#noteEmailServiceAttempt(written, row.workspaceId, "succeeded"));
				return { ok: true, providerId: result.messageId };
			} catch (error) {
				this.ctx.waitUntil(
					this.#noteEmailServiceAttempt(written, row.workspaceId, sendAttemptStateOf(error), error),
				);
				const outcome = outcomeOf(error, row.attempts, Date.now());
				// Kept, so that a later try that is stopped doesn't say the message never went.
				const maybeSent = outcome.state === "uncertain";
				return { ok: false, outcome, detail: null, answered: false, maybeSent };
			}
		}
		const earlier = row.maybeSent === 1;
		const failed = (failure: ResendFailure): Delivered => ({
			ok: false,
			outcome: resendOutcome(failure, row.attempts, Date.now(), earlier),
			detail: failure.detail,
			answered: failure.answered,
			maybeSent: failure.kind === "unsure",
		});
		const stopped = (code: string): Delivered => ({
			ok: false,
			outcome: { state: earlier ? "uncertain" : "refused", code: `${RESEND_CODE}${code}` },
			detail: null,
			answered: false,
			maybeSent: false,
		});
		let opened: Awaited<ReturnType<typeof openProviderKey>>;
		try {
			// Read at each try, so a key replaced or removed meanwhile is the one that counts.
			opened = await openProviderKey(
				createDb(this.env.DB),
				this.env,
				row.workspaceId ?? "",
				"resend",
			);
		} catch {
			// D1 didn't answer, and nothing was asked of Resend.
			return failed({
				kind: "busy",
				code: `${RESEND_CODE}key_unavailable`,
				detail: null,
				answered: false,
			});
		}
		// Nothing goes this time, but an earlier try may have, so its key stays.
		if (!opened.ok) return stopped(opened.code);
		// Resend knows an idempotency key only in the account that sent it, so after a try that may
		// have gone, one through another key could send it twice.
		if (earlier && row.keyVersion !== null && row.keyVersion !== opened.version) {
			return stopped("key_changed");
		}
		// Kept before Resend is asked, as the try may never say how it went.
		this.ctx.storage.sql.exec(
			"UPDATE outgoing SET key_version = ? WHERE message = ? AND state = 'sending'",
			opened.version,
			id,
		);
		const answer = await sendWithResend({
			api: this.env.RESEND_API_URL || RESEND_API,
			key: opened.key,
			request,
			idempotencyKey: row.idempotencyKey ?? id,
		});
		return answer.ok ? { ok: true, providerId: answer.id } : failed(answer.failure);
	}

	/**
	 * The files of a message the mailbox sends, in Base64, as both providers take them: their bytes
	 * read from its copy, and their names, types and ids as they were checked when it was written, so
	 * nothing reading the copy does to those reaches the providers. `unread` when R2 failed, or when
	 * the copy is gone or doesn't hold the files kept for it, one for one and byte for byte.
	 */
	async #filesOf(
		id: string,
		kept: SentFile[],
	): Promise<EmailAttachment[] | { unread: "unavailable" | "wrong" }> {
		const row = this.ctx.storage.sql
			.exec<RawRef>("SELECT object, size, seal FROM message WHERE id = ?", id)
			.toArray()[0];
		if (!row) return { unread: "wrong" };
		let bytes: Uint8Array<ArrayBuffer>;
		try {
			const read = await rawMail(this.env).bytes(row);
			if (!read) return { unread: "wrong" };
			bytes = read;
		} catch (error) {
			// A copy that doesn't open under the server's key won't by trying again.
			return {
				unread: error instanceof SealError && error.kind === "unopened" ? "wrong" : "unavailable",
			};
		}
		let found: Attachment[];
		try {
			found = (await PostalMime.parse(bytes, { attachmentEncoding: "base64" })).attachments;
		} catch {
			return { unread: "wrong" };
		}
		if (found.length !== kept.length) return { unread: "wrong" };
		const files: EmailAttachment[] = [];
		for (const [at, file] of kept.entries()) {
			const read = found[at];
			const content = typeof read?.content === "string" ? read.content : null;
			const contentId = read?.contentId?.replace(/^<|>$/g, "") || null;
			if (content === null || base64Size(content) !== file.bytes || contentId !== file.contentId) {
				return { unread: "wrong" };
			}
			const sent = { content, filename: file.filename, type: file.type };
			files.push(
				file.contentId === null
					? { ...sent, disposition: "attachment" }
					: { ...sent, disposition: "inline", contentId: file.contentId },
			);
		}
		return files;
	}

	/**
	 * Records providers' delivery events for messages this mailbox sent, all or none. Says for each
	 * whether its message is here.
	 */
	async recordDeliveries(events: DeliveryEvent[]): Promise<boolean[]> {
		const sql = this.ctx.storage.sql;
		const found = this.ctx.storage.transactionSync(() =>
			events.map((event) => recordDelivery(sql, event)),
		);
		if (found.some(Boolean)) await this.#tellSoon();
		return found;
	}

	/**
	 * What became of a message the mailbox sends. When it is gone, deleted while it was sent, nobody
	 * knows whether it went.
	 */
	#status(id: string): SendStatus {
		return (
			this.ctx.storage.sql
				.exec<SendStatus>(
					"SELECT state, code, next_at AS nextAt, detail FROM outgoing WHERE message = ?",
					id,
				)
				.toArray()[0] ?? { state: "uncertain", code: null, nextAt: null, detail: null }
		);
	}

	/** Has the alarm run by then, unless it runs sooner anyway. */
	async #alarmBy(at: number): Promise<void> {
		const set = await this.ctx.storage.getAlarm();
		if (set === null || set > at) await this.ctx.storage.setAlarm(at);
	}

	/** Brings a thread's row up to date with its messages, and removes it when it has none. */
	#refreshThread(threadId: string): void {
		const sql = this.ctx.storage.sql;
		// What a listing counts is the mail out of the Trash. The thread itself stays while any of its
		// mail is stored, so that a message restored from the Trash goes back into it.
		const now = sql
			.exec<{ stored: number; count: number; firstAt: number | null; latestAt: number | null }>(
				`SELECT count(*) AS stored, count(*) FILTER (WHERE trashed_at IS NULL) AS count,
					coalesce(min(arrived_at) FILTER (WHERE trashed_at IS NULL), min(arrived_at)) AS firstAt,
					coalesce(max(arrived_at) FILTER (WHERE trashed_at IS NULL), max(arrived_at)) AS latestAt
				FROM message WHERE thread_id = ? AND state = 'stored'`,
				threadId,
			)
			.one();
		if (now.stored === 0 || now.firstAt === null || now.latestAt === null) {
			sql.exec("DELETE FROM thread WHERE id = ?", threadId);
			return;
		}
		sql.exec(
			"UPDATE thread SET count = ?, first_at = ?, latest_at = ? WHERE id = ?",
			now.count,
			now.firstAt,
			now.latestAt,
			threadId,
		);
	}

	/**
	 * Puts a stored message in the Trash, from which it can be restored, as `by` (a person's
	 * membership). Nothing leaves R2 and its space stays taken until it is deleted for good. False
	 * when there is no such message here, it is in the Trash already, or it is mail this mailbox
	 * hasn't sent yet, which is discarded rather than trashed, so that it can never go out later.
	 */
	async trash(id: string, by: string): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		const trashed = this.ctx.storage.transactionSync(() => {
			const unsent = sql
				.exec(
					`SELECT 1 FROM outgoing WHERE message = ? AND state IN ('held', 'waiting', 'refused', 'uncertain', 'sending')`,
					id,
				)
				.toArray();
			if (unsent.length > 0) return false;
			const row = sql
				.exec<{ threadId: string | null }>(
					`UPDATE message SET trashed_at = ?, trashed_by = ?
					WHERE id = ? AND state = 'stored' AND trashed_at IS NULL
					RETURNING thread_id AS threadId`,
					Date.now(),
					by,
					id,
				)
				.toArray()[0];
			if (!row) return false;
			if (row.threadId) this.#refreshThread(row.threadId);
			return true;
		});
		if (trashed) await this.#alarmBy(Date.now() + TRASH_MS);
		return trashed;
	}

	/** Takes a message out of the Trash, back where it was. False when it isn't in the Trash. */
	restore(id: string): boolean {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => {
			const row = sql
				.exec<{ threadId: string | null }>(
					`UPDATE message SET trashed_at = NULL, trashed_by = NULL, trashed_from_import = 0
					WHERE id = ? AND state = 'stored' AND trashed_at IS NOT NULL
					RETURNING thread_id AS threadId`,
					id,
				)
				.toArray()[0];
			if (!row) return false;
			if (row.threadId) this.#refreshThread(row.threadId);
			return true;
		});
	}

	/** What the Trash holds, the most recently trashed first, and how many bytes it takes. */
	trashed(limit: number): {
		messages: TrashedSummary[];
		count: number;
		bytes: number;
		/** When this was read: emptying what it shows leaves what came later. */
		listedAt: number;
	} {
		const take = Math.min(Math.max(1, limit), MAX_LISTED);
		const sql = this.ctx.storage.sql;
		const total = sql
			.exec<{ count: number; bytes: number | null }>(
				`SELECT count(*) AS count, sum(size) AS bytes FROM message
				WHERE state = 'stored' AND trashed_at IS NOT NULL`,
			)
			.one();
		const messages = sql
			.exec<TrashedSummary>(
				`SELECT ${SUMMARY}, trashed_at AS trashedAt, trashed_by AS trashedBy,
					trashed_from_import AS fromImport
				FROM message WHERE state = 'stored' AND trashed_at IS NOT NULL
				ORDER BY trashed_at DESC, id DESC LIMIT ?`,
				take,
			)
			.toArray();
		return { messages, count: total.count, bytes: total.bytes ?? 0, listedAt: Date.now() };
	}

	/** Deletes one message in the Trash for good. False when it isn't in the Trash. */
	async deleteForever(id: string, by: string): Promise<boolean> {
		const inTrash = this.ctx.storage.sql
			.exec(
				"SELECT 1 FROM message WHERE id = ? AND state = 'stored' AND trashed_at IS NOT NULL",
				id,
			)
			.toArray();
		if (inTrash.length === 0) return false;
		return this.remove(id, by);
	}

	/**
	 * Deletes for good what is in the Trash: everything, for an owner who empties it, or what has
	 * been there `TRASH_MS` and didn't come with an import, for the alarm. At most `PURGE_BATCH` at a
	 * time; "more" when some are left.
	 */
	async purgeTrash(
		everything: boolean,
		by: string | null = null,
		listedAt: number | null = null,
	): Promise<"done" | "more"> {
		// An owner empties what the Trash held when its page was listed: mail put there since stays.
		const before = everything ? (listedAt ?? Number.MAX_SAFE_INTEGER) : Date.now() - TRASH_MS;
		const rows = this.ctx.storage.sql
			.exec<{ id: string }>(
				everything
					? `SELECT id FROM message WHERE state = 'stored' AND trashed_at IS NOT NULL
						AND trashed_at <= ? ORDER BY trashed_at LIMIT ?`
					: `SELECT id FROM message WHERE state = 'stored' AND trashed_at <= ?
						AND trashed_from_import = 0 ORDER BY trashed_at LIMIT ?`,
				before,
				PURGE_BATCH + 1,
			)
			.toArray();
		for (const { id } of rows.slice(0, PURGE_BATCH)) {
			await this.remove(id, by, before);
		}
		return rows.length > PURGE_BATCH ? "more" : "done";
	}

	/** When the alarm next has Trash to delete for good, or null. */
	#nextPurge(): number | null {
		const at = this.ctx.storage.sql
			.exec<{ at: number | null }>(
				`SELECT min(trashed_at) AS at FROM message
				WHERE state = 'stored' AND trashed_at IS NOT NULL AND trashed_from_import = 0`,
			)
			.one().at;
		return at === null ? null : at + TRASH_MS;
	}

	/** Stored messages, newest first, after `before` when given. */
	list(before: Cursor | null, limit: number): StoredSummary[] {
		const take = Math.min(Math.max(1, limit), MAX_LISTED);
		const sql = this.ctx.storage.sql;
		const rows = before
			? sql.exec<StoredSummary>(
					`SELECT ${SUMMARY} FROM message WHERE state = 'stored' AND trashed_at IS NULL AND (arrived_at, id) < (?, ?)
					ORDER BY arrived_at DESC, id DESC LIMIT ?`,
					before.arrivedAt,
					before.id,
					take,
				)
			: sql.exec<StoredSummary>(
					`SELECT ${SUMMARY} FROM message WHERE state = 'stored' AND trashed_at IS NULL
					ORDER BY arrived_at DESC, id DESC LIMIT ?`,
					take,
				);
		return rows.toArray();
	}

	/**
	 * What an agent did in this mailbox, newest first: the mail it wrote, what of that waits for a
	 * person, and the mail that came to the addresses it made. Up to `limit` of each.
	 */
	ofAgent(
		memberId: string,
		limit: number,
	): { wrote: StoredSummary[]; held: StoredSummary[]; received: StoredSummary[] } {
		const take = Math.min(Math.max(1, limit), MAX_LISTED);
		const sql = this.ctx.storage.sql;
		const newest = (column: "sent_by" | "came_for") =>
			sql
				.exec<StoredSummary>(
					`SELECT ${SUMMARY} FROM message WHERE ${column} = ? AND state = 'stored' AND trashed_at IS NULL
					ORDER BY arrived_at DESC, id DESC LIMIT ?`,
					memberId,
					take,
				)
				.toArray();
		// From the held ones, by `outgoing_due`: an agent can have written far more than waits. The
		// `+` keeps SQLite from going through all it wrote by `message_sent_by` instead.
		const held = sql
			.exec<StoredSummary>(
				`SELECT ${SUMMARY} FROM message
				WHERE id IN (SELECT message FROM outgoing WHERE state = 'held')
					AND +sent_by = ? AND +state = 'stored' AND trashed_at IS NULL
				ORDER BY arrived_at DESC, id DESC LIMIT ?`,
				memberId,
				take,
			)
			.toArray();
		return { wrote: newest("sent_by"), held, received: newest("came_for") };
	}

	/** Threads, the one with the newest message first, after `before` when given. */
	threads(
		before: ThreadCursor | null,
		limit: number,
		reader: string | null = null,
	): ThreadSummary[] {
		const take = Math.min(Math.max(1, limit), MAX_LISTED);
		const sql = this.ctx.storage.sql;
		const rows = (
			before
				? sql.exec<ThreadRow>(
						`SELECT id, latest_at AS latestAt, count FROM thread WHERE (latest_at, id) < (?, ?) AND ${OUT_OF_TRASH}
						ORDER BY latest_at DESC, id DESC LIMIT ?`,
						before.latestAt,
						before.id,
						take,
					)
				: sql.exec<ThreadRow>(
						`SELECT id, latest_at AS latestAt, count FROM thread WHERE ${OUT_OF_TRASH}
						ORDER BY latest_at DESC, id DESC LIMIT ?`,
						take,
					)
		).toArray();
		return this.#withUnread(
			rows.map((thread) => this.#summary(thread)),
			reader,
		);
	}

	/**
	 * Threads that have every word someone typed, in one message or several, the one with the newest
	 * message first, after `before` when given. Nothing when what they typed has nothing to look
	 * for. A message in the Trash counts for no word.
	 */
	search(
		typed: string,
		before: ThreadCursor | null,
		limit: number,
		reader: string | null = null,
	): ThreadSummary[] {
		const sql = this.ctx.storage.sql;
		const folded = ftsWords(typed, true);
		const asTyped = ftsWords(typed);
		if (folded.length === 0) return [];
		const take = Math.min(Math.max(1, limit), MAX_LISTED);
		// Each word is looked for on its own, so that a question may hold one and its answer another.
		const matching = folded.map(() => `id IN (${MATCHING_THREADS})`).join(" AND ");
		const sought = folded.flatMap((word, at) => [word, asTyped[at] ?? word]);
		const rows = (
			before
				? sql.exec<ThreadRow>(
						`SELECT id, latest_at AS latestAt, count FROM thread
						WHERE ${matching} AND (latest_at, id) < (?, ?)
						ORDER BY latest_at DESC, id DESC LIMIT ?`,
						...sought,
						before.latestAt,
						before.id,
						take,
					)
				: sql.exec<ThreadRow>(
						`SELECT id, latest_at AS latestAt, count FROM thread WHERE ${matching}
						ORDER BY latest_at DESC, id DESC LIMIT ?`,
						...sought,
						take,
					)
		).toArray();
		return this.#withUnread(
			rows.map((thread) => this.#summary(thread)),
			reader,
		);
	}

	/**
	 * When a person first looks at this mailbox. Mail that came before then counts as read for
	 * them, so a mailbox full of old mail doesn't show it all as new.
	 */
	#readerSince(reader: string): number {
		const sql = this.ctx.storage.sql;
		const found = sql
			.exec<{ since: number }>("SELECT since FROM reader WHERE member = ?", reader)
			.toArray()[0];
		if (found) return found.since;
		const now = Date.now();
		sql.exec("INSERT INTO reader (member, since) VALUES (?, ?)", reader, now);
		return now;
	}

	// A thread is unread for someone when a message came in (`sent_by` is null for what arrived)
	// from their first look on, and after what they last read of it. Nothing this mailbox sends
	// makes it so, whoever wrote it: a colleague's or an agent's mail as much as their own. Mail in
	// the Trash doesn't either.
	static readonly #UNREAD = `EXISTS (
		SELECT 1 FROM message
		WHERE message.thread_id = thread.id AND message.state = 'stored'
			AND message.trashed_at IS NULL AND message.sent_by IS NULL
			AND message.arrived_at >= ?
			AND message.arrived_at > coalesce(
				(SELECT read_upto FROM thread_read WHERE member = ? AND thread_id = thread.id), -1)
	)`;

	#withUnread(summaries: ThreadSummary[], reader: string | null): ThreadSummary[] {
		if (reader === null) return summaries;
		// Even an empty page is a first look: what arrives after it is new.
		const since = this.#readerSince(reader);
		if (summaries.length === 0) return summaries;
		const ids = summaries.map((summary) => summary.id);
		const unread = new Set(
			this.ctx.storage.sql
				.exec<{ id: string }>(
					`SELECT id FROM thread WHERE id IN (${ids.map(() => "?").join(", ")})
					AND ${Mailbox.#UNREAD}`,
					...ids,
					since,
					reader,
				)
				.toArray()
				.map((row) => row.id),
		);
		return summaries.map((summary) => ({ ...summary, unread: unread.has(summary.id) }));
	}

	/** How many threads have mail this person hasn't read, counted up to `cap`. */
	unreadCount(reader: string, cap: number): number {
		const since = this.#readerSince(reader);
		const take = Math.min(Math.max(1, cap), MAX_LISTED);
		return this.ctx.storage.sql
			.exec<{ n: number }>(
				`SELECT count(*) AS n FROM (
					SELECT 1 FROM thread WHERE ${Mailbox.#UNREAD}
					ORDER BY latest_at DESC LIMIT ?
				)`,
				since,
				reader,
				take,
			)
			.one().n;
	}

	/**
	 * Marks a thread read for one person, up to the newest message it holds now: one that comes
	 * in later makes it unread again. Nobody else's state changes, and an agent never calls this.
	 */
	markThreadRead(reader: string, threadId: string): void {
		const sql = this.ctx.storage.sql;
		const newest = sql
			.exec<{ at: number | null }>(
				"SELECT max(arrived_at) AS at FROM message WHERE thread_id = ? AND state = 'stored'",
				threadId,
			)
			.one().at;
		if (newest === null) return;
		this.#readerSince(reader);
		sql.exec(
			`INSERT INTO thread_read (member, thread_id, read_upto) VALUES (?, ?, ?)
			ON CONFLICT (member, thread_id) DO UPDATE SET read_upto = max(read_upto, excluded.read_upto)`,
			reader,
			threadId,
			newest,
		);
	}

	/** A thread as a listing shows it. */
	#summary(thread: ThreadRow): ThreadSummary {
		const latest = this.#newest(thread.id);
		// From its first messages only, so that a long thread costs no more than a short one.
		const senders = this.ctx.storage.sql
			.exec<{ from: string | null }>(
				`SELECT "from" FROM (
					SELECT from_header AS "from", arrived_at FROM message
					WHERE thread_id = ? AND state = 'stored' AND trashed_at IS NULL ORDER BY arrived_at, id LIMIT ?
				)
				GROUP BY "from" ORDER BY min(arrived_at) LIMIT ?`,
				thread.id,
				SENDERS_READ,
				MAX_SENDERS,
			)
			.toArray()
			.map((row) => row.from);
		return {
			...thread,
			subject: latest?.subject ?? null,
			senders,
			latestVerifiedDomain: latest?.verifiedDomain ?? null,
		};
	}

	/** A thread's newest message, which its line in a listing speaks for. */
	#newest(threadId: string) {
		return this.ctx.storage.sql
			.exec<{ subject: string | null; verifiedDomain: string | null }>(
				`SELECT subject, verified_domain AS verifiedDomain FROM message
				WHERE thread_id = ? AND state = 'stored' AND trashed_at IS NULL ORDER BY arrived_at DESC, id DESC LIMIT 1`,
				threadId,
			)
			.toArray()[0];
	}

	/**
	 * A thread's messages, newest first, after `before` when given, with how many it has and its
	 * newest message's subject. Null when there is no such thread here. The defaults are for a
	 * Worker from before a thread had pages, which can still be running while a deploy reaches
	 * every place.
	 */
	thread(
		threadId: string,
		before: Cursor | null = null,
		limit = MAX_LISTED,
	): ThreadMessages | null {
		const sql = this.ctx.storage.sql;
		const row = sql
			.exec<{ count: number }>("SELECT count FROM thread WHERE id = ?", threadId)
			.toArray()[0];
		// A thread whose mail is all in the Trash is found only there.
		if (!row || row.count === 0) return null;
		const take = Math.min(Math.max(1, limit), MAX_LISTED);
		const messages = (
			before
				? sql.exec<StoredSummary>(
						`SELECT ${SUMMARY} FROM message
						WHERE thread_id = ? AND state = 'stored' AND trashed_at IS NULL AND (arrived_at, id) < (?, ?)
						ORDER BY arrived_at DESC, id DESC LIMIT ?`,
						threadId,
						before.arrivedAt,
						before.id,
						take,
					)
				: sql.exec<StoredSummary>(
						`SELECT ${SUMMARY} FROM message WHERE thread_id = ? AND state = 'stored' AND trashed_at IS NULL
						ORDER BY arrived_at DESC, id DESC LIMIT ?`,
						threadId,
						take,
					)
		).toArray();
		return { count: row.count, subject: this.#newest(threadId)?.subject ?? null, messages };
	}

	/** One stored message, or null when there is no such message here. */
	get(id: string): StoredMessage | null {
		return (
			this.ctx.storage.sql
				.exec<StoredMessage>(
					`SELECT ${SUMMARY}, object, seal, envelope_from AS envelopeFrom,
						message_id AS messageId
					FROM message WHERE id = ? AND state = 'stored' AND trashed_at IS NULL`,
					id,
				)
				.toArray()[0] ?? null
		);
	}

	/**
	 * Deletes a stored message, which frees its space. Its mail goes first, so a failure leaves the
	 * message as it was. False when there is no such message. `by` is the membership that deletes
	 * it: one held for approval is rejected by them, which the workspace's webhooks are told.
	 */
	async remove(
		id: string,
		by: string | null = null,
		trashedBefore: number | null = null,
	): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		const row = sql
			.exec<{ object: string; stale: string | null }>(
				`SELECT object, stale_object AS stale FROM message WHERE id = ?1 AND state = 'stored'
					AND (?2 IS NULL OR trashed_at <= ?2)`,
				id,
				trashedBefore,
			)
			.toArray()[0];
		if (!row) return false;
		// One that isn't sent is discarded before anything is awaited, a state no try starts from:
		// the alarm, a person's Send again or an approval could otherwise send it while its copy goes.
		const told = this.ctx.storage.transactionSync(() => {
			const outgoing = sql
				.exec<{ state: string; request: string }>(
					"SELECT state, request FROM outgoing WHERE message = ?",
					id,
				)
				.toArray()[0];
			const was = outgoing?.state;
			if (outgoing && UNSENT_REACHED.has(outgoing.state) && this.#reachedAny(id)) {
				// Some recipients have it, delivered straight to them while it waited for the others: it
				// was sent, to them, and goes no further. The rest are told it failed.
				sql.exec(
					`UPDATE outgoing SET state = 'sent', code = NULL, detail = NULL, next_at = NULL,
						sent_at = ?
					WHERE message = ?`,
					Date.now(),
					id,
				);
				writeSentEvent(sql, "message.sent", id, by);
				const have = new Set(
					sql
						.exec<{ recipient: string }>(
							"SELECT recipient FROM delivery WHERE message = ? AND state <> 'deferred'",
							id,
						)
						.toArray()
						.map(({ recipient }) => recipient),
				);
				const request = JSON.parse(outgoing.request) as EmailMessageBuilder;
				for (const recipient of new Set(addressesOf(request).map((a) => a.trim().toLowerCase()))) {
					if (have.has(recipient)) continue;
					recordRecipient(sql, id, {
						recipient,
						state: "failed",
						at: Date.now(),
						detail: "Its sender deleted it before it reached them.",
					});
				}
				return true;
			}
			sql.exec(
				`UPDATE outgoing SET state = 'discarded', next_at = NULL
				WHERE message = ? AND state IN ('held', 'waiting', 'refused', 'uncertain')`,
				id,
			);
			// Told while the message is still here: the event keeps what it was, and it goes below.
			if (was === "held") writeSentEvent(sql, "message.rejected", id, by);
			return was === "held";
		});
		if (told) await this.#tellSoon();
		// The mail's own object, the original a sealed copy replaced, and a copy being written,
		// under the current key or, from before it changed, the previous.
		const keys = await this.#keyIds();
		const objects = (object: string, stale: string | null) => [
			object,
			sealedName(object),
			...[keys?.current, keys?.previous]
				.filter((key): key is string => typeof key === "string")
				.map((key) => rekeyedName(object, id, key)),
			...(stale ? [stale] : []),
		];
		await this.env.RAW_MAIL.delete(objects(row.object, row.stale));
		for (;;) {
			const moved = this.ctx.storage.transactionSync(() => {
				// Read again: another message may have merged its thread while R2 was deleting, and the
				// alarm may have switched the message to its sealed copy.
				const now = sql
					.exec<{ threadId: string; object: string; stale: string | null }>(
						`SELECT thread_id AS threadId, object, stale_object AS stale FROM message WHERE id = ?`,
						id,
					)
					.toArray()[0];
				if (now && now.object !== row.object) return now;
				sql.exec("DELETE FROM message WHERE id = ?", id);
				// Somebody else deleted it meanwhile: this call freed no space.
				if (!now) return null;
				// There is room again, so the page no longer says mail is turned away. A next one that
				// still doesn't fit says so anew.
				this.ctx.storage.kv.delete(REFUSED_FULL_AT);
				this.#refreshThread(now.threadId);
				return null;
			});
			if (!moved) return true;
			row.object = moved.object;
			await this.env.RAW_MAIL.delete(objects(moved.object, moved.stale));
		}
	}

	/**
	 * Removes everything this mailbox holds: its index first, then its raw mail. Safe to run again,
	 * which the daily run does for every removal.
	 */
	async destroy(prefix: string): Promise<void> {
		if (!/^[0-9A-Za-z_-]+\/[0-9A-Za-z_-]+\/$/.test(prefix)) throw new Error("Not a mailbox prefix");
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
		await deletePrefix(this.env.RAW_MAIL, prefix);
	}

	/**
	 * Which workspace and mailbox this object is, as the first delivery or send to it said. One that
	 * has done neither since it began keeping that, but sent mail before, takes its mailbox from its
	 * own name and its workspace from that mail, and keeps them: an approval, a rejection or a
	 * delivery event may be what it tells of first.
	 */
	#placeOf(): { workspaceId: string; mailboxId: string } | null {
		const sql = this.ctx.storage.sql;
		const kept = sql
			.exec<{ workspaceId: string; mailboxId: string }>(
				"SELECT workspace_id AS workspaceId, mailbox_id AS mailboxId FROM place",
			)
			.toArray()[0];
		if (kept) return kept;
		const mailboxId = this.ctx.id.name;
		const sent = sql
			.exec<{ workspaceId: string }>(
				"SELECT workspace_id AS workspaceId FROM outgoing WHERE workspace_id IS NOT NULL LIMIT 1",
			)
			.toArray()[0];
		if (!mailboxId || !sent) return null;
		this.#place(sent.workspaceId, mailboxId);
		return { workspaceId: sent.workspaceId, mailboxId };
	}

	/** Keeps which workspace and mailbox this object is, for the events it tells of. */
	#place(workspaceId: string, mailboxId: string): void {
		this.ctx.storage.sql.exec(
			"INSERT OR IGNORE INTO place (only, workspace_id, mailbox_id) VALUES (1, ?, ?)",
			workspaceId,
			mailboxId,
		);
	}

	/**
	 * Hands the outbox's events to the workspace's webhook object, oldest first, and drops them
	 * once it has them. One of mail that came whose message is gone by then, as when someone removed
	 * it, is dropped untold; one of mail the mailbox sends keeps what it tells of, and is told. When
	 * the object can't take them, they wait for the alarm to try again.
	 */
	async #tellWebhooks(): Promise<"done" | "more" | "failed"> {
		const sql = this.ctx.storage.sql;
		const rows = sql
			.exec<EventRow>(
				`SELECT event.id AS id, event.type AS type, event.at AS at, event.data AS data,
					message.id AS messageId,
					message.thread_id AS threadId, message.arrived_at AS arrivedAt,
					message.from_header AS fromHeader, message.subject AS subject,
					message.date_header AS date, message.envelope_to AS envelopeTo, message.size AS size,
					message.dmarc AS dmarc, message.verified_domain AS verifiedDomain,
					message.state AS state
				FROM event LEFT JOIN message ON message.id = event.message
				ORDER BY event.at, event.id LIMIT ?`,
				EVENT_BATCH + 1,
			)
			.toArray();
		if (rows.length === 0) return "done";
		const batch = rows.slice(0, EVENT_BATCH);
		const place = this.#placeOf();
		const events = batch.flatMap((row): MailEvent[] => {
			if (row.type !== "message.received") {
				return row.data === null
					? []
					: [
							{
								id: row.id,
								type: row.type as SentEventType,
								at: row.at,
								sent: JSON.parse(row.data) as SentFacts,
							},
						];
			}
			return row.state === "stored" && row.messageId && row.threadId && row.arrivedAt !== null
				? [
						{
							id: row.id,
							type: "message.received",
							message: {
								id: row.messageId,
								threadId: row.threadId,
								arrivedAt: row.arrivedAt,
								from: row.fromHeader,
								subject: row.subject,
								date: row.date,
								envelopeTo: row.envelopeTo ?? "",
								size: row.size ?? 0,
								dmarc: row.dmarc,
								verifiedDomain: row.verifiedDomain,
							},
						},
					]
				: [];
		});
		if (place && events.length > 0) {
			try {
				// The workspace's webhooks are where the Worker reaches them (`webhooksStub`).
				await ownObjects(this.env.WEBHOOKS)
					.getByName(place.workspaceId)
					.accept(place.workspaceId, place.mailboxId, events);
			} catch (error) {
				console.error("mailbox: telling webhooks of mail failed; the alarm tries again", {
					name: error instanceof Error ? error.name : "unknown",
				});
				return "failed";
			}
		}
		for (const row of batch) sql.exec("DELETE FROM event WHERE id = ?", row.id);
		return rows.length > EVENT_BATCH ? "more" : "done";
	}

	/** Has the alarm run soon to index what waits, unless it runs sooner anyway. */
	async #indexSoon(): Promise<void> {
		const at = Date.now() + INDEX_DELAY_MS;
		const set = await this.ctx.storage.getAlarm();
		if (set === null || set > at) await this.ctx.storage.setAlarm(at);
	}

	/** Has the alarm run soon to tell the workspace's webhooks what the outbox holds. */
	async #tellSoon(): Promise<void> {
		await this.#alarmBy(Date.now() + TELL_DELAY_MS);
	}

	/**
	 * Seals a few messages' mail kept as it came, or under the previous key, and deletes the
	 * originals of what was sealed `PENDING_MS` ago. Last in the alarm, and never throws, so that what it can't do holds up none
	 * of the rest. Says too when the next original is due, or null, and whether the archive could not
	 * be sealed again: that waits for the next alarm, as the daily run sets one while it is due.
	 */
	async #sealSome(): Promise<{
		sealed: Resealed;
		staleAt: number | null;
		archiveFailed: boolean;
	}> {
		try {
			const sealer = this.#sealer();
			const stale = await dropStale(this.ctx.storage, sealer, Date.now() - PENDING_MS);
			const keys = await this.#keyIds();
			const sealed = keys ? await resealBatch(this.ctx.storage, sealer, keys) : "done";
			const place = this.#placeOf();
			const archiveFailed =
				keys !== null &&
				place !== null &&
				(await rekeyHistory(
					this.ctx.storage,
					rawMail(this.env),
					place,
					keys.current,
					this.#archiveWrites,
				)) === "failed";
			let historyRetry = false;
			try {
				await cleanHistory(
					this.ctx.storage,
					(objects) => this.env.RAW_MAIL.delete(objects),
					this.#archiveWrites.inFlight,
				);
			} catch {
				historyRetry = true;
				this.ctx.storage.sql.exec(
					"UPDATE history_pointer SET expires_at = ? WHERE state = 'retired' AND expires_at <= ?",
					Date.now() + RESEAL_RETRY_MS,
					Date.now(),
				);
				console.error("mailbox: deleting retired archive failed");
			}
			const oldest = oldestStale(this.ctx.storage);
			return {
				sealed: stale === "failed" && sealed === "done" ? "failed" : sealed,
				// Not when R2 just failed to delete them: that retries after a minute, not at once.
				staleAt: historyRetry
					? Date.now() + RESEAL_RETRY_MS
					: oldest === null || stale === "failed"
						? null
						: oldest + PENDING_MS,
				archiveFailed,
			};
		} catch (error) {
			// The storage, not R2, which the run handles: as when the mailbox was removed meanwhile.
			// No alarm is set for it, so a removed mailbox isn't woken again; the next start finds
			// what is left.
			console.error("mailbox: sealing mail failed", {
				name: error instanceof Error ? error.name : "unknown",
			});
			return { sealed: "done", staleAt: null, archiveFailed: false };
		}
	}

	/**
	 * Removes deliveries that never said they arrived, with whatever part of them reached R2, and
	 * indexes stored messages for search.
	 */
	/**
	 * The alarm's work, and in every case a next alarm (AGT-420): should any step throw, the next one
	 * is set a minute on before the error goes up, so the platform's few retries are not all this
	 * mailbox has.
	 */
	override async alarm(): Promise<void> {
		try {
			await this.#alarmWork();
			await this.#countStep("alarm", "ok");
		} catch (error) {
			const set = await this.ctx.storage.getAlarm();
			const retryAt = Date.now() + ALARM_RETRY_MS;
			await this.ctx.storage.setAlarm(set === null ? retryAt : Math.min(set, retryAt));
			await this.#countStep("alarm", "failed");
			throw error;
		}
	}

	/**
	 * A step of the alarm that failed on our side three times in a row is noted in D1 until it works
	 * again, for GET /health/jobs (AGT-420). A receiver that refuses is its owner's matter, not counted.
	 */
	#countStep(step: string, outcome: "ok" | "idle" | "failed"): Promise<void> {
		return countAlarmStep(
			this.ctx.storage,
			this.env.DB,
			`mailbox:${this.ctx.id.name ?? this.ctx.id.toString()}`,
			step,
			outcome,
		);
	}

	async #alarmWork(): Promise<void> {
		const sql = this.ctx.storage.sql;
		// Marked before anything is awaited. A delivery that finishes from here on finds its row gone
		// and is tried again, rather than being stored with its mail deleted below.
		sql.exec(
			"UPDATE message SET state = 'expired' WHERE state = 'pending' AND arrived_at <= ?",
			Date.now() - PENDING_MS,
		);
		const expired = sql
			.exec<{ id: string; object: string }>(
				"SELECT id, object FROM message WHERE state = 'expired'",
			)
			.toArray();
		// R2 deletes at most a thousand keys at once. A row goes once its mail has, so what fails
		// here is still expired when the alarm is tried again. A delete that fails stops none of the
		// sends below; it is tried again in a minute (AGT-420).
		let cleanupFailed = false;
		try {
			for (let at = 0; at < expired.length; at += 1000) {
				const chunk = expired.slice(at, at + 1000);
				await this.env.RAW_MAIL.delete(chunk.map((row) => row.object));
				for (const row of chunk) sql.exec("DELETE FROM message WHERE id = ?", row.id);
			}
		} catch (error) {
			cleanupFailed = true;
			console.error("mailbox: expired mail not deleted yet", {
				name: error instanceof Error ? error.name : "unknown",
			});
		}
		await this.#countStep(
			"clean-up",
			cleanupFailed ? "failed" : expired.length > 0 ? "ok" : "idle",
		);
		const told = await this.#tellWebhooks();
		await this.#countStep("delivery-events", told === "failed" ? "failed" : "ok");
		const stale = Date.now() - STALE_SENDING_MS;
		// A stored message whose first try never began, as when this object stopped just before it,
		// sent nothing, so it waits to be tried.
		sql.exec(
			`UPDATE outgoing SET state = 'waiting', next_at = ?
			WHERE state = 'sending' AND attempts = 0 AND attempted_at <= ?
				AND message IN (SELECT id FROM message WHERE state = 'stored')`,
			Date.now(),
			stale,
		);
		// A mailbox here keeps a message once, so a try of one delivered straight to them that never
		// said how it went is tried again while there are tries left, whichever provider its domain
		// has: taken first, so that Resend's rule below doesn't take it as Resend's.
		sql.exec(
			`UPDATE outgoing SET state = 'waiting', next_at = ?, code = ?
			WHERE state = 'sending' AND direct = 1 AND attempts > 0 AND attempts <= ?
				AND attempted_at <= ?`,
			Date.now(),
			DIRECT_UNAVAILABLE_CODE,
			WAITS_MS.busy.length,
			stale,
		);
		// Resend knows a message by its key for a day, so one of its tries that never said how it went
		// is tried again, as a failure that may have sent it would be, while there are tries left.
		sql.exec(
			`UPDATE outgoing SET state = 'waiting', next_at = ?, code = ?, maybe_sent = 1
			WHERE state = 'sending' AND provider = 'resend' AND attempts > 0 AND attempts <= ?
				AND attempted_at <= ?`,
			Date.now(),
			`${RESEND_CODE}unreachable`,
			WAITS_MS.busy.length,
			stale,
		);
		// A try that never said how it went may have sent the message, so it isn't tried again.
		sql.exec(
			`UPDATE outgoing SET state = 'uncertain', maybe_sent = 1,
				code = CASE WHEN direct = 1 THEN ? WHEN provider = 'resend' THEN ? END
			WHERE state = 'sending' AND attempts > 0 AND attempted_at <= ?`,
			DIRECT_UNAVAILABLE_CODE,
			`${RESEND_CODE}unreachable`,
			stale,
		);
		const due = sql
			.exec<{ id: string }>(
				`SELECT message AS id FROM outgoing WHERE state = 'waiting' AND next_at <= ?
					AND message NOT IN (SELECT id FROM message WHERE trashed_at IS NOT NULL)
				ORDER BY next_at LIMIT 20`,
				Date.now(),
			)
			.toArray();
		const taken = await this.#holdPaused(due.map(({ id }) => id));
		// Each is tried only if it still waits when its turn comes.
		for (const { id } of due) if (!taken.has(id)) await this.#tryNow(id, "due");
		const purged = await this.purgeTrash(false);
		const raw = rawMail(this.env);
		await this.#checkOldSenders();
		const indexed = await indexBatch(this.ctx.storage, (message) => searchable(raw, message));
		await this.#countStep("index", indexed === "failed" ? "failed" : "ok");
		// New mail comes first. What the rebuild can't read isn't counted: search finds it as before.
		const rebuildAt =
			indexed === "more"
				? null
				: await rebuildBatch(this.ctx.storage, (message) => searchable(raw, message, true));
		// New mail that failed is tried again after its wait, not with each batch of the rebuild.
		const rebuildFrom = indexed === "failed" ? Date.now() + INDEX_RETRY_MS : 0;
		const { sealed, staleAt, archiveFailed } = await this.#sealSome();
		await this.#countStep("reseal", sealed === "failed" || archiveFailed ? "failed" : "ok");
		const next = sql
			.exec<{ at: number | null }>(
				"SELECT min(arrived_at) AS at FROM message WHERE state = 'pending'",
			)
			.one();
		const sends = sql
			.exec<{ waiting: number | null; sending: number | null }>(
				`SELECT (SELECT min(next_at) FROM outgoing WHERE state = 'waiting') AS waiting,
					(SELECT min(attempted_at) FROM outgoing WHERE state = 'sending') AS sending`,
			)
			.one();
		// A delivery may have set the alarm while this ran, and the soonest wins.
		const times = [
			next.at === null ? null : next.at + PENDING_MS,
			nextSenderCheck(sql),
			sends.waiting,
			sends.sending === null ? null : sends.sending + STALE_SENDING_MS,
			indexed === "more" ? Date.now() : indexed === "failed" ? Date.now() + INDEX_RETRY_MS : null,
			rebuildAt === null ? null : Math.max(rebuildAt, rebuildFrom),
			told === "more" ? Date.now() : told === "failed" ? Date.now() + EVENT_RETRY_MS : null,
			purged === "more" ? Date.now() : this.#nextPurge(),
			sealed === "more"
				? Date.now() + RESEAL_DELAY_MS
				: sealed === "failed"
					? Date.now() + RESEAL_RETRY_MS
					: null,
			staleAt,
			cleanupFailed ? Date.now() + ALARM_RETRY_MS : null,
			historyDue(this.ctx.storage, this.#archiveWrites.inFlight),
			await this.ctx.storage.getAlarm(),
		].filter((at): at is number => at !== null);
		if (times.length > 0) await this.ctx.storage.setAlarm(Math.min(...times));
	}
}

/** Deletes every object under a prefix, a thousand at a time. */
export async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
	for (;;) {
		const listed = await bucket.list({ prefix, limit: 1000 });
		if (listed.objects.length > 0) await bucket.delete(listed.objects.map((o) => o.key));
		if (!listed.truncated) return;
	}
}
