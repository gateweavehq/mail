import { env } from "cloudflare:workers";
import * as v from "valibot";
import { isAdminRole } from "../../lib/roles";
import type { RemovedAnswer } from "../../lib/suppressions";
import { record, text } from "../../lib/zod-words";
import { currentMember } from "../access";
import { db } from "../auth";
import { appOrigin } from "../origin";
import { emailSendingApi } from "../providers/email-sending";
import { RESEND_API } from "../providers/resend";
import { listSuppressions, readCursor, removeSuppression } from "./index";
import { listsToClear, unlistAtProviders } from "./providers";

export const Action = record({ action: v.literal("remove"), id: text({ min: 1, max: 64 }) });

export type SuppressionAction = v.InferInput<typeof Action>;

/** No caching: this names people's addresses, and changes at any moment. */
function answer(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

/** The same whether the workspace doesn't exist or the caller isn't in it. */
const notFound = () => answer({ ok: false, error: "Not found" }, 404);

/** The longest search, as long as an address may be. */
const MAX_QUERY = 254;

/**
 * Who is asking, when they may see the list: an owner or admin, signed in. Agents and other members
 * don't see it, as it names people the workspace wrote to.
 */
async function admin(slug: string): Promise<{ refused: Response } | { workspaceId: string }> {
	const member = await currentMember(slug);
	if (!member) return { refused: notFound() };
	if (!isAdminRole(member.membership.role)) {
		return {
			refused: answer({ ok: false, error: "Only an owner or admin can see suppressions." }, 403),
		};
	}
	return { workspaceId: member.membership.workspaceId };
}

/** `GET /api/suppressions/<workspace>?q=<part of an address>&before=<cursor>`. */
export async function readSuppressions(request: Request, slug: string): Promise<Response> {
	const caller = await admin(slug);
	if ("refused" in caller) return caller.refused;
	const url = new URL(request.url);
	const query = url.searchParams.get("q")?.trim().slice(0, MAX_QUERY) || null;
	const before = readCursor(url.searchParams.get("before"));
	return answer(await listSuppressions(db, caller.workspaceId, { query, before }, Date.now()));
}

/** `POST /api/suppressions/<workspace>`: takes an entry off the list. */
export async function changeSuppressions(request: Request, slug: string): Promise<Response> {
	// A session cookie comes along wherever a request is from, so ask where that is.
	if (request.headers.get("origin") !== appOrigin()) {
		return answer({ ok: false, error: "Not allowed from there" }, 403);
	}
	const caller = await admin(slug);
	if ("refused" in caller) return caller.refused;
	const parsed = v.safeParse(Action, await request.json().catch(() => null));
	if (!parsed.success) return answer({ ok: false, error: "That isn't a change we know." }, 400);
	const clear = await listsToClear(db, caller.workspaceId);
	const address = await removeSuppression(db, caller.workspaceId, parsed.output.id, Date.now());
	// `gone` tells the page that the entry is off the list, as it would be had this removed it.
	if (address === null) {
		return answer({ ok: false, error: "It isn't on the list any more.", gone: true }, 404);
	}
	const providers = await unlistAtProviders(db, caller.workspaceId, address, clear, {
		secrets: env,
		resendApi: env.RESEND_API_URL || RESEND_API,
		emailSending: emailSendingApi(env),
	});
	return answer({ ok: true, address, providers } satisfies RemovedAnswer);
}
