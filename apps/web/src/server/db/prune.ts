import { type Column, inArray, lt, sql } from "drizzle-orm";
import { AGENT_LOG_DAYS } from "../../lib/agent-log";
import { ENDED_ADDRESS_KEPT_DAYS } from "../directory";
import { KEPT_DAYS } from "../jobs";
import { pruneSuppressions } from "../suppressions";
import type { Database } from "./index";
import { schema } from "./index";

/** D1 runs one query at a time, so one long delete would hold up everyone signing in. */
const BATCH = 1000;

async function pruneOlder(
	db: Database,
	table:
		| typeof schema.session
		| typeof schema.verification
		| typeof schema.invitation
		| typeof schema.oauthRefreshToken
		| typeof schema.oauthAccessToken
		| typeof schema.oauthClientAssertion
		| typeof schema.mailAddress
		| typeof schema.agentLog
		| typeof schema.keptDeliveryEvent,
	column: Column,
	before: Date,
) {
	for (;;) {
		const expired = db.select({ id: table.id }).from(table).where(lt(column, before)).limit(BATCH);
		const { meta } = await db.delete(table).where(inArray(table.id, expired)).run();
		if (meta.changes < BATCH) return;
	}
}

/** Names an agent may take again: the table has no id, as its key is the name. */
async function pruneRemovedAddresses(db: Database, before: Date) {
	const { removedAddress } = schema;
	for (;;) {
		const { meta } = await db
			.delete(removedAddress)
			.where(
				sql`rowid IN (SELECT rowid FROM ${removedAddress} WHERE ${removedAddress.removedAt} < ${before.getTime()} LIMIT ${BATCH})`,
			)
			.run();
		if (meta.changes < BATCH) return;
	}
}

/**
 * Deletes what is past its time. Better Auth removes a session or a verification only when something
 * looks it up, so those nobody comes back for would otherwise stay forever: a session holds the
 * address and browser it came from, a verification an abandoned sign-up's code, and an invitation an
 * address that may never have had anything to do with this deployment. The privacy policy states
 * these, so a change here is a change to it. An address that has ended waits a while first, so that
 * its name doesn't pass to someone else while what it signed up for still writes to it, and a name
 * removed by hand is kept from agents as long. A
 * suppression that has ended goes at once: it names someone the workspace wrote to, and no longer
 * stops anything. One someone removed goes once no event from before then can still come. An
 * agent's log keeps what it did, and who changed it, for `AGENT_LOG_DAYS`.
 *
 * An AI tool's access is kept until it expires, as the privacy policy says, and then goes: the
 * library refuses an expired token before it looks at rotation or reuse, so nothing needs the row
 * after that. A used client assertion is kept to refuse a second use, so it goes only once the
 * assertion itself is refused as expired.
 */
export async function pruneExpired(db: Database): Promise<void> {
	const now = new Date();
	const keptSince = new Date(now.getTime() - ENDED_ADDRESS_KEPT_DAYS * 24 * 60 * 60 * 1000);
	const opsSince = new Date(now.getTime() - KEPT_DAYS * 24 * 60 * 60 * 1000);
	const logSince = new Date(now.getTime() - AGENT_LOG_DAYS * 24 * 60 * 60 * 1000);
	// Each table on its own (AGT-420): one that fails stops none after it, and the prune then
	// throws, naming the tables that failed, so the daily run ends as failed.
	const tables: [name: string, run: () => Promise<unknown>][] = [
		["session", () => pruneOlder(db, schema.session, schema.session.expiresAt, now)],
		["verification", () => pruneOlder(db, schema.verification, schema.verification.expiresAt, now)],
		["invitation", () => pruneOlder(db, schema.invitation, schema.invitation.expiresAt, now)],
		// Refresh tokens first, because deleting one takes the access tokens made from it along.
		[
			"oauth_refresh_token",
			() => pruneOlder(db, schema.oauthRefreshToken, schema.oauthRefreshToken.expiresAt, now),
		],
		[
			"oauth_access_token",
			() => pruneOlder(db, schema.oauthAccessToken, schema.oauthAccessToken.expiresAt, now),
		],
		// A minute later than its end: the verifier counts in whole seconds, so it takes an assertion a
		// little longer, and a row deleted at once would leave a moment to use the assertion again.
		[
			"oauth_client_assertion",
			() =>
				pruneOlder(
					db,
					schema.oauthClientAssertion,
					schema.oauthClientAssertion.expiresAt,
					new Date(now.getTime() - 60_000),
				),
		],
		[
			"mail_address",
			() => pruneOlder(db, schema.mailAddress, schema.mailAddress.expiresAt, keptSince),
		],
		["removed_addresses", () => pruneRemovedAddresses(db, keptSince)],
		["suppression", () => pruneSuppressions(db, now.getTime(), BATCH)],
		["agent_log", () => pruneOlder(db, schema.agentLog, schema.agentLog.at, logSince)],
		[
			"kept_delivery_event",
			() => pruneOlder(db, schema.keptDeliveryEvent, schema.keptDeliveryEvent.keptAt, opsSince),
		],
		["notice", () => db.delete(schema.notice).where(lt(schema.notice.at, opsSince)).run()],
		[
			"inbound_failure",
			() => db.delete(schema.inboundFailure).where(lt(schema.inboundFailure.at, opsSince)).run(),
		],
		[
			"alarm_failure",
			() => db.delete(schema.alarmFailure).where(lt(schema.alarmFailure.failedAt, opsSince)).run(),
		],
	];
	const failed: string[] = [];
	for (const [name, run] of tables) {
		try {
			await run();
		} catch (error) {
			failed.push(name);
			console.error(`prune: ${name} failed`, {
				name: error instanceof Error ? error.name : "unknown",
			});
		}
	}
	if (failed.length > 0) throw new Error(`prune: ${failed.join(", ")} failed`);
}
