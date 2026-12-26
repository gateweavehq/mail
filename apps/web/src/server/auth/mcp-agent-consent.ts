import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	getSessionFromCtx,
	sessionMiddleware,
} from "better-auth/api";
import { makeSignature } from "better-auth/crypto";
import { and, count, eq, sql } from "drizzle-orm";
import * as v from "valibot";
import {
	MAX_AGENT_NAME,
	MAX_AGENT_SEND_PER_DAY,
	MAX_CHOSEN_MAILBOXES,
} from "../../lib/agent-policy";
import { isAdminRole } from "../../lib/roles";
import { exactly, integer, list, record, text, yesNo } from "../../lib/zod-words";
import { noteAgent } from "../agent-log";
import type { Database } from "../db";
import { schema } from "../db";
import { toRole } from "../workspaces";
import { AGENT_EMAIL_DOMAIN, AGENT_ROLE, MAX_AGENTS_PER_WORKSPACE } from "./agents";
import { MCP_GRANT_SCOPES, MCP_SCOPE } from "./scopes";

/** The signed authorization query's pending-agent binding. It is signed with the rest of it. */
export const MCP_AGENT_PARAM = "mail_agent";
export const MCP_AGENT_SESSION_FIELD = "mailAgentMemberId";
export const MCP_AGENT_SETUP_TTL_MS = 10 * 60 * 1000;

const SIGNED_NAMES_PARAM = "ba_param";
const SIGNATURE_PARAM = "sig";
const SETUP_IDENTIFIER_PREFIX = "mcp-agent-setup:";

// Each answers as the zod schema before it did, since better-call sends the words of every issue
// to the page (agent-auth-parity.test.ts).
const id = text({ min: 1, max: 64 });
const chosenMailbox = record({ id, send: yesNo() });
const oauthQuery = text({ min: 1, max: 16_384 });

/** Exported for the parity test (agent-auth-parity.test.ts), not for other modules. */
export const pendingSetupSchema = record({
	version: exactly(1),
	id,
	agentUserId: id,
	memberId: id,
	organizationId: id,
	createdBy: id,
	name: text({ min: 1, max: MAX_AGENT_NAME }),
	mailboxes: list(chosenMailbox, { max: MAX_CHOSEN_MAILBOXES }),
	sendPerDay: integer({ min: 0, max: MAX_AGENT_SEND_PER_DAY }),
	approvalRequired: yesNo(),
	expiresAt: integer({ positive: true }),
});

export type PendingAgentSetup = v.InferOutput<typeof pendingSetupSchema>;

export const SetupAsked = record({ oauth_query: oauthQuery });
export const SetupChosen = record({
	organizationId: id,
	name: text({ trim: true, min: 1, max: MAX_AGENT_NAME }),
	mailboxes: list(chosenMailbox, { max: MAX_CHOSEN_MAILBOXES }),
	sendPerDay: integer({ min: 0, max: MAX_AGENT_SEND_PER_DAY }),
	approvalRequired: yesNo(),
	oauth_query: oauthQuery,
});

function canonicalize(params: URLSearchParams): URLSearchParams {
	const canonical = new URLSearchParams();
	const entries = [...params.entries()].sort(([keyA, valueA], [keyB, valueB]) => {
		if (keyA < keyB) return -1;
		if (keyA > keyB) return 1;
		if (valueA < valueB) return -1;
		if (valueA > valueB) return 1;
		return 0;
	});
	for (const [key, value] of entries) canonical.append(key, value);
	return canonical;
}

/** Better Auth signs every parameter left in the query, including its own `ba_param` list. */
async function signatureOf(params: URLSearchParams, secret: string): Promise<string> {
	return makeSignature(canonicalize(params).toString(), secret);
}

async function validSignedQuery(oauthQuery: string, secret: string): Promise<boolean> {
	return verifyOAuthQueryParams(oauthQuery, secret);
}

