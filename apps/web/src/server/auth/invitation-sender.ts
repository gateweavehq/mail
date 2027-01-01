import { and, eq, not, sql } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

/**
 * Whether whoever sent an invitation could send it today: still in the workspace, as an owner, or
 * as an admin where the invitation is not for an owner. For a statement that reads `invitation`.
 */
export const senderMayStillInvite = sql`EXISTS (
	SELECT 1 FROM member
	WHERE member.user_id = invitation.inviter_id
		AND member.organization_id = invitation.organization_id
		AND (
			instr(',' || member.role || ',', ',owner,') > 0
			OR (
				instr(',' || member.role || ',', ',admin,') > 0
				AND instr(',' || COALESCE(invitation.role, '') || ',', ',owner,') = 0
			)
		)
)`;

/** Whether this invitation still counts. */
export async function invitationStands(db: Database, invitationId: string): Promise<boolean> {
	const row = await db
		.select({ id: schema.invitation.id })
		.from(schema.invitation)
		.where(and(eq(schema.invitation.id, invitationId), senderMayStillInvite))
		.get();
	return row !== undefined;
}

/** Ends the workspace's pending invitations whose sender may no longer invite. */
export async function endLapsedInvitations(db: Database, organizationId: string): Promise<void> {
	await db
		.update(schema.invitation)
		.set({ status: "canceled" })
		.where(
			and(
				eq(schema.invitation.organizationId, organizationId),
				eq(schema.invitation.status, "pending"),
				not(senderMayStillInvite),
			),
		)
		.run();
}
