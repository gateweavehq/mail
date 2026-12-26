import { env } from "cloudflare:workers";
import { and, eq, like } from "drizzle-orm";
import * as v from "valibot";
import { zodObject } from "../../lib/zod-words";
import type { Database } from "../db";
import { schema } from "../db";
import { AGENT_EMAIL_DOMAIN, AGENT_ROLE, type AgentByKey, findAgentByKey } from "./agents";

/**
 * A request-internal credential for an OAuth-approved agent. It is never issued to a client and
 * never stored: the MCP edge mints it after verifying the OAuth token, so the existing mailbox
 * routes still see one bearer credential that decides independently of cookies.
 */
export const OAUTH_AGENT_CREDENTIAL_PREFIX = "gwm_oauth_";
export const OAUTH_AGENT_CREDENTIAL_TTL_MS = 5 * 60 * 1000;

/** Exported for the parity test (page-parity.test.ts), not for other modules. */
export const payloadSchema = zodObject({
	v: v.literal(1),
	/** The agent membership. */
	m: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
	/** The exact OAuth consent this credential descends from. */
	c: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(256)),
	/** Expiry, milliseconds since the epoch. */
	e: v.pipe(v.number(), v.safeInteger(), v.gtValue(0)),
});

type CredentialPayload = v.InferOutput<typeof payloadSchema>;

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function unbase64url(value: string): Uint8Array | null {
	try {
		const padded = value.replaceAll("-", "+").replaceAll("_", "/");
		const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
		return Uint8Array.from(binary, (character) => character.charCodeAt(0));
	} catch {
		return null;
	}
}

async function sign(value: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
	return base64url(new Uint8Array(signature));
}

function sameText(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let different = 0;
	for (let index = 0; index < a.length; index += 1) {
		different |= a.charCodeAt(index) ^ b.charCodeAt(index);
	}
	return different === 0;
}

/** Mints the short-lived credential the MCP edge passes only through server code. */
export async function mintOAuthAgentCredential(
	memberId: string,
	consentId: string,
): Promise<string> {
	const payload: CredentialPayload = {
		v: 1,
		m: memberId,
		c: consentId,
		e: Date.now() + OAUTH_AGENT_CREDENTIAL_TTL_MS,
	};
	const encoded = base64url(new TextEncoder().encode(JSON.stringify(payload)));
	return `${OAUTH_AGENT_CREDENTIAL_PREFIX}${encoded}.${await sign(encoded, env.BETTER_AUTH_SECRET)}`;
}

/** Reads a request-internal OAuth agent credential, or null when it is missing, wrong or expired. */
export async function readOAuthAgentCredential(token: string): Promise<CredentialPayload | null> {
	if (!token.startsWith(OAUTH_AGENT_CREDENTIAL_PREFIX)) return null;
	const body = token.slice(OAUTH_AGENT_CREDENTIAL_PREFIX.length);
	const split = body.lastIndexOf(".");
	if (split < 1) return null;
	const encoded = body.slice(0, split);
	const signature = body.slice(split + 1);
	const expected = await sign(encoded, env.BETTER_AUTH_SECRET);
	if (!sameText(signature, expected)) return null;
	const bytes = unbase64url(encoded);
	if (!bytes) return null;
	try {
		const parsed = v.safeParse(payloadSchema, JSON.parse(new TextDecoder().decode(bytes)));
		if (!parsed.success || parsed.output.e <= Date.now()) return null;
		return parsed.output;
	} catch {
		return null;
	}
}

/** The agent a request-internal OAuth credential belongs to, while that agent is still present. */
async function findAgentByOAuthCredential(
	db: Database,
	payload: CredentialPayload,
): Promise<AgentByKey | { paused: true } | null> {
	const { agentPause, member, organization, user } = schema;
	const row = await db
		.select({
			userId: member.userId,
			workspaceId: member.organizationId,
			slug: organization.slug,
			paused: agentPause.memberId,
		})
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		.innerJoin(organization, eq(organization.id, member.organizationId))
		.leftJoin(agentPause, eq(agentPause.memberId, member.id))
		.where(
			and(
				eq(member.id, payload.m),
				eq(member.role, AGENT_ROLE),
				like(user.email, `%@${AGENT_EMAIL_DOMAIN}`),
			),
		)
		.get();
	if (!row) return null;
	if (row.paused !== null) return { paused: true };
	return {
		// Not a key row: webhook lineage is the exact OAuth consent this credential descends from.
		keyId: `oauth:${payload.c}`,
		userId: row.userId,
		workspaceId: row.workspaceId,
		slug: row.slug,
		scope: "full",
		recipients: null,
	};
}

/**
 * Resolves the one bearer credential Mail's own routes may carry: a pasted agent key, or the
 * request-internal credential minted from an already verified MCP OAuth token.
 */
export async function findAgentByCredential(
	db: Database,
	credential: string,
): Promise<AgentByKey | { paused: true } | { expired: true } | null> {
	const oauth = await readOAuthAgentCredential(credential);
	if (oauth) return findAgentByOAuthCredential(db, oauth);
	return findAgentByKey(db, credential);
}
