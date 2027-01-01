import { and, eq, ne } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

/**
 * Ends what else opens an account whose password was just reset by mail while its address was never
 * confirmed. Better Auth has replaced the password and ended the sessions by now. What is left are
 * sign-ins through a provider, with any session made since, and what apps were granted.
 */
export async function endOtherWaysIn(db: Database, userId: string): Promise<void> {
	const { account, oauthAccessToken, oauthConsent, oauthRefreshToken, session } = schema;
	await db.batch([
		db.delete(account).where(and(eq(account.userId, userId), ne(account.providerId, "credential"))),
		db.delete(session).where(eq(session.userId, userId)),
		db.delete(oauthConsent).where(eq(oauthConsent.userId, userId)),
		db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
		db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
	]);
}
