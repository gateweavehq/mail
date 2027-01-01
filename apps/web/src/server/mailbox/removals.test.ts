import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { expect, it } from "vitest";
import { type Database, schema } from "../db";
import { removalsDue } from "./removals";

it("keeps a few places for removals that failed before, and all that new ones leave free", async () => {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(
		`CREATE TABLE mailbox_removal (mailbox_id text PRIMARY KEY, organization_id text NOT NULL,
			removed_at integer NOT NULL, attempts integer DEFAULT 0 NOT NULL)`,
	);
	// D1's driver and this one read the same way.
	const db = drizzle(
		async (query, params) => ({
			rows: sqlite
				.prepare(query)
				.all(...params)
				.map((row) => Object.values(row)),
		}),
		{ schema },
	) as unknown as Database;
	const now = 48 * 60 * 60_000;
	const add = (prefix: string, count: number, attempts: number) => {
		const insert = sqlite.prepare("INSERT INTO mailbox_removal VALUES (?, 'gone', ?, ?)");
		for (let n = 1; n <= count; n++) insert.run(`${prefix}-${n}`, n, attempts);
	};
	const due = async () => {
		const ids = (await removalsDue(db, now)).map((one) => one.mailboxId);
		const count = (prefix: string) => ids.filter((id) => id.startsWith(prefix)).length;
		return { new: count("new-"), failed: count("failed-"), stuck: count("stuck-") };
	};

	add("new", 600, 0);
	expect(await due()).toEqual({ new: 500, failed: 0, stuck: 0 });
	add("stuck", 100, 9);
	add("failed", 10, 1);
	expect(await due()).toEqual({ new: 450, failed: 10, stuck: 40 });
	sqlite.exec("DELETE FROM mailbox_removal WHERE attempts = 0 AND removed_at > 100");
	expect(await due()).toEqual({ new: 100, failed: 10, stuck: 100 });
});
