import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";

// What runs on its own keeps a record a person, or our own Status, can see (AGT-420).

/** How often each job runs, for "late": twice its own interval plus 15 minutes. */
const INTERVAL_MINUTES = { daily: 24 * 60 } as const;
export type JobName = keyof typeof INTERVAL_MINUTES;
/**
 * A kept event names a recipient, and a notice only says that a mail went out: both go after this.
 * A webhook's notice goes too, so its owners hear of it again should it still fail by then.
 */
export const KEPT_DAYS = 30;
/** Inbound mail that could not be stored shows as failed this long after it happened. */
const INBOUND_FAILURE_SHOWN_MS = 60 * 60 * 1000;

/**
 * Runs each step of a job on its own, so one that fails stops none after it, records the run
 * with the names of the steps that failed, and then throws when any did: the run still ends as
 * failed, as Workers Logs and the platform see it.
 */
export async function runSteps(
	db: Database,
	job: JobName,
	steps: [name: string, run: () => Promise<unknown>][],
	now: () => Date = () => new Date(),
): Promise<void> {
	const startedAt = now();
	const failed: string[] = [];
	for (const [name, run] of steps) {
		try {
			await run();
		} catch (error) {
			failed.push(name);
			// The step's name and the error's name; a query error quotes its values.
			console.error(`${job} job: ${name} failed`, {
				name: error instanceof Error ? error.name : "unknown",
			});
		}
	}
	await recordRun(db, job, { startedAt, finishedAt: now(), failedSteps: failed });
	if (failed.length > 0) throw new Error(`${job} job: ${failed.join(", ")} failed`);
}

