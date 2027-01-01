import { env } from "cloudflare:workers";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { and, eq, ne, sql } from "drizzle-orm";
import PostalMime from "postal-mime";
import * as v from "valibot";
import { normalTarget } from "../../lib/agent-policy";
import { byName } from "../../lib/by-name";
import type { Delivery } from "../../lib/delivery";
import type {
	ListedMessage,
	MailboxPage,
	MessageCursor,
	OpenedMessage,
	Person,
	ThreadCursor,
	ThreadPage,
	ThreadsPage,
} from "../../lib/mailbox";
import { MAX_QUERY_SENT, UNREAD_SHOWN } from "../../lib/mailbox";
import { isAddress, keptContext, MAX_RECIPIENTS, type SendStatus } from "../../lib/outbox";
import { canReadMailbox, isAdminRole, isPersonRole } from "../../lib/roles";
import { oneOfShapes, zodObject } from "../../lib/zod-words";
import {
	bearsKey,
	type Caller,
	currentCaller,
	currentMember,
	type InternalKeyAccess,
} from "../access";
import { noteAgent } from "../agent-log";
import { db } from "../auth";
import { schema } from "../db";
import { appOrigin } from "../origin";
import { suppressedAmong } from "../suppressions";
import { replySubject } from "./compose";
import { fileDownload, type SentFile } from "./download";
import { type StoredSummary, TRASH_MS } from "./durable-object";
import { cleanHtml, framePolicy, MAX_SHOWN_HTML, mayLoadImages } from "./html";
import { allowsImages } from "./image-senders";
import { mailboxStub } from "./index";
import { decoded, people, receivedFrom, sender } from "./people";
import { rawMail, SealError } from "./sealed";
import { envelopeAddresses, ownAddresses, replySender, senderAddresses } from "./senders";
import { textOfHtml } from "./text";
import { threadSubject } from "./thread";

/** Messages or threads on one page of a mailbox. */
export const PAGE_SIZE = 50;

/** How many of the messages waiting for approval a mailbox's page names. */
export const AWAITING_SHOWN = 10;

/** The most text a message's page shows, in characters. */
export const MAX_SHOWN_TEXT = 200_000;

/**
 * The mailbox with this id in the workspace with this slug, for a member who may read it (see
 * `canReadMailbox`), signed in or an agent with its key. Every route to a mailbox's mail comes
 * through here. Null for anyone else, and for a mailbox of another workspace, so its id gives
 * nothing away. With `people`, only for someone signed in: what a key may not do, such as sending.
 */
export async function openMailbox(
	slug: string,
	mailboxId: string,
	{ people = false, internal = {} }: { people?: boolean; internal?: InternalKeyAccess } = {},
) {
	const member = people ? await signedIn(slug) : await currentCaller(slug, internal);
	if (!member) return null;
	if (member.draftReplies && member.draftReplies.mailboxId !== mailboxId) return null;
	const { memberId, workspaceId, role } = member.membership;
	const { mailbox, mailboxAccess } = schema;
	const box = await db
		.select({
			id: mailbox.id,
			name: mailbox.name,
			everyone: mailbox.everyone,
			granted: mailboxAccess.memberId,
			send: mailboxAccess.send,
		})
		.from(mailbox)
		.leftJoin(
			mailboxAccess,
			and(eq(mailboxAccess.mailboxId, mailbox.id), eq(mailboxAccess.memberId, memberId)),
		)
		.where(and(eq(mailbox.id, mailboxId), eq(mailbox.organizationId, workspaceId)))
		.get();
	if (!box || !canReadMailbox(role, { everyone: box.everyone, granted: box.granted !== null })) {
		return null;
	}
	// Only an agent's grant says whether it may send; a person who reads a mailbox may anyway.
	return {
		id: box.id,
		name: box.name,
		member,
		agentMaySend: box.send === true,
		stub: mailboxStub(box.id),
	};
}

/**
 * The mailboxes the person signed in may read, by name, each with how many of its threads have
 * mail they haven't read, and how many of its messages wait for someone to approve them: nothing
 * else tells approvers, and the wait has no end. A mailbox whose count can't be had is listed
 * without one, so one that fails doesn't take the others with it.
 */
