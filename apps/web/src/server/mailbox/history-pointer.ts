import { type HistoryBundle, type HistoryRef, readHistory, writeHistory } from "./history";
import type { MigratedStorage } from "./schema";
import type { RawMail } from "./sealed";

export type HistoryPlace = { workspaceId: string; mailboxId: string };

/** Refuse a second workspace before binding a fresh or previously used object. */
export function assertHistoryPlace(
	storage: MigratedStorage,
	objectName: string | undefined,
	place: HistoryPlace,
): void {
	if (objectName !== place.mailboxId) throw new Error("Mailbox identity mismatch");
	const bound = storage.sql
		.exec<{ workspaceId: string; mailboxId: string }>(
			"SELECT workspace_id AS workspaceId, mailbox_id AS mailboxId FROM place",
		)
		.toArray()[0];
	if (bound && (bound.workspaceId !== place.workspaceId || bound.mailboxId !== place.mailboxId))
		throw new Error("Mailbox identity mismatch");
	if (!bound) {
		const sent = storage.sql
			.exec<{ workspaceId: string }>(
				"SELECT workspace_id AS workspaceId FROM outgoing WHERE workspace_id IS NOT NULL LIMIT 1",
			)
			.toArray()[0];
		if (sent && sent.workspaceId !== place.workspaceId)
			throw new Error("Mailbox identity mismatch");
	}
}
export type HistoryInfo = {
	sha256: string;
	messages: number;
	folders: number;
	attachments: number;
};
export type PublishResult =
	| { status: "published"; sha256: string }
	| { status: "unchanged"; sha256: string }
	| { status: "conflict"; sha256: string | null };
export interface HistoryWrites {
	inFlight: Set<string>;
	schedule(at: number): Promise<void>;
}

type Row = HistoryRef & {
	[key: string]: string | number | null;
	state: "pending" | "active" | "retired";
	expiresAt: number | null;
};
const columns = "object, size, seal, sha256, state, expires_at AS expiresAt";
const GRACE_MS = 15 * 60 * 1000;
const PINNED_RETRY_MS = 60_000;

export function activeHistory(storage: MigratedStorage): Row | null {
	return (
		storage.sql
			.exec<Row>(`SELECT ${columns} FROM history_pointer WHERE state = 'active'`)
			.toArray()[0] ?? null
	);
}

export async function historyBundle(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace,
): Promise<HistoryBundle | null> {
	const ref = activeHistory(storage);
	if (!ref) return null;
	const bundle = await readHistory(raw, place, ref);
	if (!bundle) throw new Error("Stored history is unavailable");
	return bundle;
}

export async function historyInfo(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace,
): Promise<HistoryInfo | null> {
	const ref = activeHistory(storage);
	if (!ref) return null;
	const bundle = await readHistory(raw, place, ref);
	if (!bundle) throw new Error("Stored history is unavailable");
	return {
		sha256: ref.sha256,
		messages: bundle.messages.length,
		folders: bundle.folders.length,
		attachments: bundle.messages.reduce((count, message) => count + message.attachments.length, 0),
	};
}

/** The alarm is armed before R2 starts. Live writes stay pinned until storage returns. */
async function writeCandidate(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace,
	input: Uint8Array<ArrayBuffer>,
	writes: HistoryWrites,
): Promise<HistoryRef> {
	let reserved: HistoryRef | undefined;
	try {
		return await writeHistory(raw, place, input, async (ref) => {
			const expiresAt = Date.now() + GRACE_MS;
			storage.sql.exec(
				"INSERT INTO history_pointer (object, size, seal, sha256, state, expires_at) VALUES (?, ?, ?, ?, 'pending', ?)",
				ref.object,
				ref.size,
				ref.seal,
				ref.sha256,
				expiresAt,
			);
			reserved = ref;
			writes.inFlight.add(ref.object);
			await writes.schedule(expiresAt);
		});
	} finally {
		if (reserved) {
			writes.inFlight.delete(reserved.object);
			// A late storage response can arrive after an older activation cleaned the candidate.
			storage.sql.exec(
				"INSERT OR IGNORE INTO history_pointer (object, size, seal, sha256, state, expires_at) VALUES (?, ?, ?, ?, 'retired', ?)",
				reserved.object,
				reserved.size,
				reserved.seal,
				reserved.sha256,
				Date.now() + GRACE_MS,
			);
			const next = historyDue(storage, writes.inFlight);
			if (next !== null) await writes.schedule(Math.max(Date.now(), next));
		}
	}
}

/** Runs inside the caller's transaction. Cleanup may claim only an expired pending ref. */
function activate(storage: MigratedStorage, live: Row | null, ref: HistoryRef): boolean {
	const now = Date.now();
	const pending = storage.sql
		.exec<{ object: string }>(
			"SELECT object FROM history_pointer WHERE object = ? AND state = 'pending' AND expires_at > ?",
			ref.object,
			now,
		)
		.toArray()[0];
	if (!pending) return false;
	if (live) {
		storage.sql.exec(
			"UPDATE history_pointer SET state = 'retired', expires_at = ? WHERE object = ? AND state = 'active'",
			now + GRACE_MS,
			live.object,
		);
	}
	storage.sql.exec(
		"UPDATE history_pointer SET state = 'active', expires_at = NULL WHERE object = ? AND state = 'pending'",
		ref.object,
	);
	return true;
}

