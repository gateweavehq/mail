import { createMcpHandler } from "@modelcontextprotocol/server";
import { APIError } from "better-auth/api";
import { createDpopReplayStore } from "better-auth/oauth2";
import type { JWTPayload } from "jose";
import { MAX_SEND_BODY } from "../../lib/outbox";
import {
	accessFor,
	agentOfRequest,
	type KeyGrantInfo,
	type NoAgent,
	noAgentAnswer,
} from "../agent-api/access";
import { db, getAuth, mcpResource } from "../auth";
import { mintOAuthAgentCredential } from "../auth/agent-credentials";
import { MCP_SCOPE } from "../auth/scopes";
import { type OAuthAgentStanding, oauthAgentStanding } from "./agent-standing";
import { protectResource } from "./protect";
import { createMailServer } from "./tools";

/**
 * Mail's MCP server at `/mcp`, for an agent with its key. It is a gateway like the agent's REST
 * routes, and every tool goes through the same functions they do, as the same key: the request's
 * own `Authorization` is what `currentCaller` reads. So a key reaches only the workspace it was
 * made for and the mailboxes it was given, and what it sends waits for a person as its policy has
 * it. Session cookies are never enough here: without a key the answer is 401, whatever comes with
 * it.
 */
export async function handleMcpRequest(request: Request): Promise<Response> {
	const key = bearerToken(request);
	if (key?.toLowerCase().startsWith("gwm_") && !key.startsWith("gwm_oauth_")) {
		const agent = await agentOfRequest(request);
		if (!("key" in agent)) return unauthorized(agent);
		const { key: pasted, userId, slug, ...grant } = agent;
		return serveAgent(request, pasted, userId, slug, grant);
	}
	if (!mcpResource) {
		return unauthorized({ hadKey: false });
	}
	oauthHandler ??= await protectOAuth();
	return oauthHandler(request);
}

function bearerToken(request: Request): string | null {
	return /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

function serveAgent(
	request: Request,
	key: string,
	userId: string,
	slug: string,
	grant: KeyGrantInfo,
): Promise<Response> {
	return mcpHandler.fetch(request, {
		authInfo: {
			token: key,
			// One id per agent, whichever credential it uses.
			clientId: `agent:${userId}`,
			scopes: [],
			extra: { slug, grant },
		},
	});
}

/** The one body sentence a 401 gives: both ways into Mail's MCP server. */
const WAYS_IN = "Sign in through your MCP client, or send an agent key as a bearer token.";

const standings = new WeakMap<JWTPayload, OAuthAgentStanding>();
let oauthHandler: ((request: Request) => Promise<Response>) | undefined;

async function protectOAuth() {
	const { baseURL, internalAdapter } = await getAuth().$context;
	if (!mcpResource) throw new Error("MCP OAuth needs a pinned BETTER_AUTH_URL");
	const resource = mcpResource;
	return protectResource(
		{
			issuer: baseURL,
			resource,
			requiredScopes: [MCP_SCOPE],
			challengeScopes: [MCP_SCOPE, "offline_access"],
			jwks: () => getAuth().api.getJwks(),
			dpopReplayStore: createDpopReplayStore(internalAdapter),
			unauthorizedMessage: WAYS_IN,
			stillGranted: async (claims) => {
				const checked = await oauthAgentStanding(db, claims, resource);
				if (checked.ok) {
					standings.set(claims, checked.agent);
					return true;
				}
				if (checked.forbidden) {
					throw new APIError("FORBIDDEN", { message: "That agent is paused or deleted." });
				}
				return false;
			},
		},
		async (request, claims) => {
			const agent = standings.get(claims);
			if (!agent) throw new Error("MCP OAuth standing missing after verification");
			// The rest of Mail still has one credential-carrying caller. This minted credential never
			// leaves the Worker and dies in minutes; the edge checks the OAuth grant on every call.
			const credential = await mintOAuthAgentCredential(agent.memberId, agent.consentId);
			const grant: KeyGrantInfo = { scope: "full", recipients: null };
			return mcpHandler.fetch(request, {
				authInfo: {
					token: credential,
					clientId: `agent:${agent.userId}`,
					scopes: [MCP_SCOPE],
					expiresAt: claims.exp,
					resource: new URL(resource),
					extra: { slug: agent.slug, grant },
				},
			});
		},
	);
}

const mcpHandler = createMcpHandler(
	({ authInfo }) => {
		const slug = authInfo?.extra?.slug;
		const grant = authInfo?.extra?.grant as KeyGrantInfo | undefined;
		// `handleMcpRequest` only lets a found key through, and always names its workspace.
		if (typeof slug !== "string" || !authInfo?.token || !grant) {
			throw new Error("MCP request without a verified key");
		}
		return createMailServer(accessFor(slug, authInfo.token, grant), grant);
	},
	// A message's files come in its call, in Base64; every tool's input bounds the rest.
	{ maxRequestBodySize: MAX_SEND_BODY },
);

/**
 * A JSON-RPC error, as an MCP client reads one, for a request without a working key, or with a
 * paused agent's.
 */
function unauthorized(why: NoAgent): Response {
	const { error, status, challenge } = noAgentAnswer(
		why,
		"Mail's MCP server takes an agent's key, as a bearer token. An owner or admin makes one in the workspace's settings, under Agents.",
	);
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32000, message: error }, id: null },
		{
			status,
			headers: {
				...(status === 401 ? { "WWW-Authenticate": challenge } : {}),
				"cache-control": "no-store",
			},
		},
	);
}
