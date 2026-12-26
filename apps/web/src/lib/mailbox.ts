import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Delivery } from "./delivery";
import type { SendStatus, SentContext } from "./outbox";

/** Someone named in a message's headers. The name is decoded; either part may be empty. */
export interface Person {
	name: string;
	address: string;
}

export interface ListedMessage {
	id: string;
	/** The thread it is in. */
	threadId: string;
	arrivedAt: number;
	from: Person | null;
	subject: string;
	/**
	 * The domain of the From's address, when Cloudflare's DMARC check proved that domain sent it.
	 * The name in front of the address proves nothing, so this is what to show beside the proof.
	 */
	verifiedDomain: string | null;
	size: number;
	/**
	 * For a message the mailbox got, the address it came to, lower case, as the envelope had it:
	 * which of the mailbox's addresses it was for, whatever its To says. Empty for one it sent.
	 */
	cameTo: string[];
	/** For a message this mailbox sent, rather than one it got. */
	sent: SentInfo | null;
}

/** Who sent a message from the mailbox, and what became of it. */
export interface SentInfo {
	/** Their name, while they are in the workspace. */
	by: string | null;
	/** Whether whoever reads it wrote it. */
	mine: boolean;
	status: SendStatus | null;
	/** For one that waited for approval, who approved it, named while they are in the workspace. */
	approval: { by: string | null } | null;
	/**
	 * What its recipients' mail servers did with it, by address, as the provider's delivery events
	 * said. Empty until one arrives, and for a provider that sends none.
	 */
	deliveries: Delivery[];
	/** How many addresses it went to, counted once each; 0 when that isn't known. */
	recipients: number;
	/** What its writer said it was for: their own words, never proof. */
	context: SentContext | null;
}

/** A message an agent wrote that waits for a person to approve it. */
export interface AwaitingMessage {
	id: string;
	threadId: string;
	subject: string;
	/** The agent's name, while it is in the workspace. */
	by: string | null;
	arrivedAt: number;
}

/** Where a listing goes on from. */
export interface MessageCursor {
	arrivedAt: number;
	id: string;
}

export interface MailboxPage {
	name: string;
	messages: ListedMessage[];
	/** Where the next, older page starts, or null when there is none. */
	next: MessageCursor | null;
}

export interface ListedThread {
	id: string;
	/** When its newest message arrived. */
	latestAt: number;
	/** How many messages it has. */
	count: number;
	/**
	 * Its newest message's subject, like the proved domain beside it, without "Re:", list tags and
	 * their kin. Those are what may differ between a thread's messages, so the words are the same
	 * whoever wrote which of them.
	 */
	subject: string;
	/** Who wrote in it, each once, in the order they first wrote. The first few only. */
	senders: Person[];
	/** As `verifiedDomain` in a listing, for its newest message. */
	latestVerifiedDomain: string | null;
	/** Whether mail came in that the person looking hasn't read. Always false for an agent. */
	unread: boolean;
}

/** Where a listing of threads goes on from. */
export interface ThreadCursor {
	latestAt: number;
	id: string;
}

export interface ThreadsPage {
	name: string;
	/** The addresses the mailbox may send from, lower case: its own, on a proved domain. */
	from: string[];
	/**
	 * The messages waiting for approval, the oldest first, and how many there are. Only on the
	 * first page, when not searching.
	 */
	awaiting: { count: number; messages: AwaitingMessage[] } | null;
	threads: ListedThread[];
	/** Where the next page, of threads with older news, starts, or null when there is none. */
	next: ThreadCursor | null;
}

export interface ThreadPage {
	/** The mailbox's name. */
	mailbox: string;
	/** As in `ThreadsPage`. */
	from: string[];
	/** As in `ListedThread`. */
	subject: string;
	/** How many messages the whole thread has. */
	count: number;
	/** A page of them, oldest first. The first page has the newest. */
	messages: ListedMessage[];
	/** Where the page before this one, of older messages, starts, or null when there is none. */
	older: MessageCursor | null;
	/** The newest message on this page, opened. */
	latest: OpenedMessage | null;
}