export async function readableMailboxes(slug: string) {
	const member = await signedIn(slug);
	if (!member) return null;
	const { memberId, workspaceId, role } = member.membership;
	const { mailbox, mailboxAccess } = schema;
	const rows = await db
		.select({
			id: mailbox.id,
			name: mailbox.name,
			everyone: mailbox.everyone,
			granted: mailboxAccess.memberId,
		})
		.from(mailbox)
		.leftJoin(
			mailboxAccess,
			and(eq(mailboxAccess.mailboxId, mailbox.id), eq(mailboxAccess.memberId, memberId)),
		)
		.where(eq(mailbox.organizationId, workspaceId))
		.orderBy(mailbox.name, mailbox.id);
	const readable = rows
		.filter((row) =>
			canReadMailbox(role, { everyone: row.everyone, granted: row.granted !== null }),
		)
		.sort(byName);
	const [counts, held] = await Promise.all([
		Promise.allSettled(
			readable.map((row) => mailboxStub(row.id).unreadCount(memberId, UNREAD_SHOWN + 1)),
		),
		Promise.allSettled(readable.map((row) => mailboxStub(row.id).awaiting(0))),
	]);
	return readable.map((row, at) => {
		const counted = counts[at];
		const waiting = held[at];
		return {
			id: row.id,
			name: row.name,
			unread: counted?.status === "fulfilled" ? counted.value : null,
			awaiting: waiting?.status === "fulfilled" ? waiting.value.count : null,
		};
	});
}

/** What a mailbox holds of its limit, for whoever may read it; for its page, only a person. */
export async function mailboxStorage(slug: string, mailboxId: string, { people = true } = {}) {
	const box = await openMailbox(slug, mailboxId, { people });
	if (!box) return null;
	const { used, limit, refusedAt } = await box.stub.storage();
	return { used, limit, refusedAt };
}

/** The member signed in, as a caller. */
async function signedIn(slug: string): Promise<Caller | null> {
	const member = await currentMember(slug);
	return member && { userId: member.user.id, membership: member.membership, keyed: false };
}

/** An open mailbox, as `openMailbox` gives it. */
type OpenMailbox = NonNullable<Awaited<ReturnType<typeof openMailbox>>>;

/** The other mailboxes this agent can read, from its current grants in the opened workspace. */
export async function otherGrantedMailboxes(box: OpenMailbox) {
	const { memberId, workspaceId, role } = box.member.membership;
	const { mailbox, mailboxAccess } = schema;
	const grants = await db
		.select({ id: mailbox.id, everyone: mailbox.everyone })
		.from(mailboxAccess)
		.innerJoin(mailbox, eq(mailbox.id, mailboxAccess.mailboxId))
		.where(
			and(
				eq(mailbox.organizationId, workspaceId),
				eq(mailboxAccess.memberId, memberId),
				ne(mailbox.id, box.id),
			),
		);
	return grants
		.filter(({ everyone }) => canReadMailbox(role, { everyone, granted: true }))
		.map(({ id }) => id);
}

/**
 * The names of those who sent these messages from the mailbox, or approved them, by membership,
 * while they are in the workspace. Someone who has left is no longer named.
 */