async function recordRun(
	db: Database,
	name: string,
	run: { startedAt: Date; finishedAt: Date; failedSteps: string[] },
): Promise<void> {
	const values = {
		name,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt,
		ok: run.failedSteps.length === 0,
		failedSteps: JSON.stringify(run.failedSteps),
	};
	try {
		await db
			.insert(schema.jobRun)
			.values(values)
			.onConflictDoUpdate({ target: schema.jobRun.name, set: values });
	} catch (error) {
		// The database may be what failed; the run's own throw still says so.
		console.error("job run not recorded", {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** Notes that inbound mail could not be stored, for GET /health/jobs. Never throws. */
export async function recordInboundFailure(db: Database, at = new Date()): Promise<void> {
	await recordRun(db, "inbound", { startedAt: at, finishedAt: at, failedSteps: ["store"] });
}

export type JobState = "ok" | "late" | "failed";
export interface JobsHealth {
	ok: boolean;
	jobs: { name: string; ageMinutes: number; state: JobState }[];
}

type Row = typeof schema.jobRun.$inferSelect;

/** Names, ages and states only: no counts, no error text, no addresses. */
export function jobsHealth(rows: Row[], now: Date): JobsHealth {
	const jobs: JobsHealth["jobs"] = [];
	for (const name of Object.keys(INTERVAL_MINUTES) as JobName[]) {
		const row = rows.find((one) => one.name === name);
		// A job that never ran here (a new server) is not reported.
		if (!row) continue;
		const ageMinutes = Math.max(0, Math.floor((now.getTime() - row.finishedAt.getTime()) / 60_000));
		const late = ageMinutes > 2 * INTERVAL_MINUTES[name] + 15;
		jobs.push({ name, ageMinutes, state: late ? "late" : row.ok ? "ok" : "failed" });
	}
	const inbound = rows.find((one) => one.name === "inbound");
	if (inbound && now.getTime() - inbound.finishedAt.getTime() < INBOUND_FAILURE_SHOWN_MS) {
		const ageMinutes = Math.max(
			0,
			Math.floor((now.getTime() - inbound.finishedAt.getTime()) / 60_000),
		);
		jobs.push({ name: "inbound", ageMinutes, state: "failed" });
	}
	return { ok: jobs.every((job) => job.state === "ok"), jobs };
}

/** GET /health/jobs: public, read only, no cookie, cached 60 s; 503 with none when D1 is unreadable. */
export async function healthJobsResponse(db: Database | null, now = new Date()): Promise<Response> {
	let body: JobsHealth;
	try {
		if (!db) throw new Error("No database");
		body = jobsHealth(await db.select().from(schema.jobRun), now);
	} catch {
		body = { ok: false, jobs: [] };
	}
	return Response.json(body, {
		status: body.ok ? 200 : 503,
		headers: { "cache-control": "public, max-age=60", "x-robots-tag": "noindex" },
	});
}

/**
 * Claims a notice once by its key. True only for the one call that made the row: that one sends.
 * A send that then fails gives it back with `releaseNotice`.
 */
export async function claimNotice(db: Database, key: string, at = new Date()): Promise<boolean> {
	const made = await db
		.insert(schema.notice)
		.values({ key, at })
		.onConflictDoNothing()
		.returning({ key: schema.notice.key });
	return made.length > 0;
}

export async function releaseNotice(db: Database, key: string): Promise<void> {
	await db.delete(schema.notice).where(eq(schema.notice.key, key));
}

/** The keys of the mail's content in a delivery event, which a kept event leaves out. */
const CONTENT_KEYS = new Set([
	"subject",
	"text",
	"html",
	"body",
	"content",
	"headers",
	"raw",
	"attachments",
]);

function withoutContent(value: unknown, depth = 0): unknown {
	if (depth > 8 || value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map((item) => withoutContent(item, depth + 1));
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>)
			.filter(([key]) => !CONTENT_KEYS.has(key.toLowerCase()))
			.map(([key, item]) => [key, withoutContent(item, depth + 1)]),
	);
}

/** A kept event as JSON, always readable again: one too long for the row keeps only its type. */
function keptBody(body: unknown): string {
	const whole = JSON.stringify(withoutContent(body) ?? null);
	if (whole.length <= 16_000) return whole;
	const type = (body as { type?: unknown } | null)?.type;
	return JSON.stringify({
		type: typeof type === "string" ? type.slice(0, 200) : null,
		tooLong: true,
	});
}

/** Undefined for a row that is not JSON: it waits like an unreadable event, and stops no other. */
function parsed(body: string): unknown {
	try {
		return JSON.parse(body);
	} catch {
		return undefined;
	}
}

/** Keeps delivery events the queue gave up on, or could not read, by the queue message's id. */
export async function keepDeliveryEvents(
	db: Database,
	events: { id: string; body: unknown; reason: "gave_up" | "unreadable" }[],
	at = new Date(),
): Promise<void> {
	if (events.length === 0) return;
	await db
		.insert(schema.keptDeliveryEvent)
		.values(
			events.map(({ id, body, reason }) => ({
				id,
				reason,
				body: keptBody(body),
				keptAt: at,
			})),
		)
		.onConflictDoNothing();
}

/** How many kept events wait to be run again, for owners. */
export async function keptEventCount(db: Database): Promise<number> {
	const rows = await db
		.select({ id: schema.keptDeliveryEvent.id })
		.from(schema.keptDeliveryEvent)
		.where(isNull(schema.keptDeliveryEvent.replayedAt));
	return rows.length;
}

/**
 * Runs kept events again through `replay`, each once: an event is claimed by setting `replayed_at`
 * where it is still unset, so two presses at once replay it once. One that fails is given back.
 */
export async function replayKeptEvents(
	db: Database,
	replay: (
		events: { id: string; body: unknown }[],
	) => Promise<{ done: Set<string>; failed: number }>,
	at = new Date(),
): Promise<{ replayed: number; failed: number }> {
	const waiting = await db
		.select()
		.from(schema.keptDeliveryEvent)
		.where(isNull(schema.keptDeliveryEvent.replayedAt))
		// Readable ones first, newest first: those that may never go through hold none of them back.
		.orderBy(asc(schema.keptDeliveryEvent.reason), desc(schema.keptDeliveryEvent.keptAt))
		.limit(100);
	const claimed: typeof waiting = [];
	for (const row of waiting) {
		const taken = await db
			.update(schema.keptDeliveryEvent)
			.set({ replayedAt: at })
			.where(
				and(eq(schema.keptDeliveryEvent.id, row.id), isNull(schema.keptDeliveryEvent.replayedAt)),
			)
			.returning({ id: schema.keptDeliveryEvent.id });
		if (taken.length > 0) claimed.push(row);
	}
	let done = new Set<string>();
	let failed = 0;
	try {
		const result = await replay(claimed.map((row) => ({ id: row.id, body: parsed(row.body) })));
		done = result.done;
		failed = result.failed;
	} finally {
		// What did not go through this time waits for the next run, unclaimed.
		for (const row of claimed.filter((one) => !done.has(one.id))) {
			await db
				.update(schema.keptDeliveryEvent)
				.set({ replayedAt: null })
				.where(eq(schema.keptDeliveryEvent.id, row.id));
		}
	}
	return { replayed: done.size, failed };
}
