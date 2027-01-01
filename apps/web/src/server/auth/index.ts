import { env, waitUntil } from "cloudflare:workers";
import { namesNobody, parseAllowList } from "../../lib/sign-up-allow";
import { removeAudience } from "../audience";
import { createDb } from "../db";
import { mailer } from "../email";
import { removeMailboxes } from "../mailbox";
import {
	allowInvitationEmail,
	allowPasswordTry,
	allowSpentTriesEmail,
	authRateLimits,
} from "../rate-limit";
import { removeWebhooks } from "../webhooks";
import { countedByWhoSentIt } from "../workers-address";
import { withinBodyLimit } from "./body-limit";
import { createAuth } from "./config";

export const db = createDb(env.DB);

const baseURL = env.BETTER_AUTH_URL || undefined;

/** The canonical protected resource MCP access tokens are bound to, when the base URL is pinned. */
export const mcpResource = baseURL ? new URL("/mcp", baseURL).href : undefined;

const oidc =
	env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET
		? {
				issuer: env.OIDC_ISSUER,
				clientId: env.OIDC_CLIENT_ID,
				clientSecret: env.OIDC_CLIENT_SECRET,
			}
		: undefined;

const signUpAllow = parseAllowList(env.SIGN_UP_ALLOW);

/**
 * Whether new accounts are only for listed and invited addresses a provider proved
 * (`SIGN_UP_ALLOW`). A setting that is there but empty closes sign-up too.
 */
export const signUpClosed = signUpAllow !== null;

let kept: ReturnType<typeof buildAuth> | undefined;

/**
 * The Better Auth instance this isolate keeps, built on first use and kept once its setup has
 * finished. Better Auth starts resolving its context as soon as it is created, and the oauth-provider
 * plugin queries D1 while doing so (it seeds `oauth_resource`). workerd forbids I/O in global scope,
 * so building at module load logs an error on every cold start. It also settles a promise only in the
 * request that made it: kept any earlier, an instance whose request was cancelled during its setup
 * would fail every later one. Until one is ready, each caller gets its own.
 */
export function getAuth() {
	if (kept) return kept;
	const made = buildAuth();
	made.$context.then(
		() => {
			kept ??= made;
		},
		// Whoever uses it is told why its setup failed. The next caller tries again.
		() => {},
	);
	return made;
}

/**
 * Everything from outside reaches Better Auth through here, because its handler counts a request
 * first of all, before anything in it can step in.
 */
export async function handleAuthRequest(request: Request): Promise<Response> {
	const small = await withinBodyLimit(request);
	if (!small) {
		return Response.json({ message: "That request is too big." }, { status: 413 });
	}
	return getAuth().handler(await countedByWhoSentIt(small));
}

const PROVIDER_LOGOUT = "/api/auth/backchannel-logout/";

/**
 * Takes a POST for Better Auth. A provider waits only so long for the answer to a logout token, and
 * its giving up would cancel the request, leaving someone signed in to Mail after signing out there.
 * So a logout is seen through once it has arrived, and read first, while the sender is still there.
 */
export async function postToAuth(request: Request): Promise<Response> {
	if (!new URL(request.url).pathname.startsWith(PROVIDER_LOGOUT)) {
		return handleAuthRequest(request);
	}
	const arrived = new Request(request.url, {
		method: "POST",
		headers: request.headers,
		body: await request.arrayBuffer(),
	});
	const answer = handleAuthRequest(arrived);
	waitUntil(answer);
	return answer;
}

function buildAuth() {
	if (signUpAllow && signUpAllow.ignored > 0) {
		// Said once an isolate, and as a count: whoever wrote an entry that is neither an address
		// nor an `@domain` would otherwise believe its people can sign up. The entries may be
		// people's addresses, which the log does not keep.
		console.warn(
			`auth: SIGN_UP_ALLOW: ignored ${signUpAllow.ignored} of its entries, which let nobody in. Each must be an address or an @domain.`,
		);
	}
	if (signUpAllow && namesNobody(signUpAllow)) {
		// Also once an isolate: an emptied setting closes the server rather than opening it, which
		// whoever emptied it to open sign-up has to be told. To open it, remove the setting.
		console.warn(
			"auth: SIGN_UP_ALLOW is set and names nobody, so only invited addresses can make an account. Remove the setting to open sign-up.",
		);
	}
	return createAuth({
		signUpAllow,
		db,
		secret: env.BETTER_AUTH_SECRET,
		baseURL,
		mcpResource,
		// A deployed Worker answers over HTTPS. Local dev has no certificate.
		secureCookies: !baseURL && !import.meta.env.DEV,
		github:
			env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
				? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
				: undefined,
		oidc,
		mailer,
		runInBackground: waitUntil,
		rateLimitStorage: authRateLimits,
		allowPasswordTry,
		allowSpentTriesEmail,
		allowInvitationEmail,
		removeMailboxes,
		removeWebhooks,
		removeAudience,
		providers: {
			secrets: env,
			resendApi: env.RESEND_API_URL,
			afterKeySet: async (workspaceId) => {
				const [{ webhookForNewKey }, { appOrigin }] = await Promise.all([
					import("../resend-inbound"),
					import("../origin"),
				]);
				return webhookForNewKey(db, workspaceId, appOrigin());
			},
		},
	});
}

export const githubEnabled = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);

export const emailEnabled = Boolean(mailer);

/** What the sign-in page calls the OpenID Connect provider, if there is one. */
export const oidcProviderName = oidc ? env.OIDC_PROVIDER_NAME || "single sign-on" : null;
