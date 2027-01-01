import { and, asc, eq, gt, lte, type SQL } from "drizzle-orm";
import { type Database, schema } from "../db";

/**
 * How long after a removal the daily run finishes it. A delivery that found the mailbox just
 * before it went can land a few minutes later, and by then none can.
 */
export const REMOVAL_SETTLES_MS = 60 * 60 * 1000;

/** How many removals one daily run finishes. The rest wait for the next. */
const REMOVALS_PER_RUN = 500;
/** How many of those are kept for removals that failed before, however many new ones wait. */
const FAILED_REMOVALS_PER_RUN = 50;

/** The removals one daily run finishes, of those old enough. */
export async function removalsDue(db: Database, now: number) {
	const { attempts, removedAt } = schema.mailboxRemoval;
	const waiting = (which: SQL) =>
		db
			.select()
			.from(schema.mailboxRemoval)
			.where(and(lte(removedAt, new Date(now - REMOVAL_SETTLES_MS)), which))
			.orderBy(asc(attempts), asc(removedAt))
			.limit(REMOVALS_PER_RUN)
			.all();
	// Those that keep failing go after the others, so they can't hold them back, but for a few, so
	// that they are still tried while new ones fill every run: least tried first (AGT-420).
	const fresh = await waiting(eq(attempts, 0));
	const failedBefore = (await waiting(gt(attempts, 0))).slice(
		0,
		Math.max(FAILED_REMOVALS_PER_RUN, REMOVALS_PER_RUN - fresh.length),
	);
	return [...fresh.slice(0, REMOVALS_PER_RUN - failedBefore.length), ...failedBefore];
}
