-- WEB-342: one pending invitation per address and workspace, also when two are sent at once.
-- Better Auth reads for a pending one before it adds another, which two requests at once both
-- pass. Only invitations from 2026-12-31 00:00 UTC on are held to it, so rows made before, which
-- may already hold such a pair, can't stop this migration. Only adds an index and a trigger.
CREATE UNIQUE INDEX IF NOT EXISTS `invitation_one_pending` ON `invitation` (`organization_id`, lower(`email`))
	WHERE `status` = 'pending' AND `created_at` >= 1798675200000;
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