/** The final D1 check runs after the R2 write and before the synchronous pointer switch. */
export async function publishHistory(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace,
	input: Uint8Array<ArrayBuffer>,
	expected: string | null,
	ensurePresent: () => Promise<void>,
	writes: HistoryWrites,
): Promise<PublishResult> {
	await ensurePresent();
	const before = activeHistory(storage);
	if (before && !(await readHistory(raw, place, before)))
		throw new Error("Stored history is unavailable");
	const ref = await writeCandidate(storage, raw, place, input, writes);
	await ensurePresent();
	const current = activeHistory(storage);
	if (current?.sha256 === ref.sha256) {
		const existing = await readHistory(raw, place, current);
		const candidate = await readHistory(raw, place, ref);
		if (existing && candidate && JSON.stringify(existing) === JSON.stringify(candidate))
			return { status: "unchanged", sha256: current.sha256 };
	}
	return storage.transactionSync(() => {
		const live = activeHistory(storage);
		if ((live?.sha256 ?? null) !== expected || !activate(storage, live, ref))
			return { status: "conflict", sha256: live?.sha256 ?? null };
		return { status: "published", sha256: ref.sha256 };
	});
}

export function historyDue(storage: MigratedStorage, inFlight: ReadonlySet<string>): number | null {
	const now = Date.now();
	// This includes the earliest unpinned deadline if there is one.
	const rows = storage.sql
		.exec<{ object: string; at: number }>(
			"SELECT object, expires_at AS at FROM history_pointer WHERE state != 'active' AND expires_at IS NOT NULL ORDER BY expires_at LIMIT ?",
			inFlight.size + 1,
		)
		.toArray();
	let next: number | null = null;
	for (const { object, at } of rows) {
		// Keep a wake scheduled in case an in-flight write's isolate exits before its finally block.
		const due = at <= now && inFlight.has(object) ? now + PINNED_RETRY_MS : at;
		next = next === null ? due : Math.min(next, due);
	}
	return next;
}

/** Retired and abandoned candidates stay named in SQL until their R2 deletion succeeds. */
export async function cleanHistory(
	storage: MigratedStorage,
	remove: (objects: string[]) => Promise<void>,
	inFlight: ReadonlySet<string>,
): Promise<void> {
	const rows = storage.transactionSync(() => {
		const expired = storage.sql
			.exec<{ object: string }>(
				"SELECT object FROM history_pointer WHERE state != 'active' AND expires_at <= ? ORDER BY expires_at LIMIT ?",
				Date.now(),
				100 + inFlight.size,
			)
			.toArray()
			.filter(({ object }) => !inFlight.has(object))
			.slice(0, 100);
		for (const { object } of expired)
			storage.sql.exec(
				"UPDATE history_pointer SET state = 'retired' WHERE object = ? AND state = 'pending'",
				object,
			);
		return expired;
	});
	if (!rows.length) return;
	await remove(rows.map((row) => row.object));
	for (const row of rows)
		storage.sql.exec(
			"DELETE FROM history_pointer WHERE object = ? AND state = 'retired'",
			row.object,
		);
}

/** Count old-key archives separately from native messages for the daily retirement gate. */
export function historyKeyStatus(
	storage: MigratedStorage,
	current: string,
	previous: string,
): { left: number; unopened: number } {
	const ref = activeHistory(storage);
	const olderCandidates = storage.sql
		.exec<{ n: number }>(
			"SELECT count(*) AS n FROM history_pointer WHERE state = 'pending' AND expires_at > ? AND substr(seal, 1, ?) != ?",
			Date.now(),
			current.length + 4,
			`v2.${current}.`,
		)
		.one().n;
	if (!ref || ref.seal.startsWith(`v2.${current}.`)) return { left: olderCandidates, unopened: 0 };
	return ref.seal.startsWith(`v2.${previous}.`) || !ref.seal.startsWith("v2.")
		? { left: olderCandidates + 1, unopened: 0 }
		: { left: olderCandidates + 1, unopened: 1 };
}

/** An unavailable active archive cannot certify that this mailbox is done with a key. */
export async function inspectHistoryKeys(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace | null,
	current: string,
	previous: string,
): Promise<{ left: number; unopened: number }> {
	const ref = activeHistory(storage);
	const status = historyKeyStatus(storage, current, previous);
	if (!ref) return status;
	try {
		if (
			place &&
			(await readHistory(raw, place, ref)) &&
			activeHistory(storage)?.object === ref.object
		)
			return historyKeyStatus(storage, current, previous);
	} catch {
		console.error("mailbox: archived mail could not be checked for key retirement");
	}
	return { left: Math.max(status.left, 1), unopened: Math.max(status.unopened, 1) };
}

/** A same-content copy may switch seals, unlike a caller's idempotent publication. */
export async function rekeyHistory(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace,
	currentKey: string,
	writes: HistoryWrites,
): Promise<"done" | "failed"> {
	const old = activeHistory(storage);
	if (!old || old.seal.startsWith(`v2.${currentKey}.`)) return "done";
	try {
		const bundle = await readHistory(raw, place, old);
		if (!bundle) return "failed";
		const bytes = new TextEncoder().encode(JSON.stringify(bundle));
		const copy = await writeCandidate(storage, raw, place, bytes, writes);
		return storage.transactionSync(() => {
			if (activeHistory(storage)?.object !== old.object) return "done";
			return activate(storage, old, copy) ? "done" : "failed";
		});
	} catch {
		console.error("mailbox: archived mail could not be resealed");
		return "failed";
	}
}
