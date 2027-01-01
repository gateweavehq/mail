/** Filling a mailbox's search index, a few stored messages at a time, from its object's alarm. */
import type { MigratedStorage } from "./schema";
import { folded, type Searchable } from "./search";

/** How many messages one run of the alarm indexes for search. */
export const INDEX_BATCH = 20;

/**
 * Stored messages that wait to be indexed, the newest first. Named, as SQLite would otherwise find
 * them through the index on `search_id` and sort them all on every run.
 */
export const WAITING = `SELECT id, object, size, seal, subject, from_header AS "from"
	FROM message INDEXED BY message_unsearched
	WHERE state = 'stored' AND search_id IS NULL ORDER BY arrived_at DESC, id DESC LIMIT ?`;

/** How long the rebuild leaves a message it failed for the first time: an outage may be over. */
export const REBUILD_SOON_MS = 60 * 60 * 1000;
/** How long it leaves one that failed again, as its mail is likely gone or doesn't open. */
export const REBUILD_LATER_MS = 24 * 60 * 60 * 1000;
/** How long it waits after it could rebuild none of a batch, as R2 is likely failing. */
export const REBUILD_PAUSE_MS = 60_000;

const TO_REBUILD = `FROM message INDEXED BY message_unsearched_v2
	WHERE state = 'stored' AND search_id IS NOT NULL AND search_v2 IS NULL`;
const REBUILT = `SELECT id, object, size, seal, subject, from_header AS "from",
	search_v2_retry AS retry ${TO_REBUILD}`;

/** Messages the first index holds and version 2 doesn't, never tried yet, the newest first. */
export const REBUILDING = `${REBUILT} AND search_v2_retry IS NULL
	ORDER BY arrived_at DESC, id DESC LIMIT ?`;

/** Those the rebuild failed before and may try again by now, the longest due first. */
export const REBUILDING_AGAIN = `${REBUILT} AND search_v2_retry <= ?
	ORDER BY search_v2_retry LIMIT ?`;

/** When the next message waits for version 2: null, which sorts first, for one never tried. */
export const NEXT_REBUILD = `SELECT search_v2_retry AS retry ${TO_REBUILD}
	ORDER BY search_v2_retry LIMIT 1`;

/**
 * The threads with a message that matches, each message by the one index that answers for it:
 * version 2 when it holds the message, the first otherwise. So search finds all mail while the
 * rebuild runs, and a message whose mail can't be read any more as the first index found it. Takes
 * the query folded, then as typed. `CROSS JOIN` keeps SQLite from running the query once for each
 * message.
 */
export const MATCHING_THREADS = `SELECT message.thread_id FROM message_search_v2
	CROSS JOIN message ON message.search_id = message_search_v2.rowid
	WHERE message_search_v2 MATCH ? AND message.state = 'stored' AND message.trashed_at IS NULL
UNION ALL
SELECT message.thread_id FROM message_search
	CROSS JOIN message ON message.search_id = message_search.rowid
	WHERE message_search MATCH ? AND message.state = 'stored' AND message.trashed_at IS NULL
		AND message.search_v2 IS NULL`;

/** A message that waits to be indexed, as `WAITING` reads it. */
export type Waiting = {
	id: string;
	object: string;
	size: number;
	seal: string | null;
	subject: string | null;
	from: string | null;
};

/**
 * What a run did: indexed all that waited, left more for the next, or couldn't read the mail of
 * some, which a later run tries again.
 */
export type Indexed = "done" | "more" | "failed";

/** What a message is found by when nothing it holds could be written: nothing. */
const NOTHING: Searchable = { subject: "", sender: "", attachments: "", body: "" };

/**
 * Indexes a few stored messages, the newest first, so that new mail can be found soon even while
 * a mailbox's older mail waits. A message whose mail can't be read is left for a later run while
 * the rest are indexed, so one can't hold up the others.
 */
export async function indexBatch(
	storage: MigratedStorage,
	read: (message: Waiting) => Promise<Searchable>,
): Promise<Indexed> {
	const sql = storage.sql;
	const waiting = sql.exec<Waiting>(WAITING, INDEX_BATCH + 1).toArray();
	const batch = waiting.slice(0, INDEX_BATCH);
	let failures = 0;
	for (const message of batch) {
		let found: Searchable;
		try {
			found = await read(message);
		} catch (error) {
			console.error("mailbox: reading a message to index it failed; it will be tried again", {
				name: error instanceof Error ? error.name : "unknown",
			});
			failures++;
			continue;
		}
		// What a message holds must never stop the alarm, which also expires deliveries: when its
		// entry can't be written, it is found by its headers, or by nothing, rather than not indexed.
		const entries = [found, { ...found, attachments: "", body: "" }, NOTHING];
		let written = false;
		for (const entry of entries) {
			try {
				write(storage, message.id, entry);
				written = true;
				break;
			} catch (error) {
				console.error("mailbox: writing a message's search entry failed", {
					name: error instanceof Error ? error.name : "unknown",
				});
			}
		}
		// Not even an empty entry: the storage itself is failing, as when it is full.
		if (!written) failures++;
	}
	// When none of the batch could be read or written, R2 or the storage is likely failing: running
	// again at once won't help. So are 20 messages whose mail R2 always fails to give, which would
	// hold up older mail.
	if (failures > 0 && failures === batch.length) return "failed";
	if (waiting.length > INDEX_BATCH) return "more";
	return failures > 0 ? "failed" : "done";
}

