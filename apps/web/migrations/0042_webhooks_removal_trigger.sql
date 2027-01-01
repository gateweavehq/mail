-- Custom SQL migration: a record of every workspace that goes, written as its row is deleted.
--
-- A workspace's webhooks object keeps their addresses and signing secrets outside D1. The Worker
-- empties it at once, but that call can fail, and an object with nothing left to send never wakes
-- by itself. So the deletion leaves a row, which the daily run finishes (`finishWebhooksRemovals`).
CREATE TRIGGER `organization_delete_records_webhooks_removal`
AFTER DELETE ON `organization`
BEGIN
	INSERT OR IGNORE INTO `webhooks_removal` (`organization_id`)
	VALUES (old.`id`);
END;
