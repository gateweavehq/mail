import { and, eq, like } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { AGENT_EMAIL_DOMAIN, AGENT_ROLE } from "../auth/agents";
import { approverStillAdmin, strings } from "../auth/grants";
import { MCP_SCOPE } from "../auth/scopes";
import type { Database } from "../db";
import { schema } from "../db";

/** The agent an OAuth token may act as after its exact grant and the agent are checked in D1. */
export interface OAuthAgentStanding {
	consentId: string;
	memberId: string;
	userId: string;
	workspaceId: string;
	slug: string;
}

export type OAuthAgentCheck =
	{ ok: true; agent: OAuthAgentStanding } | { ok: false; forbidden: boolean };

/**
 * Checks what a signed JWT cannot prove anymore: that its exact consent row still exists for its
 * client and admin lineage, is pinned to this agent, and that the agent still exists unpaused.
 */
export async function oauthAgentStanding(
	db: Database,
	claims: JWTPayload,
	resource: string,
): Promise<OAuthAgentCheck> {
	const { sub, azp, consent_id: consentId, agent_member_id: memberId } = claims;
	if (
		typeof sub !== "string" ||
		typeof azp !== "string" ||
		typeof consentId !== "string" ||
		typeof memberId !== "string"
	) {
		return { ok: false, forbidden: false };
	}

	const consent = await db
		.select({
			userId: schema.oauthConsent.userId,
			clientId: schema.oauthConsent.clientId,
			referenceId: schema.oauthConsent.referenceId,
			scopes: schema.oauthConsent.scopes,
			resources: schema.oauthConsent.resources,
			clientDisabled: schema.oauthClient.disabled,
		})
		.from(schema.oauthConsent)
		.innerJoin(schema.oauthClient, eq(schema.oauthClient.clientId, schema.oauthConsent.clientId))
		.where(eq(schema.oauthConsent.id, consentId))
		.get();
	if (
		!consent ||
		consent.clientDisabled === true ||
		consent.userId !== sub ||
		consent.clientId !== azp ||
		consent.referenceId !== memberId ||
		!strings(consent.scopes).includes(MCP_SCOPE) ||
		strings(consent.resources).length !== 1 ||
		strings(consent.resources)[0] !== resource ||
		!(await approverStillAdmin(db, sub, memberId))
	) {
		// As for a consent taken back, so that someone who is an admin now can approve the client.
		return { ok: false, forbidden: false };
	}

	const { agentPause, member, organization, user } = schema;
	const agent = await db
		.select({
			userId: member.userId,
			workspaceId: member.organizationId,
			role: member.role,
			slug: organization.slug,
			email: user.email,
			paused: agentPause.memberId,
		})
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		.innerJoin(organization, eq(organization.id, member.organizationId))
		.leftJoin(agentPause, eq(agentPause.memberId, member.id))
		.where(and(eq(member.id, memberId), like(user.email, `%@${AGENT_EMAIL_DOMAIN}`)))
		.get();
	if (!agent || agent.role !== AGENT_ROLE || agent.paused !== null) {
		// A valid grant whose agent is paused or gone is forbidden: signing in again cannot help.
		return { ok: false, forbidden: true };
	}
	return {
		ok: true,
		agent: {
			consentId,
			memberId,
			userId: agent.userId,
			workspaceId: agent.workspaceId,
			slug: agent.slug,
		},
	};
}