/** When the rebuild of version 2 has work next: `now` when some waits, null when none is left. */
export function nextRebuild(storage: MigratedStorage, now: number): number | null {
	const next = storage.sql.exec<{ retry: number | null }>(NEXT_REBUILD).toArray()[0];
	return next ? Math.max(now, next.retry ?? now) : null;
}

/**
 * Brings a few messages the first index holds into version 2, the newest first, and returns when to
 * go on, or null when none is left. One cut off goes on from where it was, as the rows say. `read`
 * must throw when it can't read a message's mail: its headers alone would lose the text the first
 * index still finds it by. Such a message steps behind the others, to be tried again in an hour and
 * then once a day. That isn't a failure to report, as search still finds it.
 */
export async function rebuildBatch(
	storage: MigratedStorage,
	read: (message: Waiting) => Promise<Searchable>,
	now = Date.now(),
): Promise<number | null> {
	const sql = storage.sql;
	type Rebuilt = Waiting & { retry: number | null };
	let batch = sql.exec<Rebuilt>(REBUILDING, INDEX_BATCH).toArray();
	if (batch.length === 0) batch = sql.exec<Rebuilt>(REBUILDING_AGAIN, now, INDEX_BATCH).toArray();
	let failures = 0;
	for (const message of batch) {
		try {
			rewrite(storage, message.id, await read(message));
		} catch (error) {
			failures++;
			console.error("mailbox: bringing a message into the new search index failed", {
				name: error instanceof Error ? error.name : "unknown",
			});
			try {
				sql.exec(
					"UPDATE message SET search_v2_retry = ? WHERE id = ? AND search_v2 IS NULL",
					now + (message.retry === null ? REBUILD_SOON_MS : REBUILD_LATER_MS),
					message.id,
				);
			} catch {
				// The storage itself is failing, as when it is full: what is left waits with it.
				return now + REBUILD_PAUSE_MS;
			}
		}
	}
	const next = nextRebuild(storage, now);
	const stuck = failures > 0 && failures === batch.length;
	return next !== null && stuck ? Math.max(next, now + REBUILD_PAUSE_MS) : next;
}

/** Writes a message's search entry, unless it was deleted, or indexed, while its mail was read. */
function write(storage: MigratedStorage, id: string, entry: Searchable): void {
	const sql = storage.sql;
	storage.transactionSync(() => {
		const still = sql
			.exec("SELECT 1 FROM message WHERE id = ? AND state = 'stored' AND search_id IS NULL", id)
			.toArray();
		if (still.length === 0) return;
		const searchId = sql
			.exec<{ next: number }>("SELECT coalesce(max(search_id), 0) + 1 AS next FROM message")
			.one().next;
		sql.exec(
			`INSERT INTO message_search (rowid, subject, sender, attachments, body)
			VALUES (?, ?, ?, ?, ?)`,
			searchId,
			entry.subject,
			entry.sender,
			entry.attachments,
			entry.body,
		);
		insertV2(storage, searchId, entry);
		sql.exec("UPDATE message SET search_id = ?, search_v2 = 1 WHERE id = ?", searchId, id);
	});
}

/** Writes an entry of version 2 for a message the first index already holds, unless it went. */
function rewrite(storage: MigratedStorage, id: string, entry: Searchable): void {
	const sql = storage.sql;
	storage.transactionSync(() => {
		const still = sql
			.exec<{ searchId: number }>(
				`SELECT search_id AS searchId FROM message
				WHERE id = ? AND state = 'stored' AND search_id IS NOT NULL AND search_v2 IS NULL`,
				id,
			)
			.toArray();
		const searchId = still[0]?.searchId;
		if (searchId === undefined) return;
		insertV2(storage, searchId, entry);
		sql.exec("UPDATE message SET search_v2 = 1 WHERE id = ?", id);
	});
}

function insertV2(storage: MigratedStorage, searchId: number, entry: Searchable): void {
	storage.sql.exec(
		`INSERT INTO message_search_v2 (rowid, subject, sender, attachments, body)
		VALUES (?, ?, ?, ?, ?)`,
		searchId,
		folded(entry.subject),
		folded(entry.sender),
		folded(entry.attachments),
		folded(entry.body),
	);
}
