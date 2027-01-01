import { and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { isAdminRole } from "../../lib/roles";
import type { Database } from "../db";
import { schema } from "../db";
import { toRole } from "../workspaces";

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

/**
 * Whether whoever approved a client is still an owner or admin of the workspace the agent is in.
 * An approval counts only while they are.
 */
export async function approverStillAdmin(
	db: Database,
	approverId: string,
	agentMemberId: string,
): Promise<boolean> {
	const { member } = schema;
	const agent = await db
		.select({ workspaceId: member.organizationId })
		.from(member)
		.where(eq(member.id, agentMemberId))
		.get();
	// No agent, so nothing to approve: what asks says so itself.
	if (!agent) return true;
	const approver = await db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.organizationId, agent.workspaceId), eq(member.userId, approverId)))
		.get();
	return approver !== undefined && isAdminRole(toRole(approver.role));
}

/** Of these consents, those whose approver is an owner or admin of the agent's workspace now. */
export async function consentsStillApproved(db: Database, consentIds: string[]): Promise<string[]> {
	const { member, oauthConsent } = schema;
	const agent = alias(member, "agent");
	const approver = alias(member, "approver");
	const rows = await db
		.select({ id: oauthConsent.id, role: approver.role })
		.from(oauthConsent)
		.innerJoin(agent, eq(agent.id, oauthConsent.referenceId))
		.innerJoin(
			approver,
			and(
				eq(approver.organizationId, agent.organizationId),
				eq(approver.userId, oauthConsent.userId),
			),
		)
		.where(inArray(oauthConsent.id, consentIds))
		.all();
	return rows.filter((row) => isAdminRole(toRole(row.role))).map((row) => row.id);
}
