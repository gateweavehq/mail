import { mcp } from "@better-auth/mcp";
import type { BetterAuthRateLimitOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { jwt, organization } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, eq, like } from "drizzle-orm";
import { invitationLink } from "../../lib/invitation-link";
import type { AllowList } from "../../lib/sign-up-allow";
import { slugProblem } from "../../lib/slug";
import type { Database } from "../db";
import { schema } from "../db";
import type { Mailer } from "../email/mailer";
import { invitationEmail, passwordResetEmail, verificationEmail } from "../email/templates";
import { tellOfChangedPassword, validName, validRename } from "./account-changes";
import { AGENT_EMAIL_DOMAIN, AGENT_ROLE, agentMembers, MAX_AGENTS_PER_WORKSPACE } from "./agents";
import { confirmAddress, confirmationLink } from "./confirm-address";
import { databaseAdapter } from "./database-adapter";
import { deleteAccount } from "./delete-account";
import { approverStillAdmin, findConsentId } from "./grants";
import { endLapsedInvitations, invitationStands } from "./invitation-sender";
import { mcpAgentConsent, mcpAgentReferenceOf } from "./mcp-agent-consent";
import { type OidcProvider, oidcDatabaseHooks, oidcSignIn } from "./oidc-sign-in";
import { passwordTries, tellOfSpentTries } from "./password-tries";
import { MAX_PEOPLE_PER_WORKSPACE, roomToInvite, roomToJoin } from "./people";
import { type ProviderSettings, providerKeys } from "./provider-keys";
import { passwordResetLink } from "./reset-link";
import { endOtherWaysIn } from "./reset-unconfirmed";
import { MCP_GRANT_SCOPES, MCP_SCOPE } from "./scopes";
import { mayMakeAccount, SIGN_UP_CLOSED } from "./sign-up";

export interface AuthConfig {
	db: Database;
	secret: string;
	baseURL?: string | undefined;
	/**
	 * Marks cookies `Secure` whatever the base URL says. Without a pinned `baseURL`, Better Auth
	 * decides from NODE_ENV, which a Worker never has, and leaves the attribute off.
	 */
	secureCookies?: boolean | undefined;
	github?: { clientId: string; clientSecret: string } | undefined;
	/** An OpenID Connect provider to offer on the sign-in page. */
	oidc?: OidcProvider | undefined;
	/**
	 * URL of the MCP endpoint. Turns Mail into an OAuth server that AI agents sign in to, with
	 * tokens bound to this URL. It must be canonical, so it needs a pinned `baseURL`.
	 */
	mcpResource?: string | undefined;
	/** Sends email. Without it, password reset is off and invitations are links to share. */
	mailer?: Mailer | undefined;
	/** Keeps work such as sending email going after the response, like `ctx.waitUntil`. */
	runInBackground?: ((work: Promise<unknown>) => void) | undefined;
	/** Where rate limits are counted. This isolate's memory without it. */
	rateLimitStorage?: BetterAuthRateLimitOptions["customStorage"];
	/** Whether someone signed in as this person may offer another password. Unlimited without it. */
	allowPasswordTry?: ((userId: string) => Promise<boolean>) | undefined;
	/** Whether this person may be emailed about those tries running out. Never without it. */
	allowSpentTriesEmail?: ((userId: string) => Promise<boolean>) | undefined;
	/**
	 * Whether this person may send one more invitation by email, counting it if so: at most
	 * `INVITATION_EMAILS_PER_DAY`, or `NEW_ACCOUNT_INVITATION_EMAILS` from a new account, kept outside the invitation rows, which a resend and a deleted
	 * workspace do not add to.
	 */
	allowInvitationEmail?: ((userId: string, accountMadeAt: Date) => Promise<boolean>) | undefined;
	/** Removes the mail of a deleted workspace's mailboxes. Left for the daily run without it. */
	removeMailboxes?: ((workspaceId: string, mailboxIds: string[]) => Promise<void>) | undefined;
	/** Removes a deleted workspace's webhooks. Each clears itself when it finds the workspace gone. */
	removeWebhooks?: ((workspaceId: string) => Promise<void>) | undefined;
	/** Removes a deleted workspace's audience: its templates. */
	removeAudience?: ((workspaceId: string) => Promise<void>) | undefined;
	/** What workspaces' provider keys need. Without `secrets`, none can be added. */
	providers?: ProviderSettings | undefined;
	/** Who may make an account (the `SIGN_UP_ALLOW` setting). Anyone without it. */
	signUpAllow?: AllowList | null | undefined;
}

