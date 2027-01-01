import { getRequestHeaders } from "@tanstack/react-start/server";
import { db, getAuth } from "./auth";
import { findAgentByCredential, OAUTH_AGENT_CREDENTIAL_PREFIX } from "./auth/agent-credentials";
import { KEY_PREFIX } from "./auth/agents";
import { findMembership, type Membership } from "./workspaces";

/**
 * The signed-in user and their membership in the workspace with this slug, or null when nobody
 * is signed in or the user is not a member. Null too for a request with an agent's key, which
 * decides alone, whatever cookies come with it. Server functions that read or change a workspace
 * start here.
 */
export async function currentMember(slug: string) {
	const headers = getRequestHeaders();
	if (bearsKey(headers)) return null;
	const session = await getAuth().api.getSession({ headers });
	if (!session) return null;
	const membership = await findMembership(db, slug, session.user.id);
	return membership && { user: session.user, membership };
}

/** Whoever asks to read: a signed-in member, or an agent by its key. */
export interface Caller {
	userId: string;
	membership: Membership;
	/** Whether it asks with an agent's key, rather than as someone signed in. */
	keyed: boolean;
	/** Present only for the agent API paths that accept draft-replies credentials. */
	draftReplies?: { keyId: string; mailboxId: string };
}

/**
 * Whether a request carries an agent's key: a bearer token in Mail's shape (`gwm_…`), which makes
 * it an agent's, whatever cookies come with it, even when the rest of it is wrong. Another bearer
 * token, such as an ID token a proxy in front of the app adds, or another scheme, carries no key,
 * and the session decides.
 */
export function bearsKey(headers: Headers): boolean {
	const token = /^bearer\s+(\S+)/i.exec(headers.get("authorization")?.trim() ?? "")?.[1];
	return token?.toLowerCase().startsWith(KEY_PREFIX) ?? false;
}

/**
 * The caller for what an agent may also do: reading the mailboxes it was given, listing them, and
 * sending from those that let it. A request with an agent's key is the key's (`bearsKey`): a key
 * that doesn't work is turned away, never tried as someone's session instead. A key works only in
 * the workspace it was made for. Without one, the session decides. Other changes stay with
 * `currentMember`, for people.
 */
/** Server-internal permission for the agent API's scoped verification path; never request input. */
export interface InternalKeyAccess {
	permitCodesOnly?: boolean;
	permitDraftReplies?: boolean;
	/** The credential the gateway already verified for this call; never request input. */
	credential?: string;
}

export async function currentCaller(
	slug: string,
	internal: InternalKeyAccess = {},
): Promise<Caller | null> {
	const headers = getRequestHeaders();
	if (internal.credential === undefined && !bearsKey(headers)) {
		const member = await currentMember(slug);
		return member && { userId: member.user.id, membership: member.membership, keyed: false };
	}
	const key =
		internal.credential ??
		/^bearer\s+(\S+)$/i.exec(headers.get("authorization")?.trim() ?? "")?.[1];
	// This credential is minted only after the MCP edge has verified OAuth and the agent's
	// standing. Accepted as outside bearer input it would skip both checks, so it is server-only.
	if (internal.credential === undefined && key?.startsWith(OAUTH_AGENT_CREDENTIAL_PREFIX)) {
		return null;
	}
	const agent = key ? await findAgentByCredential(db, key) : null;
	// A paused agent's key reaches nothing, as a revoked or expired one doesn't; the gateways say
	// why. Generic member routes never take a codes-only key: only the agent API's explicitly
	// scoped internal access may admit one, and only for its verification path.
	if (!agent || "paused" in agent || "expired" in agent || agent.slug !== slug) return null;
	if (agent.scope === "codes" && internal.permitCodesOnly !== true) return null;
	if (agent.scope === "draft-replies" && internal.permitDraftReplies !== true) return null;
	const membership = await findMembership(db, slug, agent.userId);
	if (!membership) return null;
	return {
		userId: agent.userId,
		membership,
		keyed: true,
		...(agent.scope === "draft-replies" && {
			draftReplies: { keyId: agent.keyId, mailboxId: agent.mailboxId },
		}),
	};
}
