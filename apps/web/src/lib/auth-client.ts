import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import type { BetterAuthClientPlugin } from "better-auth/client";
import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type { agentMembers } from "#/server/auth/agents";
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

export const authClient = createAuthClient({
	plugins: [
		organizationClient(),
		oauthProviderClient(),
		agentMembersClient(),
		providerKeysClient(),
	],
});

/**
 * Whether this page is a step of an agent's authorization (an MCP client signing in). Such pages
 * carry the signed authorization request in their query, and Better Auth decides where to go next.
 */
export function inAuthorizationFlow(search: string): boolean {
	return new URLSearchParams(search).has("sig");
}
