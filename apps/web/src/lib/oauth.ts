import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";

export interface ConsentRequest {
	/** The app asking for access, as it named itself when it registered. */
	clientName: string;
	clientHost: string | null;
	viewer: { email: string } | null;
}

/** What the consent page shows. Null when the client does not exist or was disabled. */
export const getConsentRequest = createServerFn({ method: "GET" })
	.validator(
		z.object({
			clientId: z.string().min(1).max(256),
		}),
	)
	.handler(async ({ data: { clientId } }): Promise<ConsentRequest | null> => {
		const { getAuth } = await import("#/server/auth");
		const auth = getAuth();
		const headers = getRequestHeaders();
		const session = await auth.api.getSession({ headers });
		if (!session) return { clientName: "", clientHost: null, viewer: null };
		try {
			const client = await auth.api.getOAuthClientPublic({
				query: { client_id: clientId },
				headers,
			});
			const identifier = URL.parse(client.client_id);
			return {
				clientName: client.client_name?.trim() || "An unnamed app",
				clientHost: identifier?.protocol === "https:" ? identifier.host : null,
				viewer: { email: session.user.email },
			};
		} catch {
			return null;
		}
	});

/**
 * Where the redirect goes: its host when it has one, or the URI itself for a custom scheme
 * without a host (`com.example.app:/cb`), so the page never calls an unseen destination "the app".
 */
export function redirectHost(redirectUri: string | null | undefined): string {
	if (!redirectUri) return "the app";
	try {
		return new URL(redirectUri).host || redirectUri;
	} catch {
		return redirectUri;
	}
}
