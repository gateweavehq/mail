-- WEB-342: one member row per person and workspace.
-- Two invitations written before migration 0037 could both be accepted, giving the same person
-- two rows in one workspace; removing the member then removed only one of them. Only adds an
-- index, but twins in a database hosted elsewhere must not stop it: what names the losing row is
-- pointed at the winner first — mailbox_access, agent_policy, agent_address_policy, agent_pause,
-- agent_mailbox, image_sender (references), mail_address.agent_member_id (a trigger stands in for
-- one) and agent_log.agent_member_id (none, so the log stays whole). The winner is the row with
-- the most rights (owner, then admin, then member, then agent), the earliest of equals, then the
-- lowest id. Where both rows hold the same thing the winner's is kept, and the loser's goes with
-- its row. An address an agent made keeps the loser only when the winner is an agent too; where
-- it is not, the row's going ends them, as an agent's going always does.
UPDATE OR IGNORE `mailbox_access` SET `member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `mailbox_access`.`member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `mailbox_access`.`member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `mailbox_access`.`member_id`
);
--> statement-breakpoint
UPDATE OR IGNORE `agent_policy` SET `member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `agent_policy`.`member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `agent_policy`.`member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `agent_policy`.`member_id`
);
--> statement-breakpoint
UPDATE OR IGNORE `agent_address_policy` SET `member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `agent_address_policy`.`member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `agent_address_policy`.`member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `agent_address_policy`.`member_id`
);
--> statement-breakpoint
UPDATE OR IGNORE `agent_pause` SET `member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `agent_pause`.`member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `agent_pause`.`member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `agent_pause`.`member_id`
);
--> statement-breakpoint
UPDATE OR IGNORE `agent_mailbox` SET `member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `agent_mailbox`.`member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `agent_mailbox`.`member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `agent_mailbox`.`member_id`
);
--> statement-breakpoint
UPDATE OR IGNORE `image_sender` SET `member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `image_sender`.`member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `image_sender`.`member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `image_sender`.`member_id`
);
--> statement-breakpoint
UPDATE `mail_address` SET `agent_member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `mail_address`.`agent_member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `mail_address`.`agent_member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `mail_address`.`agent_member_id`
)
AND EXISTS (
	SELECT 1 FROM `member` w
	WHERE w.`id` = (
		SELECT w2.`id` FROM `member` w2
		WHERE w2.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `mail_address`.`agent_member_id`)
			AND w2.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `mail_address`.`agent_member_id`)
		ORDER BY CASE w2.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
			w2.`created_at`, w2.`id`
		LIMIT 1
	) AND w.`role` = 'agent'
);
--> statement-breakpoint
UPDATE `agent_log` SET `agent_member_id` = (
	SELECT w.`id` FROM `member` w
	WHERE w.`organization_id` = (SELECT m.`organization_id` FROM `member` m WHERE m.`id` = `agent_log`.`agent_member_id`)
		AND w.`user_id` = (SELECT m.`user_id` FROM `member` m WHERE m.`id` = `agent_log`.`agent_member_id`)
	ORDER BY CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END,
		w.`created_at`, w.`id`
	LIMIT 1
)
WHERE EXISTS (
	SELECT 1 FROM `member` m1 JOIN `member` m2
		ON m2.`organization_id` = m1.`organization_id` AND m2.`user_id` = m1.`user_id` AND m2.`id` <> m1.`id`
	WHERE m1.`id` = `agent_log`.`agent_member_id`
);
--> statement-breakpoint
DELETE FROM `member` WHERE EXISTS (
	SELECT 1 FROM `member` w
	WHERE w.`organization_id` = `member`.`organization_id`
		AND w.`user_id` = `member`.`user_id`
		AND w.`id` <> `member`.`id`
		AND (
			CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END
				< CASE `member`.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END
			OR (
				CASE w.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END
					= CASE `member`.`role` WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 WHEN 'agent' THEN 3 ELSE 4 END
				AND (
					w.`created_at` < `member`.`created_at`
					OR (w.`created_at` = `member`.`created_at` AND w.`id` < `member`.`id`)
				)
			)
		)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `member_one_per_user` ON `member` (`organization_id`, `user_id`);