function setSignedParameterNames(params: URLSearchParams) {
	params.delete(SIGNED_NAMES_PARAM);
	const names = [...new Set([...params.keys(), SIGNED_NAMES_PARAM])].sort();
	for (const name of names) params.append(SIGNED_NAMES_PARAM, name);
}

/** Adds the pending setup to an authorization query and signs the result again. */
async function bindSetupToSignedQuery(
	oauthQuery: string,
	setupId: string,
	secret: string,
): Promise<string> {
	if (!(await validSignedQuery(oauthQuery, secret))) {
		throw new APIError("BAD_REQUEST", { message: "The authorization request is no longer valid" });
	}
	const params = new URLSearchParams(oauthQuery);
	params.delete(SIGNATURE_PARAM);
	params.delete(SIGNED_NAMES_PARAM);
	params.set(MCP_AGENT_PARAM, setupId);
	setSignedParameterNames(params);
	params.set(SIGNATURE_PARAM, await signatureOf(params, secret));
	return params.toString();
}

function scopesOf(params: URLSearchParams): string[] {
	return (params.get("scope") ?? "").split(/\s+/).filter(Boolean);
}

/** Exactly the scopes Mail can grant, with `mail` among them. */
function forMailScopes(params: URLSearchParams): boolean {
	const scopes = scopesOf(params);
	return scopes.includes(MCP_SCOPE) && scopes.every((scope) => MCP_GRANT_SCOPES.includes(scope));
}

function forResource(params: URLSearchParams, resource: string): boolean {
	// One exact audience: a second resource would make the approval mean more than this Mail.
	const resources = params.getAll("resource").filter(Boolean);
	return resources.length === 1 && resources[0] === resource;
}

/** The setup id in this signed authorization query, or null when the query has none yet. */
export async function signedAgentSetup(
	oauthQuery: unknown,
	secret: string,
	resource?: string,
): Promise<{ params: URLSearchParams; setupId: string } | null> {
	if (typeof oauthQuery !== "string" || !oauthQuery) return null;
	const params = new URLSearchParams(oauthQuery);
	if (!forMailScopes(params)) return null;
	if (resource && !forResource(params, resource)) return null;
	if (!(await validSignedQuery(oauthQuery, secret))) {
		throw new APIError("BAD_REQUEST", { message: "The authorization request is no longer valid" });
	}
	const ids = params.getAll(MCP_AGENT_PARAM);
	if (ids.length === 0) return null;
	if (ids.length !== 1 || !ids[0]) {
		throw new APIError("BAD_REQUEST", { message: "Choose the agent this client may become" });
	}
	return { params, setupId: ids[0] };
}

/** Reads an unexpired pending setup made by this person. Anything missing or malformed fails closed. */
export async function readPendingSetup(
	db: Database,
	setupId: string,
	createdBy: string,
): Promise<PendingAgentSetup | null> {
	const row = await db
		.select()
		.from(schema.verification)
		.where(eq(schema.verification.identifier, `${SETUP_IDENTIFIER_PREFIX}${setupId}`))
		.get();
	if (!row || row.expiresAt.getTime() <= Date.now()) return null;
	try {
		const parsed = v.safeParse(pendingSetupSchema, JSON.parse(row.value));
		if (!parsed.success) return null;
		const setup = parsed.output;
		return setup.id === setupId && setup.createdBy === createdBy ? setup : null;
	} catch {
		return null;
	}
}

async function assertAdmin(db: Database, userId: string, organizationId: string) {
	const row = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, organizationId), eq(schema.member.userId, userId)))
		.get();
	if (!row || !isAdminRole(toRole(row.role))) {
		throw new APIError("FORBIDDEN", { message: "Only workspace admins can connect an agent" });
	}
}

