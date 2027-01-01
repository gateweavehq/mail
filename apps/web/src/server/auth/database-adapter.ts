import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import type { Database } from "../db";
import { schema } from "../db";

/** Whether the write was refused by the index of one pending invitation (migration 0037). */
function isTwinInvitation(error: unknown): boolean {
	for (let at = error; at instanceof Error; at = at.cause) {
		if (at.message.includes("invitation_one_pending")) return true;
	}
	return false;
}

/**
 * Whether the write was refused by the index of one member per person (migration 0038). SQLite
 * names an expression index in its refusal, but for one of plain columns it names them instead.
 */
function isTwinMember(error: unknown): boolean {
	for (let at = error; at instanceof Error; at = at.cause) {
		if (
			at.message.includes("member_one_per_user") ||
			at.message.includes("member.organization_id, member.user_id")
		) {
			return true;
		}
	}
	return false;
}

/**
 * Better Auth's Drizzle adapter. It reads for a pending invitation and then writes, so of two
 * requests at once both find none. The database refuses the second, and this says what that means,
 * in the words an invitation that exists already gets, in place of a fault of the server (WEB-342).
 */
export function databaseAdapter(db: Database) {
	const adapter = drizzleAdapter(db, { provider: "sqlite", schema });
	return (...options: Parameters<typeof adapter>) => {
		const made = adapter(...options);
		const create: typeof made.create = async (data) => {
			try {
				return await made.create(data);
			} catch (error) {
				if (data.model === "invitation" && isTwinInvitation(error)) {
					throw new APIError("BAD_REQUEST", {
						code: "USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION",
						message: "User is already invited to this organization",
					});
				}
				// Two invitations written before migration 0037 can both be accepted at once: both
				// reads find nobody, and the database refuses the second row. The answer is the one
				// an accept that found the person inside gets, not a fault of the server.
				if (data.model === "member" && isTwinMember(error)) {
					throw new APIError("BAD_REQUEST", {
						code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
						message: "User is already a member of this organization",
					});
				}
				throw error;
			}
		};
		return { ...made, create };
	};
}
