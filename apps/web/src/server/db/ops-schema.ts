import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// What runs on its own keeps a record a person can see (AGT-420, migrations/0039_job-runs.sql).

/** The last run of each job, and the last time inbound mail could not be stored (`inbound`). */
export const jobRun = sqliteTable("job_run", {
	name: text("name").primaryKey(),
	startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
	finishedAt: integer("finished_at", { mode: "timestamp_ms" }).notNull(),
	ok: integer("ok", { mode: "boolean" }).notNull(),
	/** JSON list of step names; never error text. */
	failedSteps: text("failed_steps").default("[]").notNull(),
});

/** A delivery event the queue gave up on, or could not read, kept without the mail's content. */
export const keptDeliveryEvent = sqliteTable("kept_delivery_event", {
	id: text("id").primaryKey(),
	reason: text("reason", { enum: ["gave_up", "unreadable"] }).notNull(),
	body: text("body").notNull(),
	keptAt: integer("kept_at", { mode: "timestamp_ms" }).notNull(),
	replayedAt: integer("replayed_at", { mode: "timestamp_ms" }),
});

/** A notice mailed to owners and admins, claimed once by its key. */
export const notice = sqliteTable("notice", {
	key: text("key").primaryKey(),
	at: integer("at", { mode: "timestamp_ms" }).notNull(),
});
