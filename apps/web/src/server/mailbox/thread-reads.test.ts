import { describe, expect, it } from "vitest";
import { migrate } from "./schema";
import { nodeStorage } from "./testing";
import { mergeReads } from "./thread-reads";

/** Two threads, a and b, a message in each, and a reader who first looked at time 0. */
function twoThreads() {
	const { db, storage } = nodeStorage();
	migrate(storage);
	db.exec("INSERT INTO reader (member, since) VALUES ('ada', 0)");
	for (const [thread, at] of [
		["a", 10],
		["b", 20],
	] as const) {
		db.prepare("INSERT INTO thread (id, first_at, latest_at, count) VALUES (?, ?, ?, 1)").run(
			thread,
			at,
			at,
		);
		db.prepare(
			`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from,
				envelope_to, subject, thread_id)
			VALUES (?, 'stored', ?, ?, 10, ?, 'a@x', 'b@y', 'Plan', ?)`,
		).run(`m-${thread}`, `key-${thread}`, `w/m/${thread}.eml`, at, thread);
	}
	const read = (thread: string, upto: number) =>
		db
			.prepare("INSERT INTO thread_read (member, thread_id, read_upto) VALUES ('ada', ?, ?)")
			.run(thread, upto);
	const merge = (arriving: number | null = null) =>
		storage.transactionSync(() => {
			mergeReads(storage.sql, "a", ["b"], arriving);
			db.exec("UPDATE message SET thread_id = 'a' WHERE thread_id = 'b'");
			db.exec("DELETE FROM thread WHERE id = 'b'");
		});
	const rows = () =>
		db.prepare("SELECT thread_id AS thread, read_upto AS upto FROM thread_read").all();
	return { read, merge, rows };
}

describe("threads that become one", () => {
	it("stay read when both parts were read, and keep no row for the part that went", () => {
		const { read, merge, rows } = twoThreads();
		read("a", 10);
		read("b", 20);
		merge();
		expect(rows()).toEqual([{ thread: "a", upto: 20 }]);
	});

	it("stay unread when one part was not read, even where the other was read further", () => {
		const { read, merge, rows } = twoThreads();
		read("b", 20);
		merge();
		// a's message at 10 is still new to ada.
		expect(rows()).toEqual([{ thread: "a", upto: 9 }]);
	});

	it("leave the message that joins them unread, even when it waited while later mail was read", () => {
		const { read, merge, rows } = twoThreads();
		read("a", 10);
		read("b", 20);
		merge(15);
		expect(rows()).toEqual([{ thread: "a", upto: 14 }]);
	});
});
