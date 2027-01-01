-- Custom SQL migration: GET /health/jobs tells the truth (AGT-420). Only adds.
--
-- The daily job counts as run now, so that a server whose cron never runs turns late, not ok for
-- good. A job that ran already keeps its row.
INSERT OR IGNORE INTO `job_run` (`name`, `started_at`, `finished_at`, `ok`, `failed_steps`)
	VALUES ('daily', unixepoch() * 1000, unixepoch() * 1000, 1, '[]');--> statement-breakpoint
-- Inbound mail that could not be stored, by a hash of the message, never the message or an
-- address: one message that fails each time its sender tries again is one row.
CREATE TABLE IF NOT EXISTS `inbound_failure` (
	`key` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL
);--> statement-breakpoint
-- A step of a Durable Object's alarm that failed three times in a row, until it works again. The
-- object is the id it is reached by; GET /health/jobs shows one entry for all, with no name.
CREATE TABLE IF NOT EXISTS `alarm_failure` (
	`object` text NOT NULL,
	`step` text NOT NULL,
	`failed_at` integer NOT NULL,
	PRIMARY KEY(`object`, `step`)
);--> statement-breakpoint
-- Tries of a mailbox's removal, so that those that keep failing go after the others.
ALTER TABLE `mailbox_removal` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- A webhook taken out of use, until Resend has deleted it.
ALTER TABLE `resend_inbound` ADD `dropping_webhook_id` text;
