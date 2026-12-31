-- WEB-342: one pending invitation per address and workspace, also when two are sent at once.
-- Better Auth reads for a pending one before it adds another, which two requests at once both
-- pass. A server that already holds such a pair keeps the one that lasts longest open; the others are
-- withdrawn and kept.
UPDATE `invitation` SET `status` = 'canceled' WHERE `status` = 'pending' AND `rowid` NOT IN (
	SELECT `keep` FROM (
		SELECT `rowid` AS `keep`, row_number() OVER (
			PARTITION BY `organization_id`, lower(`email`) ORDER BY `expires_at` DESC, `rowid` DESC
		) AS `place`
		FROM `invitation` WHERE `status` = 'pending'
	) WHERE `place` = 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_one_pending` ON `invitation` (`organization_id`, lower(`email`))
	WHERE `status` = 'pending';
--> statement-breakpoint
-- An invitation past its end still reads `pending`, and Better Auth does not withdraw it when the
-- address is invited again. It makes way here, or it would refuse the new one.
CREATE TRIGGER `invitation_expired_makes_way`
BEFORE INSERT ON `invitation`
WHEN new.`status` = 'pending'
BEGIN
	UPDATE `invitation` SET `status` = 'canceled'
	WHERE `organization_id` = new.`organization_id` AND lower(`email`) = lower(new.`email`) AND `status` = 'pending'
		AND `expires_at` <= cast(unixepoch('subsecond') * 1000 as integer);
END;
