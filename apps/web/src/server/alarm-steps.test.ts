import { describe, expect, it } from "vitest";
import { ALARM_FAILURES_NOTED, countAlarmStep } from "./jobs";

// AGT-420: a Durable Object's alarm step that fails on our side three times in a row is noted in
// D1 until it works again; a run with nothing to do says nothing of it.

function storage() {
	const kept = new Map<string, unknown>();
	return {
		kept,
		async get<T>(key: string) {
			return kept.get(key) as T | undefined;
		},
		async put(key: string, value: unknown) {
			kept.set(key, value);
		},
		async delete(key: string) {
			return kept.delete(key);
		},
	} as unknown as DurableObjectStorage & { kept: Map<string, unknown> };
}

function d1() {
	const notes = new Map<string, number>();
	const db = {
		notes,
		prepare(sql: string) {
			return {
				bind(...values: unknown[]) {
					return {
						async run() {
							const [object, step, at] = values as [string, string, number];
							if (sql.startsWith("INSERT")) notes.set(`${object}/${step}`, at);
							else if (sql.startsWith("DELETE")) notes.delete(`${object}/${step}`);
							return { success: true };
						},
					};
				},
			};
		},
	};
	return db as unknown as D1Database & { notes: Map<string, number> };
}

describe("an alarm step's failures", () => {
	it("are noted after three in a row, kept through idle runs, and cleared once it works", async () => {
		const box = storage();
		const db = d1();
		const count = (outcome: "ok" | "idle" | "failed", now = 1000) =>
			countAlarmStep(box, db, "mailbox:box-1", "index", outcome, now);
		await count("failed");
		await count("failed");
		expect(db.notes.size).toBe(0);
		await count("failed", 3000);
		expect(ALARM_FAILURES_NOTED).toBe(3);
		expect(db.notes.get("mailbox:box-1/index")).toBe(3000);
		await count("idle");
		expect(db.notes.size).toBe(1);
		await count("failed", 4000);
		expect(db.notes.get("mailbox:box-1/index")).toBe(4000);
		await count("ok");
		expect(db.notes.size).toBe(0);
		expect(box.kept.size).toBe(0);
	});

	it("start again from none after a success", async () => {
		const box = storage();
		const db = d1();
		const count = (outcome: "ok" | "failed") =>
			countAlarmStep(box, db, "webhooks:ws-1", "deliveries", outcome);
		await count("failed");
		await count("failed");
		await count("ok");
		await count("failed");
		await count("failed");
		expect(db.notes.size).toBe(0);
	});

	it("are cleared by the next success when D1 could not take the note away", async () => {
		const box = storage();
		const db = d1();
		const away = {
			prepare() {
				throw new Error("D1 is down");
			},
		} as unknown as D1Database;
		for (let n = 0; n < ALARM_FAILURES_NOTED; n++) {
			await countAlarmStep(box, db, "mailbox:box-1", "index", "failed");
		}
		await countAlarmStep(box, away, "mailbox:box-1", "index", "ok");
		expect(db.notes.size).toBe(1);
		await countAlarmStep(box, db, "mailbox:box-1", "index", "ok");
		expect(db.notes.size).toBe(0);
		expect(box.kept.size).toBe(0);
	});

	it("never throw, even when D1 does", async () => {
		const broken = {
			prepare() {
				throw new Error("D1 is down");
			},
		} as unknown as D1Database;
		const box = storage();
		for (let n = 0; n < 4; n++) {
			await expect(countAlarmStep(box, broken, "mailbox:x", "alarm", "failed")).resolves.toBe(
				undefined,
			);
		}
	});
});
