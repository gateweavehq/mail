import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { describe, expect, it } from "vitest";
import type { Database } from "./db";
import * as schema from "./db/schema";
import { replayKeptEvents } from "./jobs";

/** A stand-in D1 on SQLite; `fail` throws for the statement it picks, once. */
function standIn(fail?: (sql: string, params: unknown[]) => boolean) {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`CREATE TABLE kept_delivery_event (
		id TEXT PRIMARY KEY, reason TEXT NOT NULL, body TEXT NOT NULL,
		kept_at INTEGER NOT NULL, replayed_at INTEGER)`);
	let failedOnce = false;
	const db = drizzle(
		async (sql, params, method) => {
			if (!failedOnce && fail?.(sql, params)) {
				failedOnce = true;
				throw new Error("D1 went away");
			}
			const statement = sqlite.prepare(sql);
			if (method === "run") {
				statement.run(...(params as never[]));
				return { rows: [] };
			}
			const rows = statement.all(...(params as never[])).map((row) => Object.values(row));
			return { rows: method === "get" ? (rows[0] ?? []) : rows };
		},
		{ schema },
	) as unknown as Database;
	const add = (id: string, at: number) =>
		sqlite
			.prepare(
				"INSERT INTO kept_delivery_event (id, reason, body, kept_at) VALUES (?, 'gave_up', '{}', ?)",
			)
			.run(id, at);
	const replayed = () =>
		sqlite
			.prepare("SELECT id FROM kept_delivery_event WHERE replayed_at IS NOT NULL ORDER BY id")
			.all()
			.map((row) => row.id);
	return { db, add, replayed };
}

const claim = (sql: string, params: unknown[]) =>
	sql.startsWith('update "kept_delivery_event" set "replayed_at" = ?') && params[0] !== null;
const handBack = (sql: string, params: unknown[]) =>
	sql.startsWith('update "kept_delivery_event" set "replayed_at" = ?') && params[0] === null;

describe("replaying kept delivery events", () => {
	it("hands back what it claimed when a later claim throws, so the next run takes them", async () => {
		const { db, add, replayed } = standIn(
			(sql, params) => claim(sql, params) && params.includes("b"),
		);
		add("a", 2);
		add("b", 1);
		await expect(
			replayKeptEvents(db, async () => ({ done: new Set(), failed: 0 })),
		).rejects.toThrow("Failed query");
		expect(replayed()).toEqual([]);
	});

	it("hands back every row it could not replay, though one hand-back fails", async () => {
		const { db, add, replayed } = standIn(handBack);
		add("a", 2);
		add("b", 1);
		add("c", 0);
		const outcome = await replayKeptEvents(db, async () => ({ done: new Set(["c"]), failed: 2 }));
		expect(outcome).toEqual({ replayed: 1, failed: 2 });
		// One hand-back failed and stays claimed; the other went back, and the replayed one stays.
		expect(replayed()).toHaveLength(2);
		expect(replayed()).toContain("c");
	});

	it("counts as failed when a row could not be handed back, though nothing else failed", async () => {
		const { db, add } = standIn(handBack);
		add("a", 1);
		const outcome = await replayKeptEvents(db, async () => ({ done: new Set(), failed: 0 }));
		expect(outcome).toEqual({ replayed: 0, failed: 1 });
	});
});