export interface OpenedMessage {
	id: string;
	/** The thread it is in. */
	threadId: string;
	arrivedAt: number;
	size: number;
	from: Person | null;
	to: Person[];
	cc: Person[];
	subject: string;
	/** The Date header as sent, or null when there is none. */
	date: string | null;
	/** As in a listing. */
	verifiedDomain: string | null;
	/** Cloudflare's DMARC verdict as it gave it, such as "fail" or "none", or null. */
	dmarc: string | null;
	/** The text, made from the HTML when the message has no text of its own. */
	text: string;
	/** True when the text was cut short to keep the page small. */
	textCut: boolean;
	/** The message has an HTML version, shown in a sandboxed frame from `htmlUrl`. */
	hasHtml: boolean;
	/** Its HTML seems to load images from elsewhere, which show only when asked for. */
	remoteImages: boolean;
	/**
	 * Its remote images show without asking, as the reader allowed the domain it was proved to come
	 * from (`lib/images.ts`). False when it has none to show, and always for an agent's key.
	 */
	imagesAllowed: boolean;
	/** Its HTML is too long to show in full, so the frame shows the start of it. */
	htmlCut: boolean;
	attachments: { name: string | null; type: string; size: number }[];
	/** As in a listing. */
	sent: SentInfo | null;
	/**
	 * What a reply starts with: who it goes to, its subject, and which of the mailbox's addresses it
	 * goes from, which is null when the mailbox has none it may send from.
	 */
	reply: {
		senderDomain?: string | null;
		to: string[];
		cc: string[];
		subject: string;
		from: string | null;
	};
	/**
	 * Who a person's reply to all goes to: those the reply goes to and everyone else the message was
	 * to or copied to, each once, without the mailbox's own addresses. `left` is how many more
	 * there were than one message may go to. Null when there is nobody but those the reply goes to,
	 * and always for an agent's key, whose reply already keeps those the message was copied to.
	 */
	replyAll: { to: string[]; cc: string[]; left: number } | null;
}

/** The most of a query that is sent. Search itself looks at less. */
export const MAX_QUERY_SENT = 1000;

// Functions, so that the pages, where the validators are taken out, keep none of zod.
const Id = () => z.string().min(1).max(100);
const Slug = () => z.string().min(1).max(100);

/** A page of a mailbox's messages, newest first, or null when the caller can't see it. */
export const getMailbox = createServerFn({ method: "GET" })
	.validator(
		z.object({
			workspace: Slug(),
			mailbox: Id(),
			before: z.object({ arrivedAt: z.number().int().nonnegative(), id: Id() }).nullable(),
		}),
	)
	.handler(async ({ data }): Promise<MailboxPage | null> => {
		const { listMessages } = await import("#/server/mailbox/read");
		return listMessages(data.workspace, data.mailbox, data.before);
	});

/** How much a mailbox holds of its limit, and whether it is turning mail away; null as for a page. */
export const getMailboxStorage = createServerFn({ method: "GET" })
	.validator(z.object({ workspace: Slug(), mailbox: Id() }))
	.handler(async ({ data }) => {
		const { mailboxStorage } = await import("#/server/mailbox/read");
		return mailboxStorage(data.workspace, data.mailbox);
	});

/**
 * A page of a mailbox's threads, the newest news first, or of those a query finds. Null when the
 * caller can't see the mailbox.
 */
/** What a mailbox's Trash holds, for a person who may read the mailbox. */
export const getTrash = createServerFn({ method: "GET" })
	.validator(z.object({ workspace: z.string().min(1), mailbox: z.string().min(1) }))
	.handler(async ({ data }) => {
		const { trashPage } = await import("#/server/mailbox/read");
		return trashPage(data.workspace, data.mailbox);
	});

export type TrashPage = NonNullable<Awaited<ReturnType<typeof getTrash>>>;

