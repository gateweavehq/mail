import { and, eq } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

/** A list stored as JSON text. Better Auth may hand back either the array or its text. */
export function strings(value: unknown): string[] {
	let list = value;
	if (typeof list === "string") {
		try {
			list = JSON.parse(list);
		} catch {
			return [];
		}
	}
	return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

/**
 * The approval a client's access rests on: the person's newest consent for it that allows `scope`
 * with this exact reference, or null when there is none. A fresh approval after a take-back is a
 * different consent, so its id tells apart what an earlier approval issued from what the new one did.
 */
export async function findConsentId(
	db: Database,
	userId: string,
	clientId: string,
	scope: string,
	referenceId: string,
	resource?: string,
): Promise<string | null> {
	const rows = await db
		.select({
			id: schema.oauthConsent.id,
			scopes: schema.oauthConsent.scopes,
			referenceId: schema.oauthConsent.referenceId,
			resources: schema.oauthConsent.resources,
			updatedAt: schema.oauthConsent.updatedAt,
		})
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.userId, userId), eq(schema.oauthConsent.clientId, clientId)));
	const allowing = rows.filter(
		(row) =>
			strings(row.scopes).includes(scope) &&
			row.referenceId === referenceId &&
			(!resource ||
				(strings(row.resources).length === 1 && strings(row.resources)[0] === resource)),
	);
	allowing.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
	return allowing[0]?.id ?? null;
}
