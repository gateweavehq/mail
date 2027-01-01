import type { MigratedStorage } from "./schema";

/**
 * Carries what each person read of threads that become one onto the one they become, inside the
 * caller's transaction (WEB-363): read up to just before the first message still unread in any of
 * them, and no further than the furthest they read, so a thread read in both parts stays read and
 * one unread in either stays unread. The parts' own rows go.
 *
 * `arriving` is when the received message that joins them came, which is not in a thread yet: one
 * that waited while later mail was read has not been read either. A message in the Trash does not
 * hold the mark back: that would show mail as unread that was read, for one that may never return.
 */
export function mergeReads(
	sql: MigratedStorage["sql"],
	into: string,
	others: string[],
	arriving: number | null,
): void {
	const all = [into, ...others];
	const marks = `(${all.map(() => "?").join(", ")})`;
	const readers = sql
		.exec<{ member: string }>(
			`SELECT DISTINCT member FROM thread_read WHERE thread_id IN ${marks}`,
			...all,
		)
		.toArray();
	for (const { member } of readers) {
		const since =
			sql.exec<{ since: number }>("SELECT since FROM reader WHERE member = ?", member).toArray()[0]
				?.since ?? 0;
		// The same test as a listing's unread one, per part.
		const unread = sql
			.exec<{ at: number | null }>(
				`SELECT min(message.arrived_at) AS at FROM message
				WHERE message.thread_id IN ${marks} AND message.state = 'stored'
					AND message.trashed_at IS NULL AND message.sent_by IS NULL
					AND message.arrived_at >= ?
					AND message.arrived_at > coalesce((SELECT read_upto FROM thread_read
						WHERE member = ? AND thread_id = message.thread_id), -1)`,
				...all,
				since,
				member,
			)
			.one().at;
		const waits = arriving !== null && arriving >= since ? arriving : null;
		const firstUnread = unread === null ? waits : waits === null ? unread : Math.min(unread, waits);
		const furthest = sql
			.exec<{ at: number }>(
				`SELECT max(read_upto) AS at FROM thread_read WHERE member = ? AND thread_id IN ${marks}`,
				member,
				...all,
			)
			.one().at;
		const upto = firstUnread === null ? furthest : Math.min(furthest, firstUnread - 1);
		sql.exec(`DELETE FROM thread_read WHERE member = ? AND thread_id IN ${marks}`, member, ...all);
		sql.exec(
			"INSERT INTO thread_read (member, thread_id, read_upto) VALUES (?, ?, ?)",
			member,
			into,
			upto,
		);
	}
}
