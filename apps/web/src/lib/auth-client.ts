import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import type { BetterAuthClientPlugin } from "better-auth/client";
import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type { agentMembers } from "#/server/auth/agents";
import type { confirmAddress } from "#/server/auth/confirm-address";
import type { providerKeys } from "#/server/auth/provider-keys";

/** The agent members plugin's endpoints, typed from the server plugin (a type-only import). */
const agentMembersClient = () =>
	({
		id: "agent-members",
		$InferServerPlugin: {} as ReturnType<typeof agentMembers>,
	}) satisfies BetterAuthClientPlugin;

/** The provider keys plugin's endpoints, typed the same way. */
const providerKeysClient = () =>
	({
		id: "provider-keys",
		$InferServerPlugin: {} as ReturnType<typeof providerKeys>,
	}) satisfies BetterAuthClientPlugin;

/** The address confirmation plugin's endpoints, typed the same way. */
const confirmAddressClient = () =>
	({
		id: "confirm-address",
		$InferServerPlugin: {} as ReturnType<typeof confirmAddress>,
	}) satisfies BetterAuthClientPlugin;

/** What a page says when a request did not reach Mail, in the words of Mail's other requests. */
export const NOT_SENT = "That didn't reach the server. Try again.";

/**
 * The auth client's fetch. Better Auth answers a refusal as `{ error }`, and the pages wait for that,
 * but a request that never reached the server (offline, or a deploy) made the call throw: the page
 * stayed busy and said nothing. Such a request now comes back as an answer like the others. One the
 * page itself called off is still thrown, as it asked.
 */
export async function fetchOrAnswer(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	try {
		return await fetch(input, init);
	} catch (caught) {
		if (init?.signal?.aborted) throw caught;
		return Response.json({ code: "NOT_SENT", message: NOT_SENT }, { status: 503 });
	}
}

export const authClient = createAuthClient({
	fetchOptions: { customFetchImpl: fetchOrAnswer },
	plugins: [
		organizationClient(),
		oauthProviderClient(),
		agentMembersClient(),
		providerKeysClient(),
		confirmAddressClient(),
	],
});

/**
 * Whether this page is a step of an agent's authorization (an MCP client signing in). Such pages
 * carry the signed authorization request in their query, and Better Auth decides where to go next.
 */
export function inAuthorizationFlow(search: string): boolean {
	return new URLSearchParams(search).has("sig");
}