/**
 * Builds the Better Auth instance. Kept free of `cloudflare:workers` imports so the Better Auth
 * CLI can load it to generate the database schema.
 *
 * Workspaces are Better Auth organizations: the plugin owns members, roles and invitations.
 */
export function createAuth(config: AuthConfig) {
	const { mailer } = config;
	const signUpAllow = config.signUpAllow ?? null;
	const oidcHooks = oidcDatabaseHooks(config.db);

	return betterAuth({
		secret: config.secret,
		baseURL: config.baseURL,
		database: databaseAdapter(config.db),
		telemetry: { enabled: false },
		// A reset link signs whoever holds it in, so the database keeps only its SHA-256: someone who
		// can read the verification table, or a backup of it, cannot use a link waiting there. The
		// other identifiers stay plain, as the codes they name are checked against their value.
		verification: {
			storeIdentifier: {
				default: "plain",
				overrides: { "reset-password:": "hashed" },
			},
		},
		// Where a sign-in through GitHub or the provider comes back to when it is refused and did
		// not say where itself, as a request the sign-in page did not make would not. Otherwise
		// that is Better Auth's own error page, which shows the words in the link it was given.
		onAPIError: { errorURL: "/login" },
		// Better Auth only turns its limiter on by itself when NODE_ENV is "production", which a
		// Worker never sets. Its built-in rules allow 3 sign-ins per 10 seconds per client. It
		// stays on in local dev too, so what works there works deployed.
		rateLimit: {
			enabled: true,
			...DEFAULT_AUTH_LIMIT,
			customRules: {
				// Each invitation can send an email, so admins get fewer than the default 100 per 10s.
				"/organization/invite-member": { window: 60, max: 20 },
				// Nobody needs more than a few new workspaces a minute.
				"/organization/create": { window: 60, max: 10 },
				// Someone holding a stolen cookie would otherwise have a way to guess at the password.
				"/change-password": { window: 60, max: 5 },
				// Nobody needs to change their name more than a few times a minute.
				"/update-user": { window: 60, max: 10 },
			},
			...(config.rateLimitStorage && { customStorage: config.rateLimitStorage }),
		},
		advanced: {
			// Each query is a trip to the database's one primary from wherever the Worker runs, about
			// 240 ms from Tokyo. This reads a session and its person in one.
			// A workspace's members in one look, past the library's 100: it counts the owners among them
			// when one leaves, is removed or changes their role.
			database: { joins: true, defaultFindManyLimit: MOST_MEMBERS },
			ipAddress: {
				// Cloudflare sets this to the address it saw. Clients can add to X-Forwarded-For,
				// and Better Auth puts every request whose address it cannot trust in one bucket.
				ipAddressHeaders: ["cf-connecting-ip"],
			},
			// Only the attribute: `useSecureCookies` would also rename the cookies to `__Secure-...`,
			// which signs everyone out.
			...(config.secureCookies && { defaultCookieAttributes: { secure: true } }),
			// Email goes out after the response. For password reset this also keeps the response
			// time the same whether or not the account exists.
			...(config.runInBackground && {
				backgroundTasks: { handler: config.runInBackground },
			}),
		},
		emailAndPassword: {
			enabled: true,
			// A reset is how someone takes an account back, so it ends every other session. That includes
			// the kind `docs/self-hosting.md` says to make by hand on a server with no email.
			revokeSessionsOnPasswordReset: true,
			...(mailer && {
				sendResetPassword: async ({ user, url }) => {
					await mailer.send({
						to: user.email,
						...passwordResetEmail({ url: passwordResetLink(url) }),
					});
				},
				// Without email no address is ever confirmed, so there this would say nothing.
				onPasswordReset: async ({ user }) => {
					if (!user.emailVerified) await endOtherWaysIn(config.db, user.id);
				},
			}),
		},
		socialProviders: config.github ? { github: config.github } : {},
		session: {
			additionalFields: {
				/** The provider's session this one came from, which its logout tokens name. */
				oidcSid: { type: "string", required: false, input: false, returned: false, index: true },
			},
		},
		databaseHooks: {
			user: {
				create: {
					// A picture is fetched by the browser of everyone in someone's workspaces, so whoever
					// chooses its address learns who is looking and from where. The form sends none.
					//
					// Every way Better Auth makes an account comes through here, so this is where a
					// server with a list refuses one: a password, GitHub, the provider, and whatever is
					// added later. Nothing has been written yet, so a refusal leaves nothing behind.
					// `emailVerified` is true here only when GitHub or the provider said so: the
					// sign-up form's is always false, so this refuses it too, should the hook on the
					// request below ever be passed by.
					before: async (user, context) => {
						const allowed = await mayMakeAccount(config.db, signUpAllow, {
							email: user.email,
							proved: user.emailVerified === true,
						});
						if (!allowed) throw APIError.from("FORBIDDEN", SIGN_UP_CLOSED);
						return context?.path === "/sign-up/email" ? { data: { image: null } } : undefined;
					},
				},
			},
			account: oidcHooks.account,
			session: { create: oidcHooks.session.create, delete: oidcHooks.session.delete },
		},
		disabledPaths: [
			// Returns every pending invitation to any member, ids included (see the hook below).
			// The app does not use it.
			"/organization/get-full-organization",
			// Names every agent to any member, and only owners and admins see those. The Members page
			// reads the people itself (`listPeople`).
			"/organization/list-members",
			// The JWT plugin's session-to-token exchange. Agents get tokens through OAuth instead.
			"/token",
			// The rest are offered to any session, and the app does not use them. A cookie may be stolen.
			// Takes a password away on a recent session alone, and deleting an account then asks for
			// none. Gateweave ID keeps it, and asks for the password there; see its passwordRemoval.
			"/unlink-account",
			// Say whether a password is right, faster than deleting an account lets anyone guess.
			"/verify-password",
			// An account keeps none of a provider's tokens, so these have nothing to give.
			"/get-access-token",
			"/refresh-token",
			"/account-info",
			"/list-accounts",
			// Hands over the tokens of someone's sessions.
			"/list-sessions",
			// Adds another way into the account, on a session alone. No page offers it, and signing in
			// links an account by itself where that is safe.
			"/link-social",
			// MCP clients register themselves, and no page manages what they registered or were granted.
			// Settings → Agents revokes a grant exactly, instead.
			"/oauth2/create-client",
			"/oauth2/get-client",
			"/oauth2/get-clients",
			"/oauth2/update-client",
			"/oauth2/delete-client",
			"/oauth2/client/rotate-keys",
			"/oauth2/client/rotate-secret",
			"/oauth2/get-consent",
			"/oauth2/get-consents",
			"/oauth2/update-consent",
			"/oauth2/delete-consent",
			// Mail's grant is OAuth-only (`offline_access` and `mail`), not an OpenID identity.
			"/.well-known/openid-configuration",
		],
		emailVerification: mailer && {
			sendVerificationEmail: async ({ user, url }) => {
				await mailer.send({
					to: user.email,
					...verificationEmail({ url: confirmationLink(url) }),
				});
			},
			sendOnSignUp: true,
			expiresIn: VERIFICATION_LIFETIME_SECONDS,
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				if (ctx.path === "/update-user") return { context: { body: validRename(ctx.body) } };
				if (ctx.path === "/sign-up/email") {
					// On a server with a list the form makes no account for anyone, listed or invited: a
					// typed address proves nothing (`mayMakeAccount`). Refused here, before Better Auth
					// reads what was sent or looks the address up, so that every request gets the one
					// answer and it says nothing about who has an account.
					if (signUpAllow) throw APIError.from("FORBIDDEN", SIGN_UP_CLOSED);
					return { context: { body: { name: validName(ctx.body?.name) } } };
				}
				// Whoever knew the old password may be why it is changing, and may be the one asking.
				if (ctx.path === "/change-password") {
					return { context: { body: { revokeOtherSessions: true } } };
				}
				// Before it looks for a pending one to this address, so that a lapsed one is not in the
				// way of someone who may invite. It ends only what can no longer be accepted.
				if (ctx.path === "/organization/invite-member") {
					const session = await getSessionFromCtx(ctx);
					const organizationId: unknown =
						ctx.body?.organizationId ?? session?.session.activeOrganizationId;
					if (session && typeof organizationId === "string") {
						await endLapsedInvitations(config.db, organizationId);
						// Here, as the plugin's own hook is passed by when an invitation is sent again. Only
						// for those who may invite: the plugin refuses the others, who learn nothing else.
						const role = await roleIn(config.db, organizationId, session.user.id);
						if (role !== null && canInvite(role)) {
							await roomToInvite(config.db, organizationId, String(ctx.body?.email ?? ""));
						}
					}
					return;
				}
				if (ctx.path !== "/organization/list-invitations") return;
				// Better Auth lets every member list invitations. Where accounts cannot verify their
				// email (a server without email), an invitation's id is enough to accept it with a
				// new account under the invited address, so only those who can invite see the ids.
				const session = await getSessionFromCtx(ctx);
				const organizationId: unknown =
					ctx.query?.organizationId ?? session?.session.activeOrganizationId;
				if (!session || typeof organizationId !== "string") return;
				const role = await roleIn(config.db, organizationId, session.user.id);
				if (role !== null && !canInvite(role)) {
					throw new APIError("FORBIDDEN", { message: "Only admins can see invitations" });
				}
			}),
			after: createAuthMiddleware(async (ctx) => {
				// Whoever was removed, left or lost the role sent invitations that no longer count.
				if (MEMBERSHIP_CHANGES.has(ctx.path)) {
					const organizationId: unknown =
						ctx.body?.organizationId ??
						(await getSessionFromCtx(ctx))?.session.activeOrganizationId;
					if (typeof organizationId === "string") {
						await endLapsedInvitations(config.db, organizationId);
					}
					return;
				}
				if (ctx.path !== "/change-password") return;
				await ctx.context.runInBackgroundOrAwait(
					tellOfChangedPassword(ctx.context.returned, mailer),
				);
			}),
		},
		plugins: [
			...(config.allowPasswordTry
				? [
						passwordTries(config.allowPasswordTry, (person) =>
							tellOfSpentTries(person, mailer, config.allowSpentTriesEmail),
						),
					]
				: []),
			organization({
				// Asked before one more is made. Being a member of others' workspaces does not count.
				organizationLimit: async (user) => {
					if ((await ownedWorkspaces(config.db, user.id)) < MAX_OWNED_WORKSPACES) return false;
					throw APIError.from("FORBIDDEN", TOO_MANY_WORKSPACES);
				},
				invitationExpiresIn: INVITATION_LIFETIME_SECONDS,
				// The plugin's limit, 100 unless set, counts agents as well, so people are counted apart
				// from them, when one is invited and when one joins (`people.ts`).
				membershipLimit: MOST_MEMBERS,
				// Proving the invited address is what makes an invitation safe to hold: without it,
				// anyone with the link can sign up under that address and join. Servers without
				// email cannot verify anyone, so there the list-invitations hook above guards the ids.
				requireEmailVerificationOnInvitation: Boolean(mailer),
				...(mailer && {
					sendInvitationEmail: async (
						{ id, email, organization, inviter, invitation },
						request,
					) => {
						// Invitations carry text the inviter chose to any address, from our domain. Only
						// people who proved they own their address send them, and only so many a day;
						// everyone else shares the link by hand, as before.
						if (!inviter.user.emailVerified) return;
						const origin = appOrigin(config.baseURL, request);
						if (!origin) return;
						// Counted here, as one goes out, so that nothing that skips it uses the allowance.
						if (
							config.allowInvitationEmail &&
							!(await config.allowInvitationEmail(
								inviter.user.id,
								new Date(inviter.user.createdAt),
							))
						) {
							console.warn("auth: invitation email skipped, daily limit reached");
							return;
						}
						await mailer.send({
							to: email,
							...invitationEmail({
								inviter: { name: inviter.user.name, email: inviter.user.email },
								workspace: organization.name,
								url: invitationLink(origin, id),
								expiresAt: new Date(invitation.expiresAt).getTime(),
							}),
						});
					},
				}),
				organizationHooks: {
					beforeCreateOrganization: async ({ organization }) => {
						assertDetails(organization);
						assertSlug(organization.slug ?? "");
					},
					beforeAcceptInvitation: async ({ invitation }) => {
						if (!(await invitationStands(config.db, invitation.id))) {
							throw APIError.from("BAD_REQUEST", INVITATION_LAPSED);
						}
						await roomToJoin(config.db, invitation.organizationId);
					},
					beforeUpdateOrganization: async ({ organization }) => {
						assertDetails(organization);
						if (organization.slug) assertSlug(organization.slug);
					},
					// The plugin deletes the members first, which the owner trigger would refuse. With the
					// workspace gone they follow by cascade, and the plugin finds nothing left to delete.
					// So do its mailboxes, whose mail is removed after: no more can arrive by then. Its
					// webhooks go too, with their secrets, and its audience, with its templates.
					beforeDeleteOrganization: async ({ organization }) => {
						const mailboxes = await config.db
							.select({ id: schema.mailbox.id })
							.from(schema.mailbox)
							.where(eq(schema.mailbox.organizationId, organization.id))
							.all();
						await config.db
							.delete(schema.organization)
							.where(eq(schema.organization.id, organization.id))
							.run();
						if (config.removeWebhooks) {
							const removing = config.removeWebhooks(organization.id);
							if (config.runInBackground) config.runInBackground(removing);
							else await removing;
						}
						if (config.removeAudience) {
							const removing = config.removeAudience(organization.id);
							if (config.runInBackground) config.runInBackground(removing);
							else await removing;
						}
						if (!config.removeMailboxes || mailboxes.length === 0) return;
						const removing = config.removeMailboxes(
							organization.id,
							mailboxes.map((one) => one.id),
						);
						if (config.runInBackground) config.runInBackground(removing);
						else await removing;
					},
				},
			}),
			deleteAccount({
				db: config.db,
				mailer,
			}),
			confirmAddress(),
			...(config.oidc ? oidcSignIn(config.db, config.oidc) : []),
			agentMembers({ db: config.db }),
			...(config.mcpResource
				? [
						mcpAgentConsent({ db: config.db, secret: config.secret, resource: config.mcpResource }),
						// Signs access tokens; the MCP endpoint verifies them against its JWKS. Sessions
						// are not turned into JWTs: tokens come only from the OAuth flow.
						jwt({ disableSettingJwtHeader: true }),
						mcp({
							resource: config.mcpResource,
							loginPage: "/login",
							consentPage: "/oauth/consent",
							postLogin: {
								page: "/oauth/consent",
								consentReferenceId: async ({ session }) => {
									const reference = mcpAgentReferenceOf(session);
									if (!reference) throw new Error("Choose the agent this client may become");
									return reference;
								},
								shouldRedirect: async ({ session, isContinuation }) =>
									!isContinuation || !mcpAgentReferenceOf(session),
							},
							scopes: MCP_GRANT_SCOPES,
							// The resource server checks the exact approval an access token was issued under,
							// not just whatever approval the same client has now.
							extensions: [
								{
									claims: {
										accessToken: async ({ user, client, scopes, referenceId }) =>
											mcpAccessTokenClaims({
												db: config.db,
												user,
												client,
												scopes,
												referenceId,
												resource: config.mcpResource,
											}),
									},
								},
							],
							// MCP clients register themselves. Anyone can register a client, so the
							// consent page names where the grant will go, and consent is never skipped.
							allowDynamicClientRegistration: true,
							allowUnauthenticatedClientRegistration: true,
							clientRegistrationDefaultScopes: MCP_GRANT_SCOPES,
							clientRegistrationDefaultApplicationType: "infer",
							// Public registration is deliberately tighter than the rest of OAuth.
							rateLimit: { register: { window: 60, max: 5 } },
						}),
					]
				: []),
			providerKeys({ db: config.db, settings: config.providers ?? {} }),
			// Must stay last: forwards Set-Cookie headers from server-side auth calls.
			tanstackStartCookies(),
		],
	});
}

