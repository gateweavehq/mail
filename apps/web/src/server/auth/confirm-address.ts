import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	getSessionFromCtx,
} from "better-auth/api";
import { verifyJWT } from "better-auth/crypto";
import * as v from "valibot";
import { safeRedirect } from "../../lib/redirect";

// An address is confirmed by a press on our own page, never by opening a link, which mail scanners
// do too. See "Confirming an address" in docs/architecture.md.

/** Better Auth's endpoint, which its links name, and which confirms on a GET. */
const BETTER_AUTH_VERIFY = "/verify-email";

const CONFIRM = "/confirm-address";
const READ_LINK = "/confirm-address/link";

const INVALID_LINK = { code: "INVALID_TOKEN", message: "This link no longer works." };
const WRONG_PASSWORD = { code: "INVALID_PASSWORD", message: "That password is not right." };

/** The page for a token, which the fragment keeps out of the request the page makes. */
function confirmationPage(token: string, callbackURL: string | null | undefined): string {
	const back = safeRedirect(callbackURL);
	const query = back && back !== "/" ? `?callbackURL=${encodeURIComponent(back)}` : "";
	return `/verify-email${query}#${encodeURIComponent(token)}`;
}

/** The confirmation page's own link for Better Auth's generated one. */
export function confirmationLink(url: string): string {
	const generated = new URL(url);
	const token = generated.searchParams.get("token");
	if (generated.pathname !== `/api/auth${BETTER_AUTH_VERIFY}` || !token) {
		throw new Error("Better Auth's verification link changed shape");
	}
	return generated.origin + confirmationPage(token, generated.searchParams.get("callbackURL"));
}

const token = v.pipe(v.string(), v.maxCodePoints(4096));
const password = v.pipe(v.string(), v.maxCodePoints(1024));

/**
 * What Better Auth signs into the link of a new account. One that changes an address names the new
 * one in `updateTo`. Changing addresses is off, so no such link is sent, and none is taken here.
 */
const linkClaims = v.object({
	email: v.string(),
	userId: v.optional(v.string()),
	updateTo: v.optional(v.never()),
});

/** The account a link was sent for, while the link works and the account still has that address. */
async function accountOf(ctx: GenericEndpointContext, link: string) {
	const { internalAdapter, secret } = ctx.context;
	const claims = v.safeParse(linkClaims, await verifyJWT(link, secret));
	if (!claims.success) throw APIError.from("BAD_REQUEST", INVALID_LINK);
	const { email, userId } = claims.output;
	const user = userId
		? await internalAdapter.findUserById(userId)
		: (await internalAdapter.findUserByEmail(email))?.user;
	if (!user || user.email.toLowerCase() !== email.toLowerCase()) {
		throw APIError.from("BAD_REQUEST", INVALID_LINK);
	}
	return user;
}

async function passwordHashOf(ctx: GenericEndpointContext, userId: string) {
	const accounts = await ctx.context.internalAdapter.findAccounts(userId);
	return accounts.find(({ providerId }) => providerId === "credential")?.password;
}

export function confirmAddress() {
	return {
		id: "confirm-address",
		hooks: {
			before: [
				{
					// Links sent before the page existed, and anything else that asks Better Auth itself.
					matcher: ({ path }) => path === BETTER_AUTH_VERIFY,
					handler: createAuthMiddleware(async (ctx) => {
						const { token, callbackURL } = (ctx.query ?? {}) as Record<string, unknown>;
						throw ctx.redirect(
							confirmationPage(
								typeof token === "string" ? token : "",
								typeof callbackURL === "string" ? callbackURL : null,
							),
						);
					}),
				},
			],
		},
		endpoints: {
			/** What the page shows. It changes nothing, and answers only whoever holds the link. */
			readConfirmationLink: createAuthEndpoint(
				READ_LINK,
				{ method: "POST", body: v.object({ token }) },
				async (ctx) => {
					const user = await accountOf(ctx, ctx.body.token);
					const session = await getSessionFromCtx(ctx);
					return {
						email: user.email,
						confirmed: user.emailVerified,
						signedIn: session?.user.id === user.id,
						hasPassword: Boolean(await passwordHashOf(ctx, user.id)),
					};
				},
			),
			/**
			 * The press. It takes the link and either a session of that account or its password, and makes
			 * no session of its own: people sign in on the sign-in page.
			 */
			confirmAddress: createAuthEndpoint(
				CONFIRM,
				{ method: "POST", body: v.object({ token, password: v.optional(password) }) },
				async (ctx) => {
					const user = await accountOf(ctx, ctx.body.token);
					const session = await getSessionFromCtx(ctx);
					const signedIn = session?.user.id === user.id;
					if (!signedIn) {
						const hash = await passwordHashOf(ctx, user.id);
						const given = ctx.body.password;
						const right =
							Boolean(hash && given) &&
							(await ctx.context.password.verify({ hash: hash ?? "", password: given ?? "" }));
						if (!right) throw APIError.from("BAD_REQUEST", WRONG_PASSWORD);
					}
					if (!user.emailVerified) {
						await ctx.context.internalAdapter.updateUser(user.id, { emailVerified: true });
					}
					return { confirmed: true, signedIn };
				},
			),
		},
		// As many tries at a password as the sign-in form allows.
		rateLimit: [{ pathMatcher: (path) => path === CONFIRM, window: 10, max: 3 }],
	} satisfies BetterAuthPlugin;
}
