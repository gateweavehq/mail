CREATE TABLE `webhooks_removal` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`removed_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `webhooks_removal_attempts_idx` ON `webhooks_removal` (`attempts`,`removed_at`);
