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

type Row = HistoryRef & {
	[key: string]: string | number | null;
	state: "pending" | "active" | "retired";
	expiresAt: number | null;
};
const columns = "object, size, seal, sha256, state, expires_at AS expiresAt";
const GRACE_MS = 15 * 60 * 1000;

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

function reserve(storage: MigratedStorage, ref: HistoryRef): void {
	storage.sql.exec(
		"INSERT INTO history_pointer (object, size, seal, sha256, state, expires_at) VALUES (?, ?, ?, ?, 'pending', ?)",
		ref.object,
		ref.size,
		ref.seal,
		ref.sha256,
		Date.now() + GRACE_MS,
	);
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
): Promise<PublishResult> {
	await ensurePresent();
	const before = activeHistory(storage);
	if (before && !(await readHistory(raw, place, before)))
		throw new Error("Stored history is unavailable");
	const ref = await writeHistory(raw, place, input, (candidate) => reserve(storage, candidate));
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

export function historyDue(storage: MigratedStorage): number | null {
	return storage.sql
		.exec<{ at: number | null }>(
			"SELECT min(expires_at) AS at FROM history_pointer WHERE state != 'active'",
		)
		.one().at;
}

/** Retired and abandoned candidates stay named in SQL until their R2 deletion succeeds. */
export async function cleanHistory(
	storage: MigratedStorage,
	remove: (objects: string[]) => Promise<void>,
): Promise<void> {
	const rows = storage.transactionSync(() => {
		const expired = storage.sql
			.exec<{ object: string }>(
				"SELECT object FROM history_pointer WHERE state != 'active' AND expires_at <= ? ORDER BY expires_at LIMIT 100",
				Date.now(),
			)
			.toArray();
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
	if (!ref || ref.seal.startsWith(`v2.${current}.`)) return { left: 0, unopened: 0 };
	return ref.seal.startsWith(`v2.${previous}.`) || !ref.seal.startsWith("v2.")
		? { left: 1, unopened: 0 }
		: { left: 0, unopened: 1 };
}

/** A same-content copy may switch seals, unlike a caller's idempotent publication. */
export async function rekeyHistory(
	storage: MigratedStorage,
	raw: RawMail,
	place: HistoryPlace,
	currentKey: string,
): Promise<"done" | "failed"> {
	const old = activeHistory(storage);
	if (!old || old.seal.startsWith(`v2.${currentKey}.`)) return "done";
	try {
		const bundle = await readHistory(raw, place, old);
		if (!bundle) return "failed";
		const bytes = new TextEncoder().encode(JSON.stringify(bundle));
		const copy = await writeHistory(raw, place, bytes, (ref) => reserve(storage, ref));
		return storage.transactionSync(() => {
			if (activeHistory(storage)?.object !== old.object) return "done";
			return activate(storage, old, copy) ? "done" : "failed";
		});
	} catch {
		console.error("mailbox: archived mail could not be resealed");
		return "failed";
	}
}
