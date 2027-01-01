-- WEB-342: one membership per person and workspace. Accepting two invitations adds the person
-- twice, and removing the member then removes only one row, so the person stays inside.
--
-- A server that already holds such twins keeps the row with the most rights (an owner before an
-- admin before a member, then the first made). What names the other rows moves to it first:
-- mailbox_access, image_sender, agent_policy, agent_address_policy, agent_pause, agent_mailbox,
-- mail_address, agent_log, oauth_consent, oauth_refresh_token and oauth_access_token. A mailbox's
-- own history (who wrote or approved a message) is in its Durable Object and keeps the old id; it
-- gives no access.
CREATE TABLE `member_twin` AS
SELECT `id` AS `twin`, `keep` FROM (
	SELECT `id`, first_value(`id`) OVER (
		PARTITION BY `organization_id`, `user_id`
		ORDER BY
			instr(',' || `role` || ',', ',owner,') > 0 DESC,
			instr(',' || `role` || ',', ',admin,') > 0 DESC,
			instr(',' || `role` || ',', ',member,') > 0 DESC,
			`created_at`, `rowid`
	) AS `keep`
	FROM `member`
) WHERE `id` <> `keep`;
--> statement-breakpoint
INSERT INTO `mailbox_access` (`mailbox_id`, `member_id`, `granted_by`, `created_at`, `send`)
SELECT `mailbox_id`, `keep`, `granted_by`, `created_at`, `send`
FROM `mailbox_access` JOIN `member_twin` ON `twin` = `member_id`
WHERE true
ON CONFLICT (`mailbox_id`, `member_id`) DO UPDATE SET `send` = max(`send`, excluded.`send`);
--> statement-breakpoint
INSERT OR IGNORE INTO `image_sender` (`member_id`, `domain`, `created_at`)
SELECT `keep`, `domain`, `created_at` FROM `image_sender` JOIN `member_twin` ON `twin` = `member_id`;
--> statement-breakpoint
INSERT OR IGNORE INTO `agent_policy` (`member_id`, `send_per_day`, `allowed`, `approval`, `any_recipient`, `webhook_hosts`, `webhook_hosts_seeded`, `updated_by`, `updated_at`)
SELECT `keep`, `send_per_day`, `allowed`, `approval`, `any_recipient`, `webhook_hosts`, `webhook_hosts_seeded`, `updated_by`, `updated_at`
FROM `agent_policy` JOIN `member_twin` ON `twin` = `member_id`;
--> statement-breakpoint
INSERT OR IGNORE INTO `agent_address_policy` (`member_id`, `max_live`, `max_days`, `domains`, `updated_by`, `updated_at`)
SELECT `keep`, `max_live`, `max_days`, `domains`, `updated_by`, `updated_at`
FROM `agent_address_policy` JOIN `member_twin` ON `twin` = `member_id`;
--> statement-breakpoint
INSERT OR IGNORE INTO `agent_pause` (`member_id`, `paused_by`, `paused_at`)
SELECT `keep`, `paused_by`, `paused_at` FROM `agent_pause` JOIN `member_twin` ON `twin` = `member_id`;
--> statement-breakpoint
INSERT OR IGNORE INTO `agent_mailbox` (`member_id`, `mailbox_id`)
SELECT `keep`, `mailbox_id` FROM `agent_mailbox` JOIN `member_twin` ON `twin` = `member_id`;
--> statement-breakpoint
-- Only an agent holds addresses of its own; any other such address ends with its row.
UPDATE `mail_address`
SET `agent_member_id` = (SELECT `keep` FROM `member_twin` WHERE `twin` = `agent_member_id`)
WHERE `agent_member_id` IN (
	SELECT `twin` FROM `member_twin` JOIN `member` ON `member`.`id` = `keep` WHERE `member`.`role` = 'agent'
);
--> statement-breakpoint
UPDATE `agent_log`
SET `agent_member_id` = (SELECT `keep` FROM `member_twin` WHERE `twin` = `agent_member_id`)
WHERE `agent_member_id` IN (SELECT `twin` FROM `member_twin`);
--> statement-breakpoint
UPDATE `oauth_consent`
SET `reference_id` = (SELECT `keep` FROM `member_twin` WHERE `twin` = `reference_id`)
WHERE `reference_id` IN (SELECT `twin` FROM `member_twin`);
--> statement-breakpoint
UPDATE `oauth_refresh_token`
SET `reference_id` = (SELECT `keep` FROM `member_twin` WHERE `twin` = `reference_id`)
WHERE `reference_id` IN (SELECT `twin` FROM `member_twin`);
--> statement-breakpoint
UPDATE `oauth_access_token`
SET `reference_id` = (SELECT `keep` FROM `member_twin` WHERE `twin` = `reference_id`)
WHERE `reference_id` IN (SELECT `twin` FROM `member_twin`);
--> statement-breakpoint
DELETE FROM `member` WHERE `id` IN (SELECT `twin` FROM `member_twin`);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_organization_user_unique` ON `member` (`organization_id`, `user_id`);
--> statement-breakpoint
DROP TABLE `member_twin`;
