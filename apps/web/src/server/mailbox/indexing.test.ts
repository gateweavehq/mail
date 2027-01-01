import { afterEach, describe, expect, it, vi } from "vitest";
import {
	INDEX_BATCH,
	indexBatch,
	MATCHING_THREADS,
	NEXT_REBUILD,
	nextRebuild,
	REBUILD_LATER_MS,
	REBUILD_PAUSE_MS,
	REBUILD_SOON_MS,
	REBUILDING,
	REBUILDING_AGAIN,
	rebuildBatch,
	WAITING,
	type Waiting,
} from "./indexing";
import { migrate } from "./schema";
import { ftsQuery, type Searchable } from "./search";
import { nodeStorage } from "./testing";

/** A migrated mailbox with `count` stored messages, m0 the oldest, none indexed yet. */
function mailbox(count: number) {
	const { db, storage } = nodeStorage();
	migrate(storage);
	const insert = db.prepare(
		`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from,
			envelope_to, subject)
		VALUES (?, 'stored', ?, ?, 10, ?, 'a@x', 'b@y', ?)`,
	);
	for (let n = 0; n < count; n++)
		insert.run(`m${n}`, `key${n}`, `w/m/m${n}.eml`, n, `Message ${n}`);
	const indexed = () =>
		(
			db
				.prepare("SELECT id FROM message WHERE search_id IS NOT NULL ORDER BY arrived_at")
				.all() as { id: string }[]
		).map((row) => row.id);
	const found = (word: string) =>
		(
			db
				.prepare(
					`SELECT message.id FROM message_search
					JOIN message ON message.search_id = message_search.rowid
					WHERE message_search MATCH ? ORDER BY message.arrived_at`,
				)
				.all(word) as { id: string }[]
		).map((row) => row.id);
	return { db, storage, indexed, found };
}

const ids = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, n) => `m${from + n}`);

/** What reading a message's mail gives, without R2. */
const read = async (message: Waiting): Promise<Searchable> => ({
	subject: message.subject ?? "",
	sender: "",
	attachments: "",
	body: `text of ${message.id}`,
});

const unreadable = new TypeError("R2 is down");

describe("indexBatch", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("indexes the newest messages first, a batch at a time", async () => {
		const box = mailbox(INDEX_BATCH + 5);
		expect(await indexBatch(box.storage, read)).toBe("more");
		expect(box.indexed()).toEqual(ids(5, INDEX_BATCH + 4));
		expect(await indexBatch(box.storage, read)).toBe("done");
		expect(box.indexed()).toEqual(ids(0, INDEX_BATCH + 4));
		expect(box.found("m3")).toEqual(["m3"]);
		expect(await indexBatch(box.storage, read)).toBe("done");
	});

	it("leaves a message it can't read for a later run, and indexes the rest", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const box = mailbox(3);
		const failing = async (message: Waiting) => {
			if (message.id === "m1") throw unreadable;
			return read(message);
		};
		expect(await indexBatch(box.storage, failing)).toBe("failed");
		expect(box.indexed()).toEqual(["m0", "m2"]);
		// Its name only: what it says of the mail stays out of the logs.
		expect(logged).toHaveBeenCalledWith(expect.stringMatching(/tried again/), {
			name: "TypeError",
		});

		expect(await indexBatch(box.storage, read)).toBe("done");
		expect(box.indexed()).toEqual(["m0", "m1", "m2"]);
	});

	it("goes on at once past a message it can't read while more wait", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = mailbox(INDEX_BATCH + 5);
		const newest = `m${INDEX_BATCH + 4}`;
		const failing = async (message: Waiting) => {
			if (message.id === newest) throw unreadable;
			return read(message);
		};
		expect(await indexBatch(box.storage, failing)).toBe("more");
		expect(box.indexed()).toEqual(ids(5, INDEX_BATCH + 3));
		expect(await indexBatch(box.storage, failing)).toBe("failed");
		expect(box.indexed()).toEqual(ids(0, INDEX_BATCH + 3));
	});

	it("waits when it could read none of a batch, as running again at once won't help", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = mailbox(INDEX_BATCH + 5);
		expect(
			await indexBatch(box.storage, async () => {
				throw unreadable;
			}),
		).toBe("failed");
		expect(box.indexed()).toEqual([]);
	});

	it("leaves out a message deleted while its mail was read", async () => {
		const box = mailbox(2);
		const deleting = async (message: Waiting) => {
			if (message.id === "m1") box.db.prepare("DELETE FROM message WHERE id = 'm1'").run();
			return read(message);
		};
		expect(await indexBatch(box.storage, deleting)).toBe("done");
		expect(box.indexed()).toEqual(["m0"]);
		expect(box.db.prepare("SELECT count(*) AS count FROM message_search").get()).toEqual({
			count: 1,
		});
	});

	it("indexes a message whose entry can't be written by its headers, or by nothing", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const box = mailbox(2);
		// Node's SQLite can't bind an object, as the object's can't take a value over 2 MB.
		const unwritable = {} as unknown as string;
		const holding = async (message: Waiting): Promise<Searchable> => ({
			subject: message.id === "m0" ? unwritable : (message.subject ?? ""),
			sender: "",
			attachments: "",
			body: unwritable,
		});
		expect(await indexBatch(box.storage, holding)).toBe("done");
		expect(box.indexed()).toEqual(["m0", "m1"]);
		// m1 by its subject, m0, whose subject couldn't be written either, by nothing.
		expect(box.found("message")).toEqual(["m1"]);
		expect(logged).toHaveBeenCalledTimes(3);
		expect(box.db.prepare("SELECT count(*) AS count FROM message_search").get()).toEqual({
			count: 2,
		});
	});

	it("waits when the storage takes no entry at all, rather than run again at once", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = mailbox(INDEX_BATCH + 5);
		// As a full database would.
		const full = {
			...box.storage,
			sql: {
				exec: (query: string, ...bindings: unknown[]) => {
					if (query.includes("INSERT INTO message_search")) throw new Error("database is full");
					return (box.storage.sql.exec as (q: string, ...b: unknown[]) => unknown)(
						query,
						...bindings,
					);
				},
			},
		} as unknown as typeof box.storage;
		expect(await indexBatch(full, read)).toBe("failed");
		expect(box.indexed()).toEqual([]);
	});

	it("finds what waits through the index that holds only them, without sorting", () => {
		const box = mailbox(0);
		const plan = (
			box.db.prepare(`EXPLAIN QUERY PLAN ${WAITING}`).all(INDEX_BATCH + 1) as {
				detail: string;
			}[]
		)
			.map((row) => row.detail)
			.join("\n");
		expect(plan).toMatch(/message_unsearched/);
		expect(plan).not.toMatch(/TEMP B-TREE/);
	});
});

