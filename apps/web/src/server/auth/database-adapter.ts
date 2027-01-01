import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import type { Database } from "../db";
import { schema } from "../db";

/**
 * The writes the database refuses when the library's read came too early, and what that means, in
 * the words the library has for a row that exists already: one pending invitation (migration 0037)
 * and one membership (0038). `names` is what SQLite's message holds: the index, or its columns.
 */
const REFUSED = [
	{
		model: "invitation",
		names: "invitation_one_pending",
		code: "USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION",
		message: "User is already invited to this organization",
	},
	{
		model: "member",
		names: "member.organization_id, member.user_id",
		code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
		message: "User is already a member of this organization",
	},
] as const;

function says(error: unknown, text: string): boolean {
	for (let at = error; at instanceof Error; at = at.cause) {
		if (at.message.includes(text)) return true;
	}
	return false;
}

type Made = ReturnType<ReturnType<typeof drizzleAdapter>>;

/** How many of a list's values go into one query, with room for the query's others. */
const IN_ONE_QUERY = 90;

/**
 * Better Auth's Drizzle adapter. It reads and then writes, so of two requests at once both find
 * nothing. The database refuses the second, and this says what that means, in place of a fault of
 * the server (WEB-342).
 */
export function databaseAdapter(db: Database) {
	const adapter = drizzleAdapter(db, { provider: "sqlite", schema });
	return (...options: Parameters<typeof adapter>) => answering(adapter(...options));
}

/**
 * The adapter, and the one its transaction hands on: accepting an invitation adds the member
 * through the latter.
 */
function answering(made: Made): Made {
	const create: Made["create"] = async (data) => {
		try {
			return await made.create(data);
		} catch (error) {
			const refused = REFUSED.find((one) => one.model === data.model && says(error, one.names));
			if (!refused) throw error;
			const { code, message } = refused;
			throw new APIError("BAD_REQUEST", { code, message });
		}
	};
	// The library names every member's account in one query, and D1 binds at most 100 values to one.
	const findMany: Made["findMany"] = async <T>(data: Parameters<Made["findMany"]>[0]) => {
		const long = data.where?.find(
			(one) => one.operator === "in" && Array.isArray(one.value) && one.value.length > IN_ONE_QUERY,
		);
		if (!long) return made.findMany<T>(data);
		const values = long.value as string[];
		const found: T[] = [];
		for (let at = 0; at < values.length; at += IN_ONE_QUERY) {
			const value = values.slice(at, at + IN_ONE_QUERY);
			const where = data.where?.map((one) => (one === long ? { ...one, value } : one));
			found.push(...(await made.findMany<T>({ ...data, where })));
		}
		return found;
	};
	const transaction: Made["transaction"] = (work) =>
		made.transaction((inside) => work(answering(inside as Made)));
	return { ...made, create, findMany, transaction };
}