const APPROVAL_ENDED = "Whoever approved this client is no longer an admin of the workspace.";

/**
 * Claims an MCP access token carries. The resource server checks the exact approval and agent the
 * token was issued under, never merely the user or client named in it. If that approval cannot be
 * found while issuing, issuance fails closed rather than making a token that cannot work.
 */
export async function mcpAccessTokenClaims({
	db,
	user,
	client,
	scopes,
	referenceId,
	resource,
}: {
	db: Database;
	user: { id: string } | null | undefined;
	client: { clientId: string };
	scopes: string[];
	referenceId: string | undefined;
	resource: string | undefined;
}): Promise<Record<string, string>> {
	if (!scopes.includes(MCP_SCOPE)) return {};
	if (!user || !referenceId) {
		throw new APIError("BAD_REQUEST", {
			message: "Mail access requires an approved agent",
		});
	}
	const consentId = await findConsentId(
		db,
		user.id,
		client.clientId,
		MCP_SCOPE,
		referenceId,
		resource,
	);
	if (!consentId) {
		throw new APIError("BAD_REQUEST", {
			message: "Mail access requires an approved agent",
		});
	}
	if (!(await approverStillAdmin(db, user.id, referenceId))) {
		throw new APIError("BAD_REQUEST", {
			error: "invalid_grant",
			error_description: APPROVAL_ENDED,
			message: APPROVAL_ENDED,
		});
	}
	const { agentPause, member, user: userTable } = schema;
	const agent = await db
		.select({ paused: agentPause.memberId })
		.from(member)
		.innerJoin(userTable, eq(member.userId, userTable.id))
		.leftJoin(agentPause, eq(agentPause.memberId, member.id))
		.where(
			and(
				eq(member.id, referenceId),
				eq(member.role, AGENT_ROLE),
				like(userTable.email, `%@${AGENT_EMAIL_DOMAIN}`),
			),
		)
		.get();
	if (!agent || agent.paused !== null) {
		throw new APIError("BAD_REQUEST", {
			error: "invalid_grant",
			error_description: "That agent is paused or deleted.",
			message: "That agent is paused or deleted.",
		});
	}
	return { consent_id: consentId, agent_member_id: referenceId };
}

