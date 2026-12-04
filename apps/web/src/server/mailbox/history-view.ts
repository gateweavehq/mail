import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";
import { isPersonRole } from "../../lib/roles";
import { bearsKey } from "../access";
import { fileDownload } from "./download";
import type { HistoryBundle } from "./history";
import { MAX_SHOWN_TEXT, openMailbox } from "./read";
import { textOfHtml } from "./text";

type HistoricalMessage = HistoryBundle["messages"][number];
const PAGE = 50;
const identifier = z.string().min(1).max(512);

function missing(): Response {
	return new Response("Not found", {
		status: 404,
		headers: { "cache-control": "private, no-store" },
	});
}

export async function openHistory(workspace: string, mailbox: string) {
	if (bearsKey(getRequestHeaders())) return null;
	const box = await openMailbox(workspace, mailbox, { people: true });
	if (!box || !isPersonRole(box.member.membership.role)) return null;
	return {
		box,
		place: { workspaceId: box.member.membership.workspaceId, mailboxId: box.id },
	};
}

function summary(message: HistoricalMessage) {
	return {
		id: message.id,
		folder: message.folder_id,
		subject: message.subject,
		sender: message.sender,
		date: message.date,
		attachments: message.attachments.length,
	};
}

function dateOrder(message: HistoricalMessage): number {
	const date = message.date === null ? Number.NaN : Date.parse(message.date);
	return Number.isFinite(date) ? date : Number.NEGATIVE_INFINITY;
}

function matches(message: HistoricalMessage, query: string): boolean {
	return [message.subject, message.sender, message.recipient, message.body].some((value) =>
		value?.toLowerCase().includes(query),
	);
}

async function bodyOf(body: string | null) {
	if (!body) return { text: "", cut: false };
	const limit = body.slice(0, MAX_SHOWN_TEXT);
	const cut = body.length > limit.length;
	if (!/<[a-z][a-z0-9:-]*(?:\s|>)/i.test(limit)) return { text: limit, cut };
	const plain = await textOfHtml(limit);
	return { text: plain.text, cut: cut || plain.cut };
}

interface HistoryFilter {
	folder?: string;
	query?: string;
	page?: number;
	message?: string;
}

export async function viewHistory(workspace: string, mailbox: string, filter: HistoryFilter) {
	const access = await openHistory(workspace, mailbox);
	if (!access) return null;
	const snapshot = await access.box.stub.historyBundle(access.place);
	if (!snapshot) return null;
	const folders = snapshot.folders;
	const query = filter.query?.trim().toLowerCase() || undefined;
	const page = filter.page ?? 1;
	const ordered = [...snapshot.messages].sort(
		(a, b) => dateOrder(b) - dateOrder(a) || a.id.localeCompare(b.id),
	);
	const selection = filter.message ? ordered.find(({ id }) => id === filter.message) : undefined;
	const filtered = ordered.filter(
		(item) =>
			(!filter.folder || filter.folder === item.folder_id) && (!query || matches(item, query)),
	);
	const offset = (page - 1) * PAGE;
	let selected = null;
	if (selection) {
		selected = {
			...summary(selection),
			recipient: selection.recipient,
			cc: selection.cc,
			bcc: selection.bcc,
			body: await bodyOf(selection.body),
			files: selection.attachments.map(({ id, filename, size }) => ({ id, filename, size })),
			thread: selection.thread_id
				? ordered
						.filter((item) => item.thread_id === selection.thread_id && item.id !== selection.id)
						.map(summary)
				: [],
		};
	}
	return {
		name: access.box.name,
		folders,
		messages: filtered.slice(offset, offset + PAGE).map(summary),
		next: filtered.length > offset + PAGE,
		selected,
		requestedMessage: filter.message !== undefined,
	};
}

/** An attachment is opened only through the same signed-in access check as its message. */
export async function historyAttachment(
	workspace: string,
	mailbox: string,
	message: string,
	file: string,
) {
	if (!identifier.safeParse(message).success || !identifier.safeParse(file).success)
		return missing();
	const access = await openHistory(workspace, mailbox);
	if (!access) return missing();
	const snapshot = await access.box.stub.historyBundle(access.place);
	const item = snapshot?.messages
		.find(({ id }) => id === message)
		?.attachments.find(({ id }) => id === file);
	if (!item) return missing();
	const binary = atob(item.bytesBase64);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
	return fileDownload({ name: item.filename, type: item.mimetype, bytes });
}