describe("search version 2", () => {
	/** A mailbox whose messages hold `bodies`, m0 the oldest. */
	function holding(bodies: string[]) {
		const { db, storage } = nodeStorage();
		migrate(storage);
		const insert = db.prepare(
			`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from,
				envelope_to, subject)
			VALUES (?, 'stored', ?, ?, 10, ?, 'a@x', 'b@y', ?)`,
		);
		for (let n = 0; n < bodies.length; n++)
			insert.run(`m${n}`, `key${n}`, `w/m/m${n}.eml`, n, `Message ${n}`);
		const text = async (message: Waiting): Promise<Searchable> => ({
			subject: message.subject ?? "",
			sender: "",
			attachments: "",
			body: bodies[Number(message.id.slice(1))] ?? "",
		});
		const found = (table: string, typed: string) => {
			const query = ftsQuery(typed, table === "message_search_v2");
			return (
				db
					.prepare(
						`SELECT message.id FROM ${table} JOIN message ON message.search_id = ${table}.rowid
						WHERE ${table} MATCH ? ORDER BY message.arrived_at`,
					)
					.all(query) as { id: string }[]
			).map((row) => row.id);
		};
		/** What the mailbox's search finds, each message as often as it is found. */
		const searched = (typed: string) =>
			(
				db.prepare(MATCHING_THREADS).all(ftsQuery(typed, true), ftsQuery(typed)) as {
					thread_id: string;
				}[]
			)
				.map((row) => row.thread_id)
				.sort();
		/** Every message as the version before left it: in the first index only. */
		const asBefore = async () => {
			db.exec("UPDATE message SET thread_id = id");
			while ((await indexBatch(storage, text)) === "more");
			db.exec("DELETE FROM message_search_v2; UPDATE message SET search_v2 = NULL");
		};
		/** Reads all but `ids`, as when R2 has lost their mail. */
		const without = (ids: string[]) => async (message: Waiting) => {
			if (ids.includes(message.id)) throw unreadable;
			return text(message);
		};
		return { db, storage, text, found, searched, asBefore, without };
	}

	it("finds Işık, Straße, Łódź and Chinese and Thai words inside running text", async () => {
		const box = holding([
			"Merhaba, Işık Hanım geliyor.",
			"Bitte an die Hauptstraße 5 liefern.",
			"Spotkanie w Łodzi, Đà Nẵng i Ørsted.",
			"我们已经收到您的邮件地址了",
			"ขอบคุณสำหรับการสั่งซื้อของคุณ",
			"账户在中国人民银行abc",
		]);
		await indexBatch(box.storage, box.text);
		expect(box.found("message_search_v2", "isik")).toEqual(["m0"]);
		expect(box.found("message_search_v2", "hauptstrasse")).toEqual(["m1"]);
		expect(box.found("message_search_v2", "lodzi")).toEqual(["m2"]);
		expect(box.found("message_search_v2", "da nang orsted")).toEqual(["m2"]);
		expect(box.found("message_search_v2", "邮件")).toEqual(["m3"]);
		expect(box.found("message_search_v2", "การสั่งซื้อ")).toEqual(["m4"]);
		// Half typed, where the words of the whole text part elsewhere.
		expect(box.found("message_search_v2", "中国人")).toEqual(["m5"]);
		expect(box.found("message_search_v2", "银行abc 账户")).toEqual(["m5"]);
		expect(box.found("message_search_v2", "人中")).toEqual([]);
		// The first index, as before, finds none of these.
		expect(box.found("message_search", "isik")).toEqual([]);
		expect(box.found("message_search", "邮件")).toEqual([]);
	});

	it("rebuilds what the first index holds a batch at a time, newest first, and goes on after a stop", async () => {
		const box = holding(Array.from({ length: INDEX_BATCH * 2 + 5 }, (_, n) => `Işık ${n}`));
		// As before the upgrade: in the first index only.
		await box.asBefore();
		const all = INDEX_BATCH * 2 + 5;
		expect(nextRebuild(box.storage, 7)).toBe(7);
		expect(box.searched("Işık")).toHaveLength(all);

		expect(await rebuildBatch(box.storage, box.text, 7)).toBe(7);
		expect(box.found("message_search_v2", "isik")).toEqual(ids(INDEX_BATCH + 5, all - 1));
		// Between two runs search finds every message once, by whichever index holds it.
		expect(box.searched("Işık")).toEqual(ids(0, all - 1).sort());
		// A stop here: the next run goes on from the rows, the newest already done.
		expect(await rebuildBatch(box.storage, box.text, 8)).toBe(8);
		expect(await rebuildBatch(box.storage, box.text, 9)).toBeNull();
		expect(box.searched("isik")).toHaveLength(all);
		// Another alarm finds nothing to do.
		expect(await rebuildBatch(box.storage, box.text, 10)).toBeNull();
		expect(box.searched("isik")).toHaveLength(all);
	});

	it("brings in all but a message it can't read, which is found as before and tried again rarely", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = holding(["Işık eins", "Işık zwei", "Işık drei"]);
		await box.asBefore();
		expect(await rebuildBatch(box.storage, box.without(["m1"]), 0)).toBe(REBUILD_SOON_MS);
		expect(box.searched("isik")).toEqual(["m0", "m2"]);
		// By its text, not only its headers, and once.
		expect(box.searched("zwei")).toEqual(["m1"]);
		expect(box.searched("Işık")).toEqual(["m0", "m1", "m2"]);
		// Nothing for an alarm to do until then, nor anything new to index.
		const reading = vi.fn(box.without(["m1"]));
		expect(await rebuildBatch(box.storage, reading, REBUILD_SOON_MS - 1)).toBe(REBUILD_SOON_MS);
		expect(reading).not.toHaveBeenCalled();
		expect(await indexBatch(box.storage, reading)).toBe("done");

		const later = REBUILD_SOON_MS + REBUILD_LATER_MS;
		expect(await rebuildBatch(box.storage, reading, REBUILD_SOON_MS)).toBe(later);
		expect(await rebuildBatch(box.storage, reading, later)).toBe(later + REBUILD_LATER_MS);
		expect(reading).toHaveBeenCalledTimes(2);
		// R2 gives it again.
		expect(await rebuildBatch(box.storage, box.text, later + REBUILD_LATER_MS)).toBeNull();
		expect(box.searched("isik")).toEqual(["m0", "m1", "m2"]);
	});

	it("goes on with older messages after a whole batch it can't read", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = holding(Array.from({ length: INDEX_BATCH + 5 }, (_, n) => `Işık ${n}`));
		await box.asBefore();
		const failing = box.without(ids(5, INDEX_BATCH + 4));
		// None could be read, as in an outage: it waits first.
		expect(await rebuildBatch(box.storage, failing, 0)).toBe(REBUILD_PAUSE_MS);
		expect(await rebuildBatch(box.storage, failing, REBUILD_PAUSE_MS)).toBe(REBUILD_SOON_MS);
		expect(box.found("message_search_v2", "isik")).toEqual(ids(0, 4));
		// It was an outage: an hour later all are in.
		expect(await rebuildBatch(box.storage, box.text, REBUILD_SOON_MS)).toBeNull();
		expect(box.searched("isik")).toHaveLength(INDEX_BATCH + 5);
	});

	it("rebuilds while new mail fails to be read, which is still told as failed", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = holding(["Işık", "Işık"]);
		await box.asBefore();
		box.db.exec(
			`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from, envelope_to)
			VALUES ('new', 'stored', 'k', 'w/m/new.eml', 10, 99, 'a@x', 'b@y')`,
		);
		expect(await indexBatch(box.storage, box.without(["new"]))).toBe("failed");
		expect(await rebuildBatch(box.storage, box.without(["new"]), 0)).toBeNull();
		expect(box.searched("isik")).toEqual(["m0", "m1"]);
	});

	it("keeps the first index's entry when the new one can't be written", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = holding(["Işık eins"]);
		await box.asBefore();
		const unwritable = async (message: Waiting) => ({
			...(await box.text(message)),
			sender: {
				replace: () => {
					throw new Error("too big");
				},
			} as unknown as string,
		});
		expect(await rebuildBatch(box.storage, unwritable, 0)).toBe(REBUILD_SOON_MS);
		expect(box.searched("eins")).toEqual(["m0"]);
	});

	it("leaves out a message deleted, and keeps one trashed unfound, while their mail was read", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const box = holding(["Işık", "Işık", "Işık", "Işık"]);
		await box.asBefore();
		const changing = async (message: Waiting) => {
			if (message.id === "m3") box.db.exec("DELETE FROM message WHERE id = 'm3'");
			if (message.id === "m2") box.db.exec("UPDATE message SET trashed_at = 1 WHERE id = 'm2'");
			if (message.id === "m1") box.db.exec("UPDATE message SET state = 'expired' WHERE id = 'm1'");
			// Deleted or not stored any more, its mail is gone too.
			if (message.id === "m3") throw unreadable;
			return box.text(message);
		};
		expect(await rebuildBatch(box.storage, changing, 0)).toBeNull();
		expect(box.searched("isik")).toEqual(["m0"]);
		expect(box.searched("Işık")).toEqual(["m0"]);
		box.db.exec("UPDATE message SET trashed_at = NULL");
		expect(box.searched("isik")).toEqual(["m0", "m2"]);
		// A deleted message's entry goes from both indexes.
		box.db.exec("DELETE FROM message WHERE id = 'm2'");
		expect(box.found("message_search_v2", "isik")).toEqual(["m0"]);
		expect(box.db.prepare("SELECT count(*) AS n FROM message_search_v2").get()).toEqual({ n: 1 });
	});

	it("takes in what the version before stored, after going back to it and forward again", async () => {
		const box = holding(["Işık eins", "Işık zwei"]);
		await box.asBefore();
		await rebuildBatch(box.storage, box.text, 0);
		// The version before deletes the newest message and gives its search id to the next one,
		// which it writes to the first index only.
		box.db.exec(`DELETE FROM message WHERE id = 'm1';
			INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from, envelope_to, thread_id)
			VALUES ('m9', 'stored', 'k', 'w/m/m9.eml', 10, 99, 'a@x', 'b@y', 'm9');
			INSERT INTO message_search (rowid, body)
			SELECT max(search_id) + 1, 'Işık neun' FROM message;
			UPDATE message SET search_id = (SELECT max(search_id) + 1 FROM message) WHERE id = 'm9'`);
		migrate(box.storage);
		expect(box.searched("zwei")).toEqual([]);
		// The rest is still searched by version 2, and it is found as that version found it.
		expect(box.searched("isik")).toEqual(["m0"]);
		expect(box.searched("neun")).toEqual(["m9"]);
		const neun = async () => ({ subject: "", sender: "", attachments: "", body: "Işık neun" });
		expect(await rebuildBatch(box.storage, neun, 0)).toBeNull();
		expect(box.searched("isik")).toEqual(["m0", "m9"]);
	});

	it("finds what it rebuilds without sorting, and runs each query once", () => {
		const box = holding([]);
		const plan = (query: string, ...values: (string | number)[]) =>
			(box.db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...values) as { detail: string }[])
				.map((row) => row.detail)
				.join("\n");
		for (const [query, values] of [
			[REBUILDING, [1]],
			[REBUILDING_AGAIN, [1, 1]],
			[NEXT_REBUILD, []],
		] as const) {
			expect(plan(query, ...values)).toMatch(/message_unsearched_v2/);
			expect(plan(query, ...values)).not.toMatch(/TEMP B-TREE/);
		}
		// Each index first, then the messages its entries belong to.
		expect(plan(MATCHING_THREADS, '"a"', '"a"')).toMatch(
			/SCAN message_search_v2[\s\S]*SEARCH message [\s\S]*SCAN message_search [\s\S]*SEARCH message /,
		);
	});
});
