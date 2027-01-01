-- Custom SQL migration: what runs on its own keeps a record a person can see (AGT-420). Only adds.
--
-- The last run of each job and whether it ended well, with the names of the steps that failed (no
-- error text), and the last time inbound mail could not be stored. Read by GET /health/jobs.
CREATE TABLE IF NOT EXISTS `job_run` (
	`name` text PRIMARY KEY NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`ok` integer NOT NULL,
	`failed_steps` text DEFAULT '[]' NOT NULL
);--> statement-breakpoint
-- A delivery event the queue gave up on, or whose shape could not be read, kept without the mail's
-- content so that it can be run again. Running it again changes nothing twice: recording delivery
-- only moves forward, and `replayed_at` is set once.
CREATE TABLE IF NOT EXISTS `kept_delivery_event` (
	`id` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	`body` text NOT NULL,
	`kept_at` integer NOT NULL,
	`replayed_at` integer
);--> statement-breakpoint
-- One row per notice mailed to owners and admins, so that it goes out once: a full mailbox once a
-- day, a failing webhook once until it has worked again.
CREATE TABLE IF NOT EXISTS `notice` (
	`key` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL
);
