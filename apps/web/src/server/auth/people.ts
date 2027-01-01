import { APIError } from "better-auth/api";
import { and, asc, count, eq, gt, like, ne, not, or } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";
import { AGENT_EMAIL_DOMAIN, AGENT_ROLE } from "./agents";

/** The most people a workspace can have. Its agents come on top, and have a limit of their own. */
export const MAX_PEOPLE_PER_WORKSPACE = 1_000;

/** The members of a workspace who are people, as `isAgentMember` tells them from agents. */
const peopleOf = (organizationId: string) =>
	and(
		eq(schema.member.organizationId, organizationId),
		or(ne(schema.member.role, AGENT_ROLE), not(like(schema.user.email, `%@${AGENT_EMAIL_DOMAIN}`))),
	);

/** The people of a workspace, in one query however many there are, as D1 binds at most 100 values. */
export function listPeople(db: Database, organizationId: string) {
	const { member, user } = schema;
	return db
		.select({
			memberId: member.id,
			userId: member.userId,
			name: user.name,
			email: user.email,
			image: user.image,
			role: member.role,
			joinedAt: member.createdAt,
		})
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		.where(peopleOf(organizationId))
		.orderBy(asc(member.createdAt), asc(member.id))
		.all();
}

async function countPeople(db: Database, organizationId: string): Promise<number> {
	const { member, user } = schema;
	const found = await db
		.select({ n: count() })
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		.where(peopleOf(organizationId))
		.get();
	return found?.n ?? 0;
}

const most = MAX_PEOPLE_PER_WORKSPACE.toLocaleString("en-US");

/**
 * Refuses an invitation the workspace has no place for, before anything is sent: whoever accepted
 * it would be turned away. Each other person invited keeps the place they were offered.
 */
export async function roomToInvite(
	db: Database,
	organizationId: string,
	email: string,
): Promise<void> {
	const { invitation } = schema;
	const [people, invited] = await Promise.all([
		countPeople(db, organizationId),
		db
			.select({ n: count() })
			.from(invitation)
			.where(
				and(
					eq(invitation.organizationId, organizationId),
					eq(invitation.status, "pending"),
					gt(invitation.expiresAt, new Date()),
					ne(invitation.email, email.trim().toLowerCase()),
				),
			)
			.get(),
	]);
	if (people + (invited?.n ?? 0) < MAX_PEOPLE_PER_WORKSPACE) return;
	throw new APIError("FORBIDDEN", {
		code: "WORKSPACE_FULL",
		message: `A workspace can have ${most} people, counting those with a pending invitation, and this one is full. Remove someone or revoke an invitation first.`,
	});
}

/** Refuses whoever accepts an invitation once the workspace is full, and keeps the invitation. */
export async function roomToJoin(db: Database, organizationId: string): Promise<void> {
	if ((await countPeople(db, organizationId)) < MAX_PEOPLE_PER_WORKSPACE) return;
	throw new APIError("FORBIDDEN", {
		code: "WORKSPACE_FULL",
		message: `This workspace has ${most} people, the most it can have. Ask one of its admins to make room, then accept again.`,
	});
}