export type Auth = ReturnType<typeof createAuth>;

/** What a client may send to an auth path that has no rule of its own: Better Auth's default. */
export const DEFAULT_AUTH_LIMIT = { window: 10, max: 100 };

export const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

/** How long an emailed verification link works. */
export const VERIFICATION_LIFETIME_SECONDS = 24 * 60 * 60;

/** How many invitation emails one person can send in a day. More invitations still work as links. */
export const INVITATION_EMAILS_PER_DAY = 100;

/** The same in an account's first day: enough to bring in a small team. */
export const NEW_ACCOUNT_INVITATION_EMAILS = 10;

/** Workspaces one person can own, far past what anybody runs. Those they have stay. */
export const MAX_OWNED_WORKSPACES = 20;

/** The longest workspace name, in characters: what a person's name takes. */
export const MAX_WORKSPACE_NAME = 100;

const INVITATION_LAPSED = {
	code: "INVITATION_LAPSED",
	message: "This invitation is no longer valid. Ask a workspace admin for a new one.",
};

/** The routes that can take someone's right to invite. An account's deletion takes its invitations. */
const MEMBERSHIP_CHANGES = new Set([
	"/organization/remove-member",
	"/organization/update-member-role",
	"/organization/leave",
]);

/** More members than a workspace can have, by one, so `roomToJoin` refuses before the plugin does. */
const MOST_MEMBERS = MAX_PEOPLE_PER_WORKSPACE + MAX_AGENTS_PER_WORKSPACE + 1;