export async function senderNames(
	workspaceId: string,
	rows: { sentBy: string | null; approvedBy?: string | null }[],
): Promise<Map<string, string>> {
	const ids = [
		...new Set(
			rows.flatMap((row) => [row.sentBy, row.approvedBy ?? null]).filter((id) => id !== null),
		),
	];
	if (ids.length === 0) return new Map();
	const { member, user } = schema;
	const found = await db
		.select({ id: member.id, name: user.name })
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		// One bound value: D1 takes at most 100 to a query, and a page of 50 can name 100 people.
		.where(
			and(
				eq(member.organizationId, workspaceId),
				sql`${member.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
			),
		)
		.all();
	return new Map(found.map((one) => [one.id, one.name]));
}

/**
 * Who sent or approved these messages, as the caller is told: a person by name, an agent's key by
 * the membership's id only, as the agent API and webhooks name members.
 */
async function namedTo(
	caller: Caller,
	rows: { sentBy: string | null; approvedBy?: string | null }[],
): Promise<Map<string, string>> {
	if (!caller.keyed) return senderNames(caller.membership.workspaceId, rows);
	const ids = rows.flatMap((row) => [row.sentBy, row.approvedBy ?? null]);
	return new Map(ids.filter((id) => id !== null).map((id) => [id, id]));
}

/**
 * For a message the mailbox sent, who sent it and what became of it, and whether the caller, `me`,
 * wrote it.
 */
function sentOf(row: StoredSummary, names: Map<string, string>, me: string) {
	if (row.sentBy === null) return null;
	return {
		by: names.get(row.sentBy) ?? null,
		mine: row.sentBy === me,
		status: row.sending === null ? null : (JSON.parse(row.sending) as SendStatus),
		approval: row.approvedBy === null ? null : { by: names.get(row.approvedBy) ?? null },
		// An object still on the code before delivery events, during a deploy, has neither.
		deliveries: row.deliveries ? (JSON.parse(row.deliveries) as Delivery[]) : [],
		recipients: row.recipients ?? 0,
		context: keptContext(row.context),
	};
}

export async function listMessages(
	slug: string,
	mailboxId: string,
	before: MessageCursor | null,
	internal: InternalKeyAccess = {},
): Promise<MailboxPage | null> {
	const box = await openMailbox(slug, mailboxId, { internal });
	if (!box) return null;
	// One more than a page says whether there is another.
	const rows = await box.stub.list(before, PAGE_SIZE + 1);
	const shown = rows.slice(0, PAGE_SIZE);
	const last = shown.at(-1);
	const names = await namedTo(box.member, shown);
	return {
		name: box.name,
		messages: shown.map((row) => listed(row, names, box.member.membership.memberId)),
		next: rows.length > PAGE_SIZE && last ? { arrivedAt: last.arrivedAt, id: last.id } : null,
	};
}

export function listed(row: StoredSummary, names: Map<string, string>, me: string): ListedMessage {
	return {
		id: row.id,
		threadId: row.threadId,
		arrivedAt: row.arrivedAt,
		from: sender(row.from),
		subject: decoded(row.subject),
		verifiedDomain: row.verifiedDomain,
		size: row.size,
		cameTo: row.sentBy === null ? envelopeRecipients(row.envelopeTo) : [],
		sent: sentOf(row, names, me),
	};
}

/**
 * The addresses an envelope went to, lower case. An object still on the code before listings had
 * them, during a deploy, gives none.
 */
export const envelopeRecipients = (envelopeTo: string | undefined) =>
	(envelopeTo ?? "")
		.split(",")
		.map((address) => address.trim().toLowerCase())
		.filter(Boolean);

/** Who wrote in a thread, each address once. */
function senders(froms: (string | null)[]): Person[] {
	const found: Person[] = [];
	for (const from of froms) {
		const person = sender(from);
		if (!person) continue;
		const same = found.some((one) =>
			person.address ? one.address === person.address : one.name === person.name,
		);
		if (!same) found.push(person);
	}
	return found;
}

/**
 * A page of a mailbox's threads, the one with the newest message first. With a query, only the
 * threads that have every word of it, in one message or several.
 */
export async function listThreads(
	slug: string,
	mailboxId: string,
	before: ThreadCursor | null,
	query: string | null = null,
	internal: InternalKeyAccess = {},
): Promise<ThreadsPage | null> {
	const box = await openMailbox(slug, mailboxId, { internal });
	if (!box) return null;
	// A search finds by what messages say, so an agent's is noted, once for its first page, and
	// without its words, which can be what it looked for in them.
	if (box.member.keyed && query && before === null) {
		const { workspaceId, memberId } = box.member.membership;
		await noteAgent(db, {
			workspaceId,
			agentMemberId: memberId,
			by: "agent",
			action: "mail.searched",
			mailboxId: box.id,
		});
	}
	const first = before === null && !query;
	// Unread is a person's: an agent reads with its key and never changes what people see as new.
	const reader = box.member.keyed ? null : box.member.membership.memberId;
	const [rows, from, held] = await Promise.all([
		query
			? box.stub.search(query, before, PAGE_SIZE + 1, reader)
			: box.stub.threads(before, PAGE_SIZE + 1, reader),
		senderAddresses(box.member.membership.workspaceId, box.id),
		first ? box.stub.awaiting(AWAITING_SHOWN) : null,
	]);
	const shown = rows.slice(0, PAGE_SIZE);
	const last = shown.at(-1);
	const names = held ? await namedTo(box.member, held.messages) : null;
	return {
		name: box.name,
		from,
		awaiting:
			held && names
				? {
						count: held.count,
						messages: held.messages.map((row) => ({
							id: row.id,
							threadId: row.threadId,
							subject: threadSubject(decoded(row.subject)),
							by: row.sentBy === null ? null : (names.get(row.sentBy) ?? null),
							arrivedAt: row.arrivedAt,
						})),
					}
				: null,
		threads: shown.map((row) => ({
			id: row.id,
			latestAt: row.latestAt,
			count: row.count,
			subject: threadSubject(decoded(row.subject)),
			senders: senders(row.senders),
			latestVerifiedDomain: row.latestVerifiedDomain,
			unread: row.unread === true,
		})),
		next: rows.length > PAGE_SIZE && last ? { latestAt: last.latestAt, id: last.id } : null,
	};
}

/**
 * A page of a thread's messages, the newest page first, with its newest opened, as the thread's
 * page shows them.
 */
export async function openThread(
	slug: string,
	mailboxId: string,
	threadId: string,
	before: MessageCursor | null,
	internal: InternalKeyAccess = {},
): Promise<ThreadPage | null> {
	const box = await openMailbox(slug, mailboxId, { internal });
	if (!box) return null;
	const thread = await box.stub.thread(threadId, before, PAGE_SIZE + 1);
	if (!thread) return null;
	// Opening a thread reads it for the person who opened it, and for nobody else.
	if (!box.member.keyed && before === null) {
		await box.stub.markThreadRead(box.member.membership.memberId, threadId);
	}
	const shown = thread.messages.slice(0, PAGE_SIZE);
	const [newest] = shown;
	const oldest = shown.at(-1);
	const { workspaceId } = box.member.membership;
	const [names, from] = await Promise.all([
		namedTo(box.member, shown),
		senderAddresses(workspaceId, box.id),
	]);
	return {
		mailbox: box.name,
		from,
		subject: threadSubject(decoded(thread.subject)),
		count: thread.count,
		messages: shown.map((row) => listed(row, names, box.member.membership.memberId)).reverse(),
		older:
			thread.messages.length > PAGE_SIZE && oldest
				? { arrivedAt: oldest.arrivedAt, id: oldest.id }
				: null,
		latest: newest ? await latestOf(box, newest.id, from) : null,
	};
}

/**
 * A thread's newest message, opened. When its sealed mail doesn't open here, as after the server's
 * `SECRETS_KEY` changed, the thread is still shown, without it: only the message fails to open.
 */
async function latestOf(box: OpenMailbox, messageId: string, from: string[]) {
	try {
		return await readMessage(box, messageId, from);
	} catch (error) {
		if (!(error instanceof SealError)) throw error;
		console.error("mailbox: a message's sealed mail doesn't open", { reason: error.message });
		return null;
	}
}

/**
 * One message, parsed here and not when it arrived, since `email()` has too little CPU for it.
 * Its HTML is only said to be there: it has a page of its own, for a sandboxed frame.
 */
export async function openMessage(
	slug: string,
	mailboxId: string,
	messageId: string,
	reading: MessageReading | null = "message.read",
	internal: InternalKeyAccess = {},
): Promise<OpenedMessage | null> {
	const box = await openMailbox(slug, mailboxId, { internal });
	return box ? readMessage(box, messageId, undefined, reading) : null;
}

/**
 * What an agent opens a message for, as its log says: all of it, or only a code in it. Where null
 * is taken instead, the agent isn't given it, as when Mail opens it to address a reply.
 */
export type MessageReading = "message.read" | "code.read";

/** Notes in the agent's log that it read a message, when the caller is an agent with its key. */
async function noteRead(
	box: OpenMailbox,
	row: { id: string; threadId: string; subject: string | null },
	reading: MessageReading | "attachment.read" | null,
) {
	if (!box.member.keyed || reading === null) return;
	const { workspaceId, memberId } = box.member.membership;
	await noteAgent(db, {
		workspaceId,
		agentMemberId: memberId,
		by: "agent",
		action: reading,
		mailboxId: box.id,
		targetId: row.id,
		threadId: row.threadId,
		subject: decoded(row.subject),
	});
}

/**
 * Reads and parses a message of a mailbox the caller may read. `from` is what the mailbox may send
 * from, when the caller has it already.
 */
export async function readMessage(
	box: OpenMailbox,
	messageId: string,
	from?: string[],
	reading: MessageReading | null = "message.read",
): Promise<OpenedMessage | null> {
	const row = await box.stub.get(messageId);
	if (!row) return null;
	if (box.member.draftReplies && (row.sentBy !== null || row.sending !== null)) return null;
	const object = await rawMail(env).get(row);
	if (!object) return null;
	const email = await PostalMime.parse(object.body);
	// Once it is read: mail that doesn't open was never given to the agent.
	await noteRead(box, row, reading);
	const fromHtml = email.text === undefined && email.html ? await textOfHtml(email.html) : null;
	const text = fromHtml?.text ?? email.text ?? "";
	const { workspaceId, memberId } = box.member.membership;
	const sent = sentOf(row, await namedTo(box.member, [row]), memberId);
	const to = people(email.to);
	const cc = people(email.cc);
	// A reply goes where the message asks, or to whoever wrote it. One to a message the mailbox
	// sent goes to those it went to, as another word to them.
	const mayRedirect = !box.member.keyed || row.verifiedDomain !== null;
	const answerTo = sent
		? to
		: mayRedirect && people(email.replyTo).length > 0
			? people(email.replyTo)
			: people(email.from ? [email.from] : []);
	// Each address once, as first written: the composer and the outbox refuse one there twice.
	const answered = new Set<string>();
	const replyTo = answerTo
		.map((person) => person.address)
		.filter((address) => {
			if (!address) return false;
			const key = normalTarget(address) ?? address.trim().toLowerCase();
			if (answered.has(key)) return false;
			answered.add(key);
			return true;
		});
	const copied = cc.map((person) => person.address).filter(Boolean);
	// Take the domain from the original. The listing may have shortened the From header.
	const fromHeaders = email.headers.filter(
		(header) => header.key.replace(/[^a-z]/g, "") === "from",
	);
	const [field] = fromHeaders;
	const originalFrom =
		fromHeaders.length === 1 && field?.key === "from" ? receivedFrom(field.value) : null;
	// A copied address cannot prevent a reply by repeating the sender or naming malformed addresses.
	// The outbox checks the remaining candidates against the agent's current policy and mailboxes.
	const recipients = new Set(replyTo.map(normalTarget));
	const senders = from ?? (await senderAddresses(box.member.membership.workspaceId, box.id));
	const own = new Set(senders.map(normalTarget));
	// A person says with Reply to all that the others stay on it; an agent has the one reply.
	const suggestedCc = !box.member.keyed
		? []
		: sent
			? copied.filter((address) => {
					const target = normalTarget(address);
					if (target === null) return isAddress(address);
					if (recipients.has(target)) return false;
					recipients.add(target);
					return true;
				})
			: // Everyone the message was copied to stays copied, but not the mailbox itself: that would
				// only bring the reply back in.
				[...new Set(copied.map(normalTarget))].filter(
					(address): address is string =>
						address !== null && isAddress(address) && !recipients.has(address) && !own.has(address),
				);
	const room = sent ? suggestedCc.length : Math.max(0, MAX_RECIPIENTS - replyTo.length);
	const replyCc = (await writableAmong(workspaceId, suggestedCc)).slice(0, room);
	const replyAll = box.member.keyed
		? null
		: await everyone(box, replyTo, sent ? [] : to.map((person) => person.address), copied);
	const remoteImages = email.html ? mayLoadImages(email.html) : false;
	// By the domain the message was proved to come from, and for a person: a key reads no HTML.
	const imagesAllowed =
		remoteImages && row.verifiedDomain !== null && !box.member.keyed
			? await allowsImages(db, memberId, row.verifiedDomain)
			: false;
	return {
		id: row.id,
		threadId: row.threadId,
		arrivedAt: row.arrivedAt,
		size: row.size,
		// The headers the listing kept are the first of each, which is what the page shows too.
		from: sender(row.from),
		to,
		cc,
		subject: decoded(row.subject),
		date: row.date,
		verifiedDomain: row.verifiedDomain,
		dmarc: row.dmarc,
		text: text.slice(0, MAX_SHOWN_TEXT),
		textCut: text.length > MAX_SHOWN_TEXT || Boolean(fromHtml?.cut),
		hasHtml: Boolean(email.html),
		remoteImages,
		imagesAllowed,
		htmlCut: (email.html?.length ?? 0) > MAX_SHOWN_HTML,
		attachments: email.attachments.map((attachment) => ({
			name: attachment.filename,
			type: attachment.mimeType,
			size:
				typeof attachment.content === "string"
					? attachment.content.length
					: attachment.content.byteLength,
		})),
		sent,
		reply: {
			...(box.member.keyed && {
				senderDomain: originalFrom?.slice(originalFrom.lastIndexOf("@") + 1) ?? null,
			}),
			to: replyTo,
			cc: replyCc,
			subject: replySubject(decoded(row.subject)),
			from: replySender(envelopeAddresses(row), senders),
		},
		replyAll,
	};
}

/** Those of the addresses the outbox would not refuse the whole reply for. */
async function writableAmong(workspaceId: string, addresses: string[]): Promise<string[]> {
	const suppressed = new Set(
		(await suppressedAmong(db, workspaceId, addresses, Date.now())).map((entry) => entry.address),
	);
	return addresses.filter((address) => !suppressed.has(address.trim().toLowerCase()));
}

/**
 * Who a reply to all goes to: `answered`, whom the reply goes to anyway, then the others the
 * message was `addressed` to and those it was `copied` to, each where the message had them. The
 * first that one message may go to, and how many more there were.
 */
async function everyone(
	box: OpenMailbox,
	answered: string[],
	addressed: string[],
	copied: string[],
): Promise<OpenedMessage["replyAll"]> {
	const seen = new Set(answered.map(normalTarget));
	const fresh = (address: string) => {
		const target = normalTarget(address);
		if (target === null || seen.has(target)) return [];
		seen.add(target);
		return [target];
	};
	const others = addressed.flatMap(fresh);
	const inCc = new Set(copied.flatMap(fresh));
	if (others.length + inCc.size === 0) return null;

	const { workspaceId } = box.member.membership;
	const own = new Set((await ownAddresses(workspaceId, box.id)).map(normalTarget));
	const people = [...answered, ...others, ...inCc].filter(
		(address) => !own.has(normalTarget(address)),
	);
	// Those the reply goes to anyway are asked about too: one of them would have it refused as well.
	const writable = await writableAmong(workspaceId, people);
	const anyway = new Set(answered);
	if (writable.every((address) => anyway.has(address))) return null;
	const kept = writable.slice(0, MAX_RECIPIENTS);
	const left = writable.length - kept.length;
	const to = kept.filter((address) => !inCc.has(address));
	const cc = kept.filter((address) => inCc.has(address));
	// A message needs someone in To, as when the mailbox itself wrote what it answers.
	return to.length > 0 ? { to, cc, left } : { to: cc, cc: [], left };
}

const notFound = () =>
	new Response("Not found", { status: 404, headers: { "cache-control": "private, no-store" } });

const UNOPENED = "This message can't be opened on this server.";

/**
 * Runs an answer about one message, and answers plainly when its sealed mail doesn't open here, as
 * after `SECRETS_KEY` changed, rather than as any failure would. `json` for the API's answers.
 */
async function orUnopened(json: boolean, run: () => Promise<Response>): Promise<Response> {
	try {
		return await run();
	} catch (error) {
		if (!(error instanceof SealError)) throw error;
		console.error("mailbox: a message's sealed mail doesn't open", { reason: error.message });
		const headers = { "cache-control": "private, no-store" };
		return json
			? Response.json({ error: UNOPENED }, { status: 500, headers })
			: new Response(UNOPENED, {
					status: 500,
					headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
				});
	}
}

/** A message's raw mail, or null for anyone who can't see it. */
async function storedMail(slug: string, mailboxId: string, messageId: string) {
	const box = await openMailbox(slug, mailboxId);
	if (!box) return null;
	const row = await box.stub.get(messageId);
	if (!row) return null;
	const object = await rawMail(env).get(row);
	if (object) await noteRead(box, row, "message.read");
	return object;
}

/** The raw mail, as a download, or a 404 for anyone who can't see it. */
export async function originalMessage(
	slug: string,
	mailboxId: string,
	messageId: string,
): Promise<Response> {
	return orUnopened(false, async () => {
		const object = await storedMail(slug, mailboxId, messageId);
		if (!object) return notFound();
		return new Response(object.body, {
			headers: {
				"content-type": "message/rfc822",
				"content-length": String(object.size),
				// Never shown in the browser: a message can hold anything.
				"content-disposition": 'attachment; filename="message.eml"',
				"cache-control": "private, no-store",
			},
		});
	});
}

/**
 * One of a message's attachments, by its place among them as `attachments` lists them, for a caller
 * who may read the mailbox; null for anyone else, and for a place that holds nothing. A file over
 * `maxBytes` isn't given, only its size, and isn't noted as read.
 */
export async function openAttachment(
	slug: string,
	mailboxId: string,
	messageId: string,
	index: number,
	maxBytes = Number.POSITIVE_INFINITY,
	internal: InternalKeyAccess = {},
): Promise<SentFile | { tooLarge: number } | null> {
	if (!Number.isSafeInteger(index) || index < 0) return null;
	const box = await openMailbox(slug, mailboxId, { internal });
	if (!box) return null;
	const row = await box.stub.get(messageId);
	if (!row) return null;
	const object = await rawMail(env).get(row);
	if (!object) return null;
	const email = await PostalMime.parse(object.body);
	const attachment = email.attachments[index];
	if (!attachment) return null;
	const { content } = attachment;
	const bytes =
		typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
	if (bytes.byteLength > maxBytes) return { tooLarge: bytes.byteLength };
	await noteRead(box, row, "attachment.read");
	return { name: attachment.filename, type: attachment.mimeType, bytes };
}

/**
 * One of a message's attachments as a download, by its place as the path gives it, or a 404 for
 * anyone who can't see it, the same as for a message that isn't there.
 */
export async function messageAttachment(
	slug: string,
	mailboxId: string,
	messageId: string,
	place: string,
): Promise<Response> {
	return orUnopened(false, async () => {
		const file = /^\d{1,4}$/.test(place)
			? await openAttachment(slug, mailboxId, messageId, Number(place))
			: null;
		return file && "bytes" in file ? fileDownload(file) : notFound();
	});
}

/**
 * A message's HTML, cleaned, as a page for the sandboxed frame in its page, or a 404 for anyone who
 * can't see it and for a message without HTML. Remote images load only with `images=1`.
 */
export async function messageHtml(
	slug: string,
	mailboxId: string,
	messageId: string,
	url: URL,
): Promise<Response> {
	return orUnopened(false, async () => {
		const object = await storedMail(slug, mailboxId, messageId);
		if (!object) return notFound();
		// Attachments stay bytes: only the inline images the HTML names are made text, as needed.
		const email = await PostalMime.parse(object.body);
		if (!email.html) return notFound();
		const images = url.searchParams.get("images") === "1";
		return new Response(await cleanHtml(email.html, email.attachments, { images }), {
			headers: {
				"content-type": "text/html; charset=utf-8",
				// Its own policy, so the app's, which allows its scripts, never applies to it.
				"content-security-policy": framePolicy({ images }),
				"cache-control": "private, no-store",
				// The frame's address names the workspace, mailbox and message.
				"referrer-policy": "no-referrer",
				"cross-origin-resource-policy": "same-origin",
				// Looking up a link's host would tell the sender's name server the message was opened.
				"x-dns-prefetch-control": "off",
			},
		});
	});
}

function answer(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

/** The same whether the mailbox doesn't exist or the caller can't see it. */
const notFoundJson = () => answer({ ok: false, error: "Not found" }, 404);

/** Where a page starts, from `beforeAt` and `beforeId` in a URL, or null for the first. */
function messageCursor(url: URL): MessageCursor | null {
	const at = Number(url.searchParams.get("beforeAt"));
	const id = url.searchParams.get("beforeId");
	return id && Number.isSafeInteger(at) && at >= 0 && id.length <= 100
		? { arrivedAt: at, id }
		: null;
}

/** A page of a mailbox, for `GET /api/mail/<workspace>/<mailbox>`. */
export async function mailboxAnswer(slug: string, mailboxId: string, url: URL): Promise<Response> {
	const page = await listMessages(slug, mailboxId, messageCursor(url));
	if (!page) return notFoundJson();
	return answer({ ...page, storage: await mailboxStorage(slug, mailboxId, { people: false }) });
}

/**
 * A page of a mailbox's threads, for `GET /api/mail/<workspace>/<mailbox>/threads`, or of those
 * that `q` finds.
 */
export async function threadsAnswer(slug: string, mailboxId: string, url: URL): Promise<Response> {
	const at = Number(url.searchParams.get("beforeAt"));
	const id = url.searchParams.get("beforeId");
	const before =
		id && Number.isSafeInteger(at) && at >= 0 && id.length <= 100 ? { latestAt: at, id } : null;
	const query = url.searchParams.get("q")?.slice(0, MAX_QUERY_SENT) || null;
	const page = await listThreads(slug, mailboxId, before, query);
	return page ? answer(page) : notFoundJson();
}

/** A page of a thread, for `GET /api/mail/<workspace>/<mailbox>/threads/<thread>`. */
export async function threadAnswer(
	slug: string,
	mailboxId: string,
	threadId: string,
	url: URL,
): Promise<Response> {
	const thread = await openThread(slug, mailboxId, threadId, messageCursor(url));
	return thread ? answer(thread) : notFoundJson();
}

/** One message, for `GET /api/mail/<workspace>/<mailbox>/<message>`. */
export async function messageAnswer(
	slug: string,
	mailboxId: string,
	messageId: string,
): Promise<Response> {
	return orUnopened(true, async () => {
		const message = await openMessage(slug, mailboxId, messageId);
		return message ? answer(message) : notFoundJson();
	});
}

/**
 * Puts a message in the Trash, for `DELETE /api/mail/<workspace>/<mailbox>/<message>`. Anyone who
 * may read the mailbox may, as it can be restored; only a person, never an agent's key. Mail this
 * mailbox hasn't sent yet never goes in the Trash, so that it can't go out later from there.
 */
export async function deleteMessageAnswer(
	request: Request,
	slug: string,
	mailboxId: string,
	messageId: string,
): Promise<Response> {
	// A session cookie comes along wherever a request is from, so ask where that is.
	if (request.headers.get("origin") !== appOrigin()) {
		return answer({ ok: false, error: "Not allowed from there" }, 403);
	}
	const box = await openPeopleMailbox(slug, mailboxId);
	if (!box) return notFoundJson();
	const { memberId, role } = box.member.membership;
	if (await box.stub.trash(messageId, memberId)) return answer({ ok: true });
	// Missing, in the Trash already, or not sent yet. Mail not sent yet never goes in the Trash, and
	// Move to Trash never deletes it: Discard or Reject ends it. An owner or admin may still delete it
	// for good, when asked so in so many words, as a message some recipients have already received
	// can't be discarded; one being sent can't be removed at all.
	const message = await box.stub.get(messageId);
	if (!message) return notFoundJson();
	const sending = stateOf(message.sending) === "sending";
	const forGood = new URL(request.url).searchParams.get("forGood") === "1";
	if (forGood && !sending && isAdminRole(role)) {
		return (await box.stub.remove(messageId, memberId)) ? answer({ ok: true }) : notFoundJson();
	}
	return answer(
		{
			ok: false,
			error: unsentRefusal(message.sending),
			canDeleteForGood: !sending && isAdminRole(role),
		},
		409,
	);
}

/** The state of a message's sending, as its summary holds it. */
function stateOf(sending: string | null): unknown {
	try {
		return sending ? (JSON.parse(sending) as { state?: unknown }).state : null;
	} catch {
		return null;
	}
}

/** Why mail not sent yet can't go in the Trash, and what ends it instead. */
export function unsentRefusal(sending: string | null): string {
	const state = stateOf(sending);
	if (state === "sending") return "It is being sent right now, so it can't be removed.";
	if (state === "held") {
		return "It isn't sent yet, so it can't go to the Trash. It waits for approval: Reject it instead.";
	}
	return "It isn't sent yet, so it can't go to the Trash. Discard it instead.";
}

/** A mailbox as a person who may read it opens it, never with an agent's key. */
async function openPeopleMailbox(slug: string, mailboxId: string) {
	if (bearsKey(getRequestHeaders())) return null;
	const box = await openMailbox(slug, mailboxId, { people: true });
	if (!box || !isPersonRole(box.member.membership.role)) return null;
	return box;
}

/** How many messages the Trash page lists. */
const TRASH_SHOWN = 100;

/** The Trash, for `GET /api/mail/<workspace>/<mailbox>/trash`. People only. */
export async function trashAnswer(slug: string, mailboxId: string): Promise<Response> {
	const page = await trashPage(slug, mailboxId);
	return page ? answer(page) : notFoundJson();
}

/** What a mailbox's Trash holds, as its page shows it, for a person who may read the mailbox. */
export async function trashPage(slug: string, mailboxId: string) {
	const box = await openPeopleMailbox(slug, mailboxId);
	if (!box) return null;
	const { messages, count, bytes, listedAt } = await box.stub.trashed(TRASH_SHOWN);
	return {
		name: box.name,
		listedAt,
		count,
		bytes,
		keptDays: TRASH_MS / (24 * 60 * 60 * 1000),
		messages: messages.map((row) => ({
			id: row.id,
			threadId: row.threadId,
			from: sender(row.from),
			subject: threadSubject(decoded(row.subject)),
			arrivedAt: row.arrivedAt,
			trashedAt: row.trashedAt,
			// What came with an import is emptied by an owner, never after the 30 days by itself.
			purgedAt: row.fromImport ? null : row.trashedAt + TRASH_MS,
			size: row.size,
		})),
	};
}

/** Exported for the parity test (page-parity.test.ts), not for other modules. */
const trashId = () => v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(100));
// Fields it does not know are dropped, as every other action here does: a page from a newer or
// older release than the server still restores and empties its Trash (WEB-366).
export const trashAction = oneOfShapes("action", {
	restore: zodObject({ action: v.literal("restore"), id: trashId() }),
	"delete-forever": zodObject({ action: v.literal("delete-forever"), id: trashId() }),
	// `listedAt`: when the page showing the Trash was listed; only what was there then goes.
	empty: zodObject({
		action: v.literal("empty"),
		listedAt: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
	}),
});

/**
 * Restores a message from the Trash, or deletes from it for good, for
 * `POST /api/mail/<workspace>/<mailbox>/trash`. Anyone who may read restores; only an owner or
 * admin deletes for good.
 */
export async function changeTrashAnswer(
	request: Request,
	slug: string,
	mailboxId: string,
): Promise<Response> {
	if (request.headers.get("origin") !== appOrigin()) {
		return answer({ ok: false, error: "Not allowed from there" }, 403);
	}
	const box = await openPeopleMailbox(slug, mailboxId);
	if (!box) return notFoundJson();
	const parsed = v.safeParse(trashAction, await request.json().catch(() => null));
	if (!parsed.success)
		return answer({ ok: false, error: "That isn't something the Trash does." }, 400);
	const action = parsed.output;
	const { memberId, role } = box.member.membership;
	if (action.action === "restore") {
		return (await box.stub.restore(action.id)) ? answer({ ok: true }) : notFoundJson();
	}
	if (!isAdminRole(role)) {
		return answer({ ok: false, error: "Only an owner or admin can delete mail for good." }, 403);
	}
	if (action.action === "delete-forever") {
		return (await box.stub.deleteForever(action.id, memberId))
			? answer({ ok: true })
			: notFoundJson();
	}
	// A page from before `listedAt` existed would empty everything, mail trashed after it was shown
	// included (WEB-366). It is asked to reload instead.
	if (action.listedAt === undefined) {
		return answer(
			{
				ok: false,
				error: "This page was opened before an update. Reload the page to empty the Trash.",
			},
			409,
		);
	}
	const left = await box.stub.purgeTrash(true, memberId, action.listedAt);
	return answer({ ok: true, more: left === "more" });
}
