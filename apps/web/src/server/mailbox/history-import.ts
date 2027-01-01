import { env } from "cloudflare:workers";
import { and, eq, isNotNull } from "drizzle-orm";
import { splitRecipient } from "../../lib/addresses";
import { isAdminRole } from "../../lib/roles";
import { db } from "../auth";
import { schema } from "../db";
import { appOrigin } from "../origin";
import { historySourceAddress, MAX_HISTORY_BYTES } from "./history";
import type { HistoryPlace } from "./history-pointer";
import { openHistory } from "./history-view";
import { rawMail } from "./sealed";

const HASH = /^[a-f0-9]{64}$/;

const NO_KEY =
	"This server has no SECRETS_KEY of 32 bytes or more, so it can't keep imported history. Ask whoever runs it to set one, then import again";

function answer(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

function missing(): Response {
	return answer({ error: "Not found" }, 404);
}

/** Before routing is switched, an exact uniquely named target on a proved domain is enough. */
async function matchesTarget(address: string, place: HistoryPlace): Promise<boolean> {
	const parts = splitRecipient(address);
	if (!parts) return false;
	const { mailDomain, mailAddress, mailbox } = schema;
	const prior = await db
		.select({
			workspaceId: mailDomain.organizationId,
			mailboxId: mailAddress.mailboxId,
			expiresAt: mailAddress.expiresAt,
			agentMemberId: mailAddress.agentMemberId,
		})
		.from(mailAddress)
		.innerJoin(mailDomain, eq(mailAddress.domainId, mailDomain.id))
		.where(
			and(
				eq(mailDomain.name, parts.domain),
				isNotNull(mailDomain.verifiedAt),
				eq(mailAddress.localPart, parts.localPart),
			),
		)
		.get();
	if (prior) {
		return (
			prior.workspaceId === place.workspaceId &&
			prior.mailboxId === place.mailboxId &&
			prior.agentMemberId === null &&
			(prior.expiresAt === null || prior.expiresAt.getTime() > Date.now())
		);
	}
	const matches = await db
		.select({ id: mailbox.id })
		.from(mailbox)
		.innerJoin(mailDomain, eq(mailDomain.organizationId, mailbox.organizationId))
		.where(
			and(
				eq(mailbox.organizationId, place.workspaceId),
				eq(mailbox.name, parts.localPart),
				eq(mailDomain.name, parts.domain),
				isNotNull(mailDomain.verifiedAt),
			),
		)
		.limit(2);
	return matches.length === 1 && matches[0]?.id === place.mailboxId;
}

async function boundedBody(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
	const length = request.headers.get("content-length");
	if (length !== null && Number(length) > MAX_HISTORY_BYTES) return null;
	const reader = request.body?.getReader();
	if (!reader) return null;
	const chunks = [];
	let size = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > MAX_HISTORY_BYTES) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return bytes;
}

export async function historyStatus(workspace: string, mailbox: string): Promise<Response> {
	const access = await openHistory(workspace, mailbox);
	if (!access || !isAdminRole(access.box.member.membership.role)) return missing();
	const history = await access.box.stub.historyInfo(access.place);
	return answer({ history });
}

export async function importHistory(request: Request, workspace: string, mailbox: string) {
	if (request.headers.get("origin") !== appOrigin())
		return answer({ error: "Origin refused" }, 403);
	const access = await openHistory(workspace, mailbox);
	if (!access || !isAdminRole(access.box.member.membership.role)) return missing();
	const expected = request.headers.get("x-mail-history-expected");
	if (!expected || (expected !== "none" && !HASH.test(expected))) {
		return answer({ error: "Archive revision required" }, 428);
	}
	if (!rawMail(env).canSeal()) return answer({ error: NO_KEY }, 503);
	const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (type !== "application/json") return answer({ error: "Expected a history bundle" }, 415);
	try {
		const input = await boundedBody(request);
		if (!input) return answer({ error: "Missing bundle or over the size limit" }, 413);
		let address: string;
		try {
			address = historySourceAddress(input, access.place);
		} catch {
			return answer({ error: "Invalid history bundle" }, 400);
		}
		if (!(await matchesTarget(address, access.place))) {
			return answer({ error: "Source address does not match the target mailbox" }, 409);
		}
		const result = await access.box.stub.publishHistory(
			access.place,
			input,
			expected === "none" ? null : expected,
		);
		return answer(result, result.status === "conflict" ? 409 : 200);
	} catch (error) {
		if (error instanceof Error && error.message === "Invalid history snapshot") {
			return answer({ error: "Invalid history bundle" }, 400);
		}
		return answer({ error: "History could not be stored" }, 503);
	}
}