/** Restores a message from the Trash, deletes one for good, or empties it. */
export async function changeTrash(
	workspace: string,
	mailbox: string,
	change: { action: "restore" | "delete-forever"; id: string } | { action: "empty" },
): Promise<{ ok: true; more?: boolean } | { ok: false; error: string }> {
	try {
		const response = await fetch(
			`/api/mail/${encodeURIComponent(workspace)}/${encodeURIComponent(mailbox)}/trash`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(change),
			},
		);
		if (response.status === 404) return { ok: false, error: "That message isn't in the Trash." };
		return (await response.json()) as { ok: true; more?: boolean } | { ok: false; error: string };
	} catch {
		return { ok: false, error: "That didn't reach the server. Try again." };
	}
}

/** Counted no further: the sidebar shows "99+" past it. */
export const UNREAD_SHOWN = 99;

/** The mailboxes a person may read, with how many threads hold mail new to them. */
export const getInboxes = createServerFn({ method: "GET" })
	.validator(z.string().min(1))
	.handler(async ({ data: slug }) => {
		const { readableMailboxes } = await import("#/server/mailbox/read");
		return readableMailboxes(slug);
	});

export type Inbox = NonNullable<Awaited<ReturnType<typeof getInboxes>>>[number];

export const getThreads = createServerFn({ method: "GET" })
	.validator(
		z.object({
			workspace: Slug(),
			mailbox: Id(),
			before: z.object({ latestAt: z.number().int().nonnegative(), id: Id() }).nullable(),
			query: z.string().max(MAX_QUERY_SENT).nullable(),
		}),
	)
	.handler(async ({ data }): Promise<ThreadsPage | null> => {
		const { listThreads } = await import("#/server/mailbox/read");
		return listThreads(data.workspace, data.mailbox, data.before, data.query || null);
	});

/** A page of a thread, or null when there is no such thread the caller can see. */
export const getThread = createServerFn({ method: "GET" })
	.validator(
		z.object({
			workspace: Slug(),
			mailbox: Id(),
			thread: Id(),
			before: z.object({ arrivedAt: z.number().int().nonnegative(), id: Id() }).nullable(),
		}),
	)
	.handler(async ({ data }): Promise<ThreadPage | null> => {
		const { openThread } = await import("#/server/mailbox/read");
		return openThread(data.workspace, data.mailbox, data.thread, data.before);
	});

/** One message, parsed, or null when there is no such message the caller can see. */
export const getMessage = createServerFn({ method: "GET" })
	.validator(z.object({ workspace: Slug(), mailbox: Id(), message: Id() }))
	.handler(async ({ data }): Promise<OpenedMessage | null> => {
		const { openMessage } = await import("#/server/mailbox/read");
		return openMessage(data.workspace, data.mailbox, data.message);
	});

/** Where a message is, to read or, for an owner or admin, to delete. */
export const messageUrl = (workspace: string, mailbox: string, message: string) =>
	`/api/mail/${encodeURIComponent(workspace)}/${encodeURIComponent(mailbox)}/${encodeURIComponent(message)}`;

/** Where a message's raw mail can be downloaded, for those who can see it. */
export const originalUrl = (workspace: string, mailbox: string, message: string) =>
	`${messageUrl(workspace, mailbox, message)}/original`;

/**
 * Where one of a message's attachments downloads from, by its place in `attachments`. It is always a
 * download, never a page: see `server/mailbox/download.ts`.
 */
export const attachmentUrl = (workspace: string, mailbox: string, message: string, index: number) =>
	`${messageUrl(workspace, mailbox, message)}/attachments/${index}`;

/**
 * Where a message's HTML is, as a page for a sandboxed frame. Remote images load only with
 * `images`, since loading them tells the sender the message was opened.
 */
export const htmlUrl = (workspace: string, mailbox: string, message: string, images = false) =>
	`${messageUrl(workspace, mailbox, message)}/html${images ? "?images=1" : ""}`;

/** Deletes a message, for an owner or admin. Says why when it couldn't. */
export async function deleteMessage(
	workspace: string,
	mailbox: string,
	message: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		const response = await fetch(messageUrl(workspace, mailbox, message), { method: "DELETE" });
		if (response.status === 404) {
			return { ok: false, error: "That message is gone already, or in the Trash." };
		}
		return (await response.json()) as { ok: true } | { ok: false; error: string };
	} catch {
		return { ok: false, error: "That didn't reach the server. Try again." };
	}
}
