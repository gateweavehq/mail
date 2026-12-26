import { getRequestHeaders } from "@tanstack/react-start/server";
import * as v from "valibot";
import { isPersonRole } from "../../lib/roles";
import { bearsKey } from "../access";
import { fileDownload } from "./download";
import type { HistoryBundle } from "./history";
import { MAX_SHOWN_TEXT, openMailbox } from "./read";
import { textOfHtml } from "./text";

type HistoricalMessage = HistoryBundle["messages"][number];
const PAGE = 50;
/** Exported for the parity test (page-parity.test.ts), not for other modules. */
export const identifier = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(512));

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

const WITHOUT_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/** An imported date can lack its zone. It is UTC then, not the zone of whoever parses it. */
function timeOf(date: string | null): number {
	if (date === null) return Number.NaN;
	return Date.parse(WITHOUT_ZONE.test(date) ? `${date.replace(" ", "T")}Z` : date);
}

/** The date with its zone, so that the browser reads the same moment. An unreadable one stays as it is. */
function momentOf(date: string | null): string | null {
	const at = timeOf(date);
	return Number.isFinite(at) ? new Date(at).toISOString() : date;
}

function summary(message: HistoricalMessage) {
	return {
		id: message.id,
		folder: message.folder_id,
		subject: message.subject,
		sender: message.sender,
		date: momentOf(message.date),
		attachments: message.attachments.length,
	};
}

function dateOrder(message: HistoricalMessage): number {
	const date = timeOf(message.date);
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
	if (!v.is(identifier, message) || !v.is(identifier, file)) return missing();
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
