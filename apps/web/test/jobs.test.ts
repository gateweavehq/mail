import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMail } from "./mail-worker";
import { sendingEvent as event } from "./sending-events";

// AGT-420: what runs on its own. One failing step of the daily job stops none after it and the run
// ends as failed, with a record GET /health/jobs shows; delivery events the queue would drop are
// kept and run again.

const origin = "https://mail.test";
const QUEUE = "gateweave-mail-events";

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	mail = await startMail(origin);
});

afterAll(async () => {
	await mail?.dispose();
});

const health = async () => {
	const response = await mail.fetch(`${origin}/health/jobs`);
	return { status: response.status, body: await response.json(), headers: response.headers };
};
const run = (sql: string) => mail.db.prepare(sql).run();
const bounce = () =>
	event("bounced", {
		messageId: "<gone@example.com>",
		sender: "help@example.com",
		recipient: "ada@example.org",
	});

describe("the daily job", () => {
	it("runs every step though two fail, records which, and ends as failed; /health/jobs says so", async () => {
		// Nothing has run yet: nothing to judge, and nothing is wrong.
		expect(await health()).toMatchObject({ status: 200, body: { ok: true, jobs: [] } });

		const expired = Date.now() - 60_000;
		await run("ALTER TABLE agent_log RENAME TO agent_log_away");
		await run("ALTER TABLE mailbox_removal RENAME TO mailbox_removal_away");
		await mail.db
			.prepare(
				"INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES ('old', 'x', 'y', ?, ?, ?)",
			)
			.bind(expired, expired, expired)
			.run();
		// The handler throws at its end; Miniflare's scheduled() reports that as an outcome, not a throw.
		await mail.runScheduled();
		// The prune's later table and the step after the prune both ran.
		expect(
			await mail.db.prepare("SELECT count(*) AS n FROM verification WHERE id = 'old'").first("n"),
		).toBe(0);
		const row = await mail.db
			.prepare("SELECT ok, failed_steps FROM job_run WHERE name = 'daily'")
			.first<{ ok: number; failed_steps: string }>();
		expect(row?.ok).toBe(0);
		expect(JSON.parse(row?.failed_steps ?? "[]")).toEqual(["prune", "mailbox-removals"]);

		const failed = await health();
		expect(failed.status).toBe(503);
		expect(failed.body).toEqual({
			ok: false,
			jobs: [{ name: "daily", ageMinutes: 0, state: "failed" }],
		});
		expect(failed.headers.get("cache-control")).toBe("public, max-age=60");
		expect(failed.headers.get("set-cookie")).toBeNull();

		await run("ALTER TABLE agent_log_away RENAME TO agent_log");
		await run("ALTER TABLE mailbox_removal_away RENAME TO mailbox_removal");
		await mail.runScheduled();
		expect(await health()).toMatchObject({
			status: 200,
			body: { ok: true, jobs: [{ name: "daily", state: "ok" }] },
		});
	});

	it("answers 503 with no jobs when the database cannot be read", async () => {
		await run("ALTER TABLE job_run RENAME TO job_run_away");
		try {
			expect(await health()).toMatchObject({ status: 503, body: { ok: false, jobs: [] } });
		} finally {
			await run("ALTER TABLE job_run_away RENAME TO job_run");
		}
	});
});

describe("delivery events the queue would drop", () => {
	it("keeps an unreadable one and one at its last try, acks them, and runs them again at night", async () => {
		await run("ALTER TABLE mail_domain RENAME TO mail_domain_away");
		const outcome = await mail.runQueue(QUEUE, [
			{
				id: "unreadable-1",
				timestamp: new Date(),
				body: { type: "nope", subject: "Private words" },
				attempts: 1,
			},
			{ ...bounce(), id: "last-try-1", attempts: 16 },
			{ ...bounce(), id: "early-try-1", attempts: 2 },
		]);
		await run("ALTER TABLE mail_domain_away RENAME TO mail_domain");
		expect(outcome.explicitAcks.sort()).toEqual(["last-try-1", "unreadable-1"]);
		expect(outcome.retryMessages.map((one) => one.msgId)).toEqual(["early-try-1"]);
		const kept = await mail.db
			.prepare("SELECT id, reason, body, replayed_at FROM kept_delivery_event ORDER BY id")
			.all<{ id: string; reason: string; body: string; replayed_at: number | null }>();
		expect(kept.results.map(({ id, reason }) => ({ id, reason }))).toEqual([
			{ id: "last-try-1", reason: "gave_up" },
			{ id: "unreadable-1", reason: "unreadable" },
		]);
		expect(kept.results.map((row) => row.body).join()).not.toContain("Private words");

		await mail.runScheduled();
		const after = await mail.db
			.prepare("SELECT id, replayed_at FROM kept_delivery_event ORDER BY id")
			.all<{ id: string; replayed_at: number | null }>();
		// The readable one ran again; the unreadable one waits, and a second night changes nothing twice.
		expect(after.results.map((row) => [row.id, row.replayed_at !== null])).toEqual([
			["last-try-1", true],
			["unreadable-1", false],
		]);
		const first = after.results[0]?.replayed_at;
		await mail.runScheduled();
		expect(
			await mail.db
				.prepare("SELECT replayed_at FROM kept_delivery_event WHERE id = 'last-try-1'")
				.first("replayed_at"),
		).toBe(first);
	});

	it("one broken row stops no other, and what is older than 30 days goes", async () => {
		await run("DELETE FROM kept_delivery_event");
		const now = Date.now();
		const add = (id: string, reason: string, body: string, at: number) =>
			mail.db
				.prepare("INSERT INTO kept_delivery_event (id, reason, body, kept_at) VALUES (?, ?, ?, ?)")
				.bind(id, reason, body, at)
				.run();
		await add("broken", "gave_up", '{"type":"cut of', now);
		await add("good", "gave_up", JSON.stringify(bounce().body), now - 1000);
		await add("old", "unreadable", "{}", now - 31 * 24 * 60 * 60 * 1000);
		await mail.db
			.prepare("INSERT INTO notice (key, at) VALUES ('old', ?)")
			.bind(now - 31 * 24 * 60 * 60 * 1000)
			.run();
		await mail.runScheduled();
		const rows = await mail.db
			.prepare("SELECT id, replayed_at FROM kept_delivery_event ORDER BY id")
			.all<{ id: string; replayed_at: number | null }>();
		expect(rows.results.map((row) => [row.id, row.replayed_at !== null])).toEqual([
			["broken", false],
			["good", true],
		]);
		expect(await mail.db.prepare("SELECT count(*) AS n FROM notice").first("n")).toBe(0);
	});

	it("keeps an event too long for its row as JSON that can be read again", async () => {
		await mail.runQueue(QUEUE, [
			{
				id: "long-1",
				timestamp: new Date(),
				body: { type: "nope", more: "x".repeat(20_000) },
				attempts: 1,
			},
		]);
		const body = await mail.db
			.prepare("SELECT body FROM kept_delivery_event WHERE id = 'long-1'")
			.first<string>("body");
		expect(JSON.parse(body ?? "")).toEqual({ type: "nope", tooLong: true });
	});
});
