import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, freshSessionMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { eq, sql } from "drizzle-orm";
import * as v from "valibot";
import { expectedType, tooBig, unrecognizedKeys } from "../../lib/zod-words";
import type { Database } from "../db";
import { schema } from "../db";
import type { Mailer } from "../email/mailer";
import { operatorReach } from "../email/reach";
import { accountDeletedEmail } from "../email/templates";

export const DELETE_ACCOUNT = "/account/delete";

const WRONG_PASSWORD = { code: "INVALID_PASSWORD", message: "That password is not right." };

/** What the trigger `member_delete_keeps_an_owner` would refuse, in names someone can act on. */
async function workspacesOnlyTheyOwn(db: Database, userId: string): Promise<string[]> {
	const rows = await db.all<{ name: string }>(sql`
		SELECT organization.name AS name
		FROM member
		JOIN organization ON organization.id = member.organization_id
		WHERE member.user_id = ${userId}
			AND instr(',' || member.role || ',', ',owner,') > 0
			AND NOT EXISTS (
				SELECT 1 FROM member AS other
				WHERE other.organization_id = member.organization_id
					AND instr(',' || other.role || ',', ',owner,') > 0
					AND other.user_id <> ${userId}
			)
		ORDER BY organization.name
	`);
	return rows.map(({ name }) => name);
}

function onlyOwnerOf(names: string[]) {
	return APIError.from("FORBIDDEN", {
		code: "ONLY_OWNER_OF_WORKSPACES",
		message: `You are the only owner of ${names.join(", ")}. Make someone else an owner of each, or delete it, first.`,
	});
}

const password = v.pipe(
	v.string(expectedType("string")),
	v.maxCodePoints(1024, tooBig(1024, "characters")),
);

const isObject = (input: unknown): input is Record<string, unknown> =>
	typeof input === "object" && input !== null && !Array.isArray(input);

/**
 * The body `/delete-account` takes: at most a password. better-call shows its refusals to the client
 * as they are, so they keep zod's words and order (AGT-391): the password's issue first, then every
 * unknown key in one issue. Valibot's strictObject words and splits them otherwise, and it would
 * refuse a body in Valibot's words. Exported for account-parity.test.ts.
 */
export const deleteAccountBody = v.pipe(
	v.custom<Record<string, unknown>>(isObject, expectedType("object")),
	v.rawTransform(({ dataset, addIssue, NEVER }) => {
		const body = dataset.value;
		const read: { password?: string } = {};
		if ("password" in body) {
			const given = body.password;
			if (given === undefined) read.password = undefined;
			else {
				const parsed = v.safeParse(password, given);
				if (parsed.success) read.password = parsed.output;
				else {
					const path = [
						{ type: "object", origin: "value", input: body, key: "password", value: given },
					] as const;
					for (const issue of parsed.issues) addIssue({ message: issue.message, path: [...path] });
				}
			}
		}
		const unknown = Object.keys(body).filter((key) => key !== "password");
		if (unknown.length > 0) addIssue({ message: unrecognizedKeys(unknown) });
		return dataset.issues ? NEVER : read;
	}),
);

interface DeleteAccountConfig {
	db: Database;
	/** Without it, nobody is told by email. */
	mailer: Mailer | undefined;
}

/**
 * Better Auth's own `/delete-user` stays off. It lets someone with a password through without it, on
 * a recent session. This one also refuses while the person is the only owner of a workspace.
 */
export function deleteAccount({ db, mailer }: DeleteAccountConfig) {
	return {
		id: "delete-account",
		endpoints: {
			deleteAccount: createAuthEndpoint(
				DELETE_ACCOUNT,
				{
					method: "POST",
					use: [freshSessionMiddleware],
					body: deleteAccountBody,
				},
				async (ctx) => {
					const { session, internalAdapter, password } = ctx.context;
					const { user } = session;

					const onlyTheirs = await workspacesOnlyTheyOwn(db, user.id);
					if (onlyTheirs.length > 0) throw onlyOwnerOf(onlyTheirs);

					// A cookie from the last day is not enough for this, where there is a password to ask for.
					const accounts = await internalAdapter.findAccounts(user.id);
					const hash = accounts.find(({ providerId }) => providerId === "credential")?.password;
					if (hash) {
						const right =
							ctx.body.password !== undefined &&
							(await password.verify({ hash, password: ctx.body.password }));
						if (!right) throw APIError.from("BAD_REQUEST", WRONG_PASSWORD);
					}

					// All or nothing. Foreign keys take its sessions, sign-ins, memberships and the invitations
					// it sent; the invitations sent to its address go with it.
					let gone: { id: string }[];
					try {
						const results = await db.batch([
							db
								.delete(schema.user)
								.where(eq(schema.user.id, user.id))
								.returning({ id: schema.user.id }),
							db.delete(schema.invitation).where(eq(schema.invitation.email, user.email)),
						]);
						gone = results[0];
					} catch (error) {
						// Another owner has just left a workspace, and now this person is its only one.
						const refused = await workspacesOnlyTheyOwn(db, user.id);
						if (refused.length > 0) throw onlyOwnerOf(refused);
						throw error;
					}
					deleteSessionCookie(ctx);
					// Another device got here first: the account has gone as asked, and that one tells people.
					if (gone.length === 0) return { deleted: true };

					if (mailer) {
						// The account has gone by now, so a failed email must not say otherwise.
						const reach = await operatorReach();
						const told = mailer
							.send({
								to: user.email,
								notice: true,
								...accountDeletedEmail({ email: user.email, reach }),
							})
							.catch((error: unknown) => {
								const kind = error instanceof Error ? error.name : "unknown";
								console.warn(`could not send the email about a deleted account: ${kind}`);
							});
						await ctx.context.runInBackgroundOrAwait(told);
					}
					return { deleted: true };
				},
			),
		},
		rateLimit: [{ pathMatcher: (path) => path === DELETE_ACCOUNT, window: 60, max: 5 }],
	} satisfies BetterAuthPlugin;
}