/** These mailboxes as one bound value: D1 takes at most 100 to a query, and 500 can be chosen. */
function isOneOf(ids: readonly string[]) {
	return sql`${schema.mailbox.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
}

async function validMailboxes(
	db: Database,
	organizationId: string,
	chosen: readonly { id: string; send: boolean }[],
) {
	const ids = [...new Set(chosen.map((mailbox) => mailbox.id))];
	if (ids.length !== chosen.length) {
		throw new APIError("BAD_REQUEST", { message: "Choose each mailbox only once" });
	}
	if (ids.length === 0) return;
	const found = await db
		.select({ id: schema.mailbox.id })
		.from(schema.mailbox)
		.where(and(eq(schema.mailbox.organizationId, organizationId), isOneOf(ids)))
		.all();
	if (found.length !== ids.length) {
		throw new APIError("NOT_FOUND", { message: "Mailbox not found" });
	}
}

async function roomForAgent(db: Database, organizationId: string) {
	const existing = await db
		.select({ n: count() })
		.from(schema.member)
		.where(
			and(eq(schema.member.organizationId, organizationId), eq(schema.member.role, AGENT_ROLE)),
		)
		.get();
	if ((existing?.n ?? 0) >= MAX_AGENTS_PER_WORKSPACE) {
		throw new APIError("BAD_REQUEST", {
			message: `A workspace can have ${MAX_AGENTS_PER_WORKSPACE} agents`,
		});
	}
}

/** A pending setup with the workspace and mailbox names the consent page shows. */
async function setupView(db: Database, setup: PendingAgentSetup) {
	const workspace = await db
		.select({ name: schema.organization.name, slug: schema.organization.slug })
		.from(schema.organization)
		.where(eq(schema.organization.id, setup.organizationId))
		.get();
	const ids = setup.mailboxes.map((mailbox) => mailbox.id);
	const mailboxes = ids.length
		? await db
				.select({ id: schema.mailbox.id, name: schema.mailbox.name })
				.from(schema.mailbox)
				.where(and(eq(schema.mailbox.organizationId, setup.organizationId), isOneOf(ids)))
				.all()
		: [];
	const names = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox.name]));
	return {
		...setup,
		workspace: workspace
			? { id: setup.organizationId, name: workspace.name, slug: workspace.slug }
			: null,
		mailboxes: setup.mailboxes.map((mailbox) => ({
			...mailbox,
			name: names.get(mailbox.id) ?? "A mailbox that was removed",
			...(!names.has(mailbox.id) && { removed: true }),
		})),
	};
}

/**
 * Creates the approved agent exactly once, with its policy and mailbox grants. The member id was
 * pinned when the pending setup was written, so the OAuth consent can reference exactly this row.
 */
export async function createAgentFromSetup(db: Database, setup: PendingAgentSetup): Promise<void> {
	const existing = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(eq(schema.member.id, setup.memberId))
		.get();
	if (existing) return;
	await assertAdmin(db, setup.createdBy, setup.organizationId);
	await validMailboxes(db, setup.organizationId, setup.mailboxes);
	await roomForAgent(db, setup.organizationId);
	const now = new Date();
	const rows = [
		db
			.insert(schema.user)
			.values({
				id: setup.agentUserId,
				name: setup.name,
				email: `${setup.agentUserId}@${AGENT_EMAIL_DOMAIN}`,
				emailVerified: false,
				image: null,
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing(),
		db
			.insert(schema.member)
			.values({
				id: setup.memberId,
				organizationId: setup.organizationId,
				userId: setup.agentUserId,
				role: AGENT_ROLE,
				createdAt: now,
			})
			.onConflictDoNothing(),
		db
			.insert(schema.agentPolicy)
			.values({
				memberId: setup.memberId,
				sendPerDay: setup.sendPerDay,
				allowed: "[]",
				approval: setup.approvalRequired ? "always" : "never",
				anyRecipient: false,
				webhookHosts: "[]",
				webhookHostsSeeded: true,
				updatedBy: setup.createdBy,
				updatedAt: now,
			})
			.onConflictDoNothing(),
		...setup.mailboxes.map((mailbox) =>
			db
				.insert(schema.mailboxAccess)
				.values({
					mailboxId: mailbox.id,
					memberId: setup.memberId,
					grantedBy: setup.createdBy,
					send: mailbox.send,
				})
				.onConflictDoNothing(),
		),
	];
	const [first, ...rest] = rows;
	if (first) await db.batch([first, ...rest]);
	const note = {
		workspaceId: setup.organizationId,
		agentMemberId: setup.memberId,
		by: { userId: setup.createdBy },
	};
	await noteAgent(
		db,
		{ ...note, action: "agent.made", detail: setup.name },
		...setup.mailboxes.map((mailbox) => ({
			...note,
			action: "access.changed" as const,
			mailboxId: mailbox.id,
			detail: mailbox.send ? "may read and send" : "may read it",
		})),
	);
}

/**
 * OAuth consent that creates the agent it approves. The setup travels only in the signed query;
 * approval lends its member id only to the request-local session object from which Better Auth
 * calculates the consent reference; once consent is accepted, the after hook creates exactly that
 * agent. The signed-in person's own access is never lent.
 */
export function mcpAgentConsent({
	db,
	secret,
	resource,
}: {
	db: Database;
	secret: string;
	resource: string;
}) {
	return {
		id: "mcp-agent-consent",
		endpoints: {
			agentSetupOptions: createAuthEndpoint(
				"/oauth2/agent-setup-options",
				{
					method: "POST",
					body: SetupAsked,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const params = new URLSearchParams(ctx.body.oauth_query);
					if (!forMailScopes(params) || !forResource(params, resource)) {
						throw new APIError("BAD_REQUEST", { message: "This request is not for Mail access" });
					}
					if (!(await validSignedQuery(ctx.body.oauth_query, secret))) {
						throw new APIError("BAD_REQUEST", {
							message: "The authorization request is no longer valid",
						});
					}
					const userId = ctx.context.session.user.id;
					const memberships = await db
						.select({
							organizationId: schema.organization.id,
							slug: schema.organization.slug,
							name: schema.organization.name,
							role: schema.member.role,
						})
						.from(schema.member)
						.innerJoin(
							schema.organization,
							eq(schema.organization.id, schema.member.organizationId),
						)
						.where(eq(schema.member.userId, userId))
						.all();
					const admin = memberships.filter((membership) => isAdminRole(toRole(membership.role)));
					const workspaceIds = admin.map((membership) => membership.organizationId);
					const mailboxes = workspaceIds.length
						? await db
								.select({
									id: schema.mailbox.id,
									organizationId: schema.mailbox.organizationId,
									name: schema.mailbox.name,
								})
								.from(schema.mailbox)
								// One bound value: D1 takes at most 100, and a person can run more workspaces.
								.where(
									sql`${schema.mailbox.organizationId} IN (SELECT value FROM json_each(${JSON.stringify(workspaceIds)}))`,
								)
								.all()
						: [];
					return ctx.json({
						workspaces: admin.map((workspace) => ({
							id: workspace.organizationId,
							slug: workspace.slug,
							name: workspace.name,
							mailboxes: mailboxes
								.filter((mailbox) => mailbox.organizationId === workspace.organizationId)
								.map(({ id, name }) => ({ id, name })),
						})),
					});
				},
			),
			chooseAgentSetup: createAuthEndpoint(
				"/oauth2/choose-agent-setup",
				{
					method: "POST",
					body: SetupChosen,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const params = new URLSearchParams(ctx.body.oauth_query);
					if (!forMailScopes(params) || !forResource(params, resource)) {
						throw new APIError("BAD_REQUEST", { message: "This request is not for Mail access" });
					}
					if (!(await validSignedQuery(ctx.body.oauth_query, secret))) {
						throw new APIError("BAD_REQUEST", {
							message: "The authorization request is no longer valid",
						});
					}
					const userId = ctx.context.session.user.id;
					await assertAdmin(db, userId, ctx.body.organizationId);
					await validMailboxes(db, ctx.body.organizationId, ctx.body.mailboxes);
					await roomForAgent(db, ctx.body.organizationId);
					const now = new Date();
					const expiresAt = now.getTime() + MCP_AGENT_SETUP_TTL_MS;
					const setup: PendingAgentSetup = {
						version: 1,
						id: crypto.randomUUID(),
						agentUserId: crypto.randomUUID(),
						memberId: crypto.randomUUID(),
						organizationId: ctx.body.organizationId,
						createdBy: userId,
						name: ctx.body.name,
						mailboxes: ctx.body.mailboxes,
						sendPerDay: ctx.body.sendPerDay,
						approvalRequired: ctx.body.approvalRequired,
						expiresAt,
					};
					await db
						.insert(schema.verification)
						.values({
							id: crypto.randomUUID(),
							identifier: `${SETUP_IDENTIFIER_PREFIX}${setup.id}`,
							value: JSON.stringify(setup),
							expiresAt: new Date(expiresAt),
							createdAt: now,
							updatedAt: now,
						})
						.run();
					return ctx.json({
						setup: await setupView(db, setup),
						expiresAt,
						oauthQuery: await bindSetupToSignedQuery(ctx.body.oauth_query, setup.id, secret),
					});
				},
			),
			agentSetup: createAuthEndpoint(
				"/oauth2/agent-setup",
				{
					method: "POST",
					body: SetupAsked,
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const signed = await signedAgentSetup(ctx.body.oauth_query, secret, resource);
					if (!signed) throw new APIError("BAD_REQUEST", { message: "Choose the agent first" });
					const setup = await readPendingSetup(db, signed.setupId, ctx.context.session.user.id);
					if (!setup) {
						throw new APIError("BAD_REQUEST", {
							message: "This agent setup expired. Start the sign-in again.",
						});
					}
					return ctx.json({ setup: await setupView(db, setup), expiresAt: setup.expiresAt });
				},
			),
		},
		hooks: {
			before: [
				{
					matcher: (ctx) => ctx.path === "/oauth2/continue" || ctx.path === "/oauth2/consent",
					handler: createAuthMiddleware(async (ctx) => {
						if (ctx.path === "/oauth2/consent" && ctx.body?.accept !== true) return;
						const signed = await signedAgentSetup(ctx.body?.oauth_query, secret, resource);
						if (!signed) return;
						const session = await getSessionFromCtx(ctx);
						if (!session) throw new APIError("UNAUTHORIZED", { message: "Sign in again" });
						const setup = await readPendingSetup(db, signed.setupId, session.user.id);
						if (!setup) {
							throw new APIError("BAD_REQUEST", {
								message: "This agent setup expired. Start the sign-in again.",
							});
						}
						(session.session as Record<string, unknown>)[MCP_AGENT_SESSION_FIELD] = setup.memberId;
					}),
				},
			],
			after: [
				{
					matcher: (ctx) => ctx.path === "/oauth2/consent",
					handler: createAuthMiddleware(async (ctx) => {
						if (ctx.body?.accept !== true) return;
						const returned = ctx.context.returned as { url?: unknown } | undefined;
						if (!returned || typeof returned.url !== "string") return;
						const signed = await signedAgentSetup(ctx.body?.oauth_query, secret, resource);
						if (!signed) return;
						const session = await getSessionFromCtx(ctx);
						if (!session) return;
						const setup = await readPendingSetup(db, signed.setupId, session.user.id);
						if (setup) await createAgentFromSetup(db, setup);
					}),
				},
			],
		},
		rateLimit: [
			{ pathMatcher: (path) => path === "/oauth2/choose-agent-setup", window: 60, max: 10 },
		],
	} satisfies BetterAuthPlugin;
}

/** The request-local agent member this consent is pinned to, if the hook pinned one. */
export function mcpAgentReferenceOf(session: unknown): string | undefined {
	const record = session as
		| { [MCP_AGENT_SESSION_FIELD]?: unknown; session?: Record<string, unknown> }
		| undefined;
	const value = record?.[MCP_AGENT_SESSION_FIELD] ?? record?.session?.[MCP_AGENT_SESSION_FIELD];
	return typeof value === "string" && value ? value : undefined;
}