/** Someone's role in a workspace, as stored, or null when they aren't in it. */
async function roleIn(
	db: Database,
	organizationId: string,
	userId: string,
): Promise<string | null> {
	const { member } = schema;
	const row = await db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
		.get();
	return row?.role ?? null;
}

/** Owners and admins can invite, matching Better Auth's default access control. */
function canInvite(role: string) {
	return role.split(",").some((r) => r.trim() === "owner" || r.trim() === "admin");
}

/** Where links in email point: the pinned base URL, or the host the request came to. */
function appOrigin(baseURL: string | undefined, request: Request | undefined) {
	if (baseURL) return new URL(baseURL).origin;
	return request ? new URL(request.url).origin : undefined;
}

const TOO_MANY_WORKSPACES = {
	code: "TOO_MANY_WORKSPACES",
	message: `You own ${MAX_OWNED_WORKSPACES} workspaces, the most one person can. Delete one to make another.`,
};

/** How many workspaces this person owns. */
async function ownedWorkspaces(db: Database, userId: string): Promise<number> {
	const { member } = schema;
	const roles = await db
		.select({ role: member.role })
		.from(member)
		.where(eq(member.userId, userId))
		.all();
	return roles.filter(({ role }) => role.split(",").some((r) => r.trim() === "owner")).length;
}

/** A workspace has a short name and nothing else to fill: Mail shows no logo and keeps no metadata. */
function assertDetails({
	name,
	logo,
	metadata,
}: {
	name?: string | undefined;
	logo?: string | null | undefined;
	metadata?: unknown;
}) {
	if (name !== undefined && Array.from(name).length > MAX_WORKSPACE_NAME) {
		throw new APIError("BAD_REQUEST", {
			message: `A workspace name takes ${MAX_WORKSPACE_NAME} characters at most.`,
		});
	}
	if (logo || (metadata && Object.keys(metadata).length > 0)) {
		throw new APIError("BAD_REQUEST", { message: "A workspace takes no logo or metadata." });
	}
}

/** Workspace slugs are URL segments, so they must not collide with app routes. */
function assertSlug(slug: string) {
	const problem = slugProblem(slug);
	if (problem) throw new APIError("BAD_REQUEST", { message: problem });
}
