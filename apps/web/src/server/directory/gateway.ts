import { env } from "cloudflare:workers";
import * as v from "valibot";
import { RECEIVES_WITH, SENDS_WITH } from "../../lib/providers";
import { isAdminRole } from "../../lib/roles";
import { list, oneOf, oneOfShapes, record, text, whole, yesNo } from "../../lib/zod-words";
import { currentCaller, currentMember } from "../access";
import { db } from "../auth";
import { removeMailboxes } from "../mailbox";
import { appOrigin } from "../origin";
import { allowDomainCheck } from "../rate-limit";
import {
	mendWebhook,
	noteWebhookUse,
	setDomainReceiving,
	setDomainSendingWith,
} from "../resend-inbound";
import { DEFAULT_DNS_RESOLVER, dnsLookup } from "./dns";
import {
	addAddress,
	addDomain,
	addMailbox,
	checkDomain,
	listDirectory,
	MAX_MAILBOX_READERS,
	removeAddress,
	removeDomain,
	removeMailbox,
	setMailboxAccess,
} from "./index";

const Id = text({ min: 1, max: 64 });

export const Action = oneOfShapes("action", {
	"add-domain": record({ action: v.literal("add-domain"), name: text({ max: 300 }) }),
	"check-domain": record({ action: v.literal("check-domain"), id: Id }),
	"remove-domain": record({ action: v.literal("remove-domain"), id: Id }),
	"check-receiving": record({ action: v.literal("check-receiving") }),
	"set-domain-sending": record({
		action: v.literal("set-domain-sending"),
		id: Id,
		sendsWith: oneOf(SENDS_WITH),
	}),
	"set-domain-receiving": record({
		action: v.literal("set-domain-receiving"),
		id: Id,
		receivesWith: oneOf(RECEIVES_WITH),
	}),
	"add-mailbox": record({
		action: v.literal("add-mailbox"),
		name: text({ max: 300 }),
		everyone: v.optional(yesNo(), false),
	}),
	"set-mailbox-access": record({
		action: v.literal("set-mailbox-access"),
		mailboxId: Id,
		everyone: yesNo(),
		memberIds: list(Id, { max: MAX_MAILBOX_READERS }),
		/** Those of them, agents, that may send from it too. */
		senderIds: v.optional(list(Id, { max: MAX_MAILBOX_READERS }), () => []),
		/** What the page was opened on: only what differs from it is changed. */
		before: v.optional(
			record({
				everyone: yesNo(),
				memberIds: list(Id, { max: MAX_MAILBOX_READERS }),
				senderIds: list(Id, { max: MAX_MAILBOX_READERS }),
			}),
		),
	}),
	"remove-mailbox": record({ action: v.literal("remove-mailbox"), id: Id }),
	"add-address": record({
		action: v.literal("add-address"),
		domainId: Id,
		mailboxId: Id,
		localPart: text({ max: 300 }),
		expiresInDays: v.nullable(whole(1, 365)),
	}),
	"remove-address": record({ action: v.literal("remove-address"), id: Id }),
});

export type DirectoryAction = v.InferInput<typeof Action>;

/** No caching: this holds who a workspace is, and what it says can change at any moment. */
function answer(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

/** The same whether the workspace doesn't exist or the caller isn't in it. */
const notFound = () => answer({ ok: false, error: "Not found" }, 404);

/** What the caller may see of the directory. An agent sees the mailboxes it was given. */
export async function readDirectory(slug: string): Promise<Response> {
	const member = await currentCaller(slug);
	if (!member) return notFound();
	const { workspaceId, memberId, role } = member.membership;
	return answer(await listDirectory(db, workspaceId, { memberId, role }));
}

export async function changeDirectory(request: Request, slug: string): Promise<Response> {
	// A session cookie comes along wherever a request is from, so ask where that is.
	if (request.headers.get("origin") !== appOrigin()) {
		return answer({ ok: false, error: "Not allowed from there" }, 403);
	}
	const member = await currentMember(slug);
	if (!member) return notFound();
	const { workspaceId, role } = member.membership;
	if (!isAdminRole(role)) {
		return answer({ ok: false, error: "Only an owner or admin can change this." }, 403);
	}
	const parsed = v.safeParse(Action, await request.json().catch(() => null));
	if (!parsed.success) return answer({ ok: false, error: "That isn't a change we know." }, 400);

	const result = await run(parsed.output, workspaceId, member.user.id);
	return answer(result, result.ok ? 200 : result.status);
}

async function run(action: v.InferOutput<typeof Action>, workspaceId: string, userId: string) {
	const now = new Date();
	switch (action.action) {
		case "add-domain":
			return addDomain(db, workspaceId, action.name);
		case "check-domain":
			if (!(await allowDomainCheck(workspaceId))) {
				return {
					ok: false as const,
					error: "That's a lot of checks. Wait a minute, as DNS takes a while to change anyway.",
					status: 429 as const,
				};
			}
			return checkDomain(
				db,
				workspaceId,
				action.id,
				dnsLookup(env.DNS_RESOLVER_URL || DEFAULT_DNS_RESOLVER),
				now,
			);
		case "remove-domain": {
			const result = await removeDomain(db, workspaceId, action.id);
			if (result.ok) await noteWebhookUse(db, workspaceId);
			return result;
		}
		case "set-domain-sending":
			return setDomainSendingWith(db, workspaceId, action.id, action.sendsWith, appOrigin());
		case "set-domain-receiving":
			return setDomainReceiving(db, workspaceId, action.id, action.receivesWith, appOrigin());
		case "check-receiving":
			return mendWebhook(db, workspaceId, appOrigin());
		case "add-mailbox":
			return addMailbox(db, workspaceId, action.name, action.everyone);
		case "set-mailbox-access":
			return setMailboxAccess(db, workspaceId, userId, action);
		case "remove-mailbox": {
			const result = await removeMailbox(db, workspaceId, action.id);
			if (result.ok) await removeMailboxes(workspaceId, [action.id]);
			return result;
		}
		case "add-address":
			return addAddress(db, workspaceId, userId, action, now);
		case "remove-address":
			return removeAddress(db, workspaceId, action.id);
	}
}
