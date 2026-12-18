import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import {
	createInsufficientScopeError,
	type DpopReplayStore,
	enforceDpopBinding,
	isDpopBindingError,
	parseAccessTokenAuthorization,
	verifyJwsAccessToken,
} from "better-auth/oauth2";
import type { JSONWebKeySet, JWTPayload } from "jose";

export interface ProtectedResourceOptions {
	/** The authorization server that signs the tokens. */
	issuer: string;
	/** This resource's URL. Tokens must be issued for it. */
	resource: string;
	/** Scopes every token must carry. */
	requiredScopes: readonly string[];
	/** Scopes a 401 tells the client to ask for. */
	challengeScopes: readonly string[];
	/** The issuer's public signing keys. */
	jwks: () => Promise<JSONWebKeySet>;
	dpopReplayStore: DpopReplayStore;
	/**
	 * Whether the person still allows this token's client. A token is a signed JWT that outlives
	 * its grant, so taking a grant back only works if every call asks. False answers as an invalid
	 * token, which sends the client to ask the person again.
	 */
	stillGranted: (claims: JWTPayload) => Promise<boolean>;
	/** The one sentence a 401 body gives, when the endpoint has more than one way in. */
	unauthorizedMessage?: string;
}

export type ProtectedHandler = (request: Request, claims: JWTPayload) => Promise<Response>;

/**
 * Lets through only requests with a valid access token for `resource`, and answers the rest with
 * the RFC 9728 challenge that MCP clients follow to start the OAuth flow.
 *
 * It checks what `requireMcpAuth` from `@better-auth/mcp` checks (signature, issuer, audience,
 * expiry, `azp`, scopes and DPoP binding) and answers the same way. Only the keys come from
 * elsewhere: `requireMcpAuth` fetches them from the issuer's JWKS URL, which is this Worker's own
 * hostname, and in production that fetch fails, so every request with a token threw. The
 * authorization server runs in this Worker, so the keys are read in-process instead.
 */
export function protectResource(
	options: ProtectedResourceOptions,
	handler: ProtectedHandler,
): (request: Request) => Promise<Response> {
	// Caches the keys per isolate, with the same expiry and rotation refetch as a JWKS URL.
	const jwksCacheKey = {};

	async function verify(request: Request): Promise<JWTPayload> {
		const authorization = parseAccessTokenAuthorization(request.headers.get("authorization"));
		if (!authorization?.token) throw unauthorized("missing authorization header");
		if (authorization.scheme === "Unknown") {
			throw unauthorized("authorization scheme must be Bearer or DPoP", "invalid_token");
		}

		let payload: JWTPayload;
		try {
			payload = await verifyJwsAccessToken(authorization.token, {
				jwksFetch: options.jwks,
				jwksCacheKey,
				verifyOptions: {
					issuer: options.issuer,
					audience: options.resource,
					requiredClaims: ["azp"],
				},
			});
		} catch (error) {
			// Since Better Auth 1.7.22 a token that was presented and failed is answered with
			// `error="invalid_token"` (RFC 6750 §3.1), which only a request with no token is spared.
			if (errorCode(error) === "ERR_JWT_EXPIRED")
				throw unauthorized("token expired", "invalid_token");
			if (isInvalidTokenError(error)) throw unauthorized("invalid access token", "invalid_token");
			throw error;
		}

		const granted = new Set(typeof payload.scope === "string" ? payload.scope.split(" ") : []);
		const missing = options.requiredScopes.filter((scope) => !granted.has(scope));
		if (missing.length > 0) throw createInsufficientScopeError(missing);

		try {
			await enforceDpopBinding({
				payload,
				authorization,
				proofJwt: request.headers.get("dpop"),
				method: request.method,
				url: request.url,
				replayStore: options.dpopReplayStore,
			});
		} catch (error) {
			if (isDpopBindingError(error)) throw unauthorized(error.message, error.code);
			throw error;
		}

		if (!(await options.stillGranted(payload)))
			// The same words as for a token that was never valid, so nothing outside says which it was.
			throw unauthorized("invalid access token", "invalid_token");
		return payload;
	}

	return async (request) => {
		let claims: JWTPayload;
		try {
			claims = await verify(request);
		} catch (error) {
			return challenge(error, options);
		}
		return handler(request, claims);
	};
}

/**
 * jose errors that mean the token is bad, as opposed to the keys being unavailable. Matched by
 * code rather than class, because the classes differ between copies of jose.
 */
const INVALID_TOKEN_ERRORS = new Set([
	"ERR_JWT_INVALID",
	"ERR_JWT_CLAIM_VALIDATION_FAILED",
	"ERR_JWS_INVALID",
	"ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
	"ERR_JWKS_NO_MATCHING_KEY",
	"ERR_JOSE_ALG_NOT_ALLOWED",
	"ERR_JOSE_NOT_SUPPORTED",
]);

function isInvalidTokenError(error: unknown): boolean {
	const code = errorCode(error);
	// jose reports a header it cannot decode as a TypeError.
	return code ? INVALID_TOKEN_ERRORS.has(code) : error instanceof TypeError;
}

function errorCode(error: unknown): string | undefined {
	if (!(error instanceof Error) || !("code" in error)) return undefined;
	return typeof error.code === "string" ? error.code : undefined;
}

function unauthorized(message: string, code?: string): APIError {
	return new APIError(
		"UNAUTHORIZED",
		code ? { message, error: code, error_description: message } : { message },
	);
}

/** Answers a failed check as a JSON-RPC error carrying the OAuth challenge, as MCP expects. */
function challenge(error: unknown, options: ProtectedResourceOptions): Response {
	if (error instanceof APIError && error.status === "FORBIDDEN") {
		return Response.json(
			{ jsonrpc: "2.0", error: { code: -32000, message: error.message }, id: null },
			{ status: 403, headers: { "www-authenticate": 'Bearer realm="Gateweave Mail"' } },
		);
	}
	const result = createResourceServerChallenge(error, options.resource, {
		challengeScopes: options.challengeScopes,
	});
	if (!result) throw error;
	return Response.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message: options.unauthorizedMessage ?? result.message },
			id: null,
		},
		{ status: result.statusCode, headers: result.headers },
	);
}
