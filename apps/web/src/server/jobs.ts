import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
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
 * Inbound is failed only when more than one message could not be stored in that hour: one
 * message that fails each time its sender tries again is that message's, not the server's.
 */
const INBOUND_MESSAGES_FAILED = 2;
/**
 * Delivery events: failed while at least this many events we could not read, or whose tries ran
 * out, were kept in the last day and the newest of them in the last hour. A new event format keeps
 * every event from being read, so it shows within the hour and stays while they keep coming; one
 * odd event among good ones never does, nor two in a day. Kept events stay for their 30 days and
 * are run again each night, so they are recorded once the reading is repaired.
 */
const KEPT_EVENTS_FAILED = 3;
const KEPT_EVENTS_WINDOW_MS = 24 * 60 * 60 * 1000;
const KEPT_EVENT_FRESH_MS = 60 * 60 * 1000;
/**
 * How long a note of a failing alarm step counts: a day and an hour. A step that still fails writes
 * it again at each try; one whose object no longer runs its alarm ages out.
 */
export const ALARM_NOTE_MS = 25 * 60 * 60 * 1000;
/** Failures in a row of an alarm step before it is noted. */
export const ALARM_FAILURES_NOTED = 3;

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

/** A key for one inbound message that names nothing of it: a hash of its id, or of `fallback`. */
export async function inboundKey(
	messageId: string | null | undefined,
	fallback: string,
): Promise<string> {
	const data = new TextEncoder().encode(messageId?.trim() || fallback);
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
	return Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The key of mail from Email Routing. One without an id goes by a few of its headers and its size,
 * which are the same each time its sender tries again.
 */
export function inboundMailKey(message: { headers: Headers; rawSize: number }): Promise<string> {
	const named = ["from", "to", "date", "subject"].map((name) => message.headers.get(name));
	return inboundKey(message.headers.get("message-id"), JSON.stringify([...named, message.rawSize]));
}

/**
 * Notes that an inbound message could not be stored, for GET /health/jobs, under `key` from
 * `inboundKey`: the same message failing again is the same row. Never throws.
 */
export async function recordInboundFailure(
	db: Database,
	key: string,
	at = new Date(),
): Promise<void> {
	try {
		await db
			.insert(schema.inboundFailure)
			.values({ key, at })
			.onConflictDoUpdate({ target: schema.inboundFailure.key, set: { at } });
	} catch (error) {
		console.error("inbound failure not recorded", {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/**
 * Counts an alarm step's outcome in the object's own storage, and notes it in D1 once it failed
 * ALARM_FAILURES_NOTED times in a row, until it works again. IDLE says nothing of whether it works.
 * Never throws: telling is never why an alarm fails.
 */
export async function countAlarmStep(
	storage: DurableObjectStorage,
	d1: D1Database | undefined,
	object: string,
	step: string,
	outcome: "ok" | "idle" | "failed",
	now = Date.now(),
): Promise<void> {
	try {
		const key = `alarm-step-failing:${step}`;
		const failures = (await storage.get<number>(key)) ?? 0;
		if (outcome === "failed") {
			await storage.put(key, failures + 1);
			if (failures + 1 >= ALARM_FAILURES_NOTED && d1) {
				await d1
					.prepare(
						`INSERT INTO alarm_failure (object, step, failed_at) VALUES (?1, ?2, ?3)
						ON CONFLICT (object, step) DO UPDATE SET failed_at = ?3`,
					)
					.bind(object, step, now)
					.run();
			}
		} else if (outcome === "ok" && failures > 0) {
			// The note first: when D1 cannot take it away, the count stays, and the next success tries again.
			if (failures >= ALARM_FAILURES_NOTED && d1) {
				await d1
					.prepare("DELETE FROM alarm_failure WHERE object = ?1 AND step = ?2")
					.bind(object, step)
					.run();
			}
			await storage.delete(key);
		}
	} catch (error) {
		console.error(`alarm: step ${step}'s state could not be noted`, {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/**
 * Troubles noted in the alarm notes' table under names of their own, which /health/jobs lists
 * apart from the alarms: account mail Email Service refused, and mail received through Resend that
 * Mail gave up on. Each counts as long as an alarm note does.
 */
export const MAIL_SEND = "mail-send";
export const GIVEN_UP = "resend-given-up";
/**
 * Account mail (a reset link, a sign-in code) that Email Service refused for its recipient, as for
 * an address on its suppression list: the person was told it was sent, and it never arrives. Noted
 * by name only, never the address, so whoever runs the server can look.
 */
export const ACCOUNT_MAIL_REFUSED = "account-mail-refused";
const NAMED_NOTES: string[] = [MAIL_SEND, GIVEN_UP, ACCOUNT_MAIL_REFUSED];

/** Notes a trouble under one of the names above. Never throws. */
export async function noteTrouble(
	db: Database,
	object: string,
	step: string,
	failedAt = new Date(),
): Promise<void> {
	const { alarmFailure } = schema;
	try {
		await db
			.insert(alarmFailure)
			.values({ object, step, failedAt })
			.onConflictDoUpdate({
				target: [alarmFailure.object, alarmFailure.step],
				set: { failedAt },
			});
	} catch (error) {
		console.error(`${object}: not noted`, {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** Takes a note away once the thing works again. Never throws. */
export async function clearTrouble(db: Database, object: string, step: string): Promise<void> {
	const { alarmFailure } = schema;
	try {
		await db
			.delete(alarmFailure)
			.where(and(eq(alarmFailure.object, object), eq(alarmFailure.step, step)));
	} catch (error) {
		console.error(`${object}: note not cleared`, {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

export type JobState = "ok" | "late" | "failed";
export interface JobsHealth {
	ok: boolean;
	jobs: { name: string; ageMinutes: number; state: JobState }[];
}

type Row = typeof schema.jobRun.$inferSelect;

/** What GET /health/jobs is worked out from, read in `healthJobsResponse`. */
export interface HealthInput {
	rows: Row[];
	/** When events we could not read, or whose tries ran out, were kept in the last day. */
	keptAt?: Date[];
	/** When each inbound message that could not be stored last failed, in the last hour. */
	inboundFailedAt?: Date[];
	/** When alarm steps noted as failing last failed. */
	alarmFailedAt?: Date[];
	/** The notes under a name of their own, from `noteTrouble`. */
	named?: { name: string; at: Date }[];
}

const minutesSince = (now: Date, at: Date) =>
	Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60_000));
const newest = (dates: Date[]) =>
	dates.reduce<Date | null>((last, at) => (last && last > at ? last : at), null);

/**
 * Names, ages and states only: no counts, no error text, no addresses. A job is late after its
 * interval and an hour; one with no row at all has never run here and is late too (migration 0040
 * dates the daily one as run when it was applied).
 */
export function jobsHealth(input: HealthInput | Row[], now: Date): JobsHealth {
	const {
		rows,
		keptAt = [],
		inboundFailedAt = [],
		alarmFailedAt = [],
		named = [],
	} = Array.isArray(input) ? { rows: input } : input;
	const jobs: JobsHealth["jobs"] = [];
	for (const name of Object.keys(INTERVAL_MINUTES) as JobName[]) {
		const row = rows.find((one) => one.name === name);
		if (!row) {
			jobs.push({ name, ageMinutes: 0, state: "late" });
			continue;
		}
		const ageMinutes = minutesSince(now, row.finishedAt);
		const late = ageMinutes > INTERVAL_MINUTES[name] + 60;
		jobs.push({ name, ageMinutes, state: late ? "late" : row.ok ? "ok" : "failed" });
	}
	const recentInbound = inboundFailedAt.filter(
		(at) => now.getTime() - at.getTime() < INBOUND_FAILURE_SHOWN_MS,
	);
	const lastInbound = newest(recentInbound);
	if (lastInbound && recentInbound.length >= INBOUND_MESSAGES_FAILED) {
		jobs.push({ name: "inbound", ageMinutes: minutesSince(now, lastInbound), state: "failed" });
	}
	const kept = keptAt.filter((at) => now.getTime() - at.getTime() < KEPT_EVENTS_WINDOW_MS);
	const lastKept = newest(kept);
	const keptFailing =
		lastKept !== null &&
		kept.length >= KEPT_EVENTS_FAILED &&
		now.getTime() - lastKept.getTime() < KEPT_EVENT_FRESH_MS;
	jobs.push({
		name: "delivery-events",
		ageMinutes: lastKept ? minutesSince(now, lastKept) : 0,
		state: keptFailing ? "failed" : "ok",
	});
	const alarms = alarmFailedAt.filter((at) => now.getTime() - at.getTime() < ALARM_NOTE_MS);
	const lastAlarm = newest(alarms);
	jobs.push({
		name: "alarms",
		ageMinutes: lastAlarm ? minutesSince(now, lastAlarm) : 0,
		state: lastAlarm ? "failed" : "ok",
	});
	// Listed only while failing, as inbound is.
	for (const name of NAMED_NOTES) {
		const last = newest(
			named
				.filter((note) => note.name === name && now.getTime() - note.at.getTime() < ALARM_NOTE_MS)
				.map((note) => note.at),
		);
		if (last) jobs.push({ name, ageMinutes: minutesSince(now, last), state: "failed" });
	}
	return { ok: jobs.every((job) => job.state === "ok"), jobs };
}

/** GET /health/jobs: public, read only, no cookie, cached 60 s; 503 with none when D1 is unreadable. */
export async function healthJobsResponse(db: Database | null, now = new Date()): Promise<Response> {
	let body: JobsHealth;
	try {
		if (!db) throw new Error("No database");
		const [rows, kept, inbound, alarms] = await Promise.all([
			db.select().from(schema.jobRun),
			db
				.select({ at: schema.keptDeliveryEvent.keptAt })
				.from(schema.keptDeliveryEvent)
				.where(
					and(
						inArray(schema.keptDeliveryEvent.reason, ["gave_up", "unreadable"]),
						gt(schema.keptDeliveryEvent.keptAt, new Date(now.getTime() - KEPT_EVENTS_WINDOW_MS)),
					),
				)
				// The newest decides, so more than the limit must not leave it out.
				.orderBy(desc(schema.keptDeliveryEvent.keptAt))
				.limit(KEPT_EVENTS_FAILED * 100),
			db
				.select({ at: schema.inboundFailure.at })
				.from(schema.inboundFailure)
				.where(gt(schema.inboundFailure.at, new Date(now.getTime() - INBOUND_FAILURE_SHOWN_MS))),
			db
				.select({ at: schema.alarmFailure.failedAt, object: schema.alarmFailure.object })
				.from(schema.alarmFailure)
				.where(gt(schema.alarmFailure.failedAt, new Date(now.getTime() - ALARM_NOTE_MS))),
		]);
		body = jobsHealth(
			{
				rows,
				keptAt: kept.map((row) => row.at),
				inboundFailedAt: inbound.map((row) => row.at),
				alarmFailedAt: alarms
					.filter((row) => !NAMED_NOTES.includes(row.object))
					.map((row) => row.at),
				named: alarms.map((row) => ({ name: row.object, at: row.at })),
			},
			now,
		);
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
		events: { id: string; body: unknown; keptAt: number }[],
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
	let done = new Set<string>();
	let failed = 0;
	let stuck = 0;
	// Claimed inside the try: a claim that throws part-way still hands back those before it.
	try {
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
		const result = await replay(
			claimed.map((row) => ({ id: row.id, body: parsed(row.body), keptAt: row.keptAt.getTime() })),
		);
		done = result.done;
		failed = result.failed;
	} finally {
		// What did not go through this time waits for the next run, unclaimed. Each is handed back on
		// its own: one that fails to be written keeps none of the others claimed.
		for (const row of claimed.filter((one) => !done.has(one.id))) {
			try {
				await db
					.update(schema.keptDeliveryEvent)
					.set({ replayedAt: null })
					.where(
						and(
							eq(schema.keptDeliveryEvent.id, row.id),
							eq(schema.keptDeliveryEvent.replayedAt, at),
						),
					);
			} catch (error) {
				stuck++;
				console.error("kept delivery event not handed back", {
					name: error instanceof Error ? error.name : "unknown",
				});
			}
		}
	}
	// One that could not be handed back is not taken again, so the run counts as failed for it.
	return { replayed: done.size, failed: Math.max(failed, stuck) };
}
