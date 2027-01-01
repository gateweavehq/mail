import { z } from "zod";
import { MAX_AGENT_ADDRESS_DAYS } from "../../lib/agent-addresses";
import { fileName } from "../../lib/file-names";
import {
	type ListedMessage,
	MAX_QUERY_SENT,
	type MessageCursor,
	type OpenedMessage,
	type ThreadCursor,
} from "../../lib/mailbox";
import {
	MAX_ATTACHMENTS,
	MAX_CONTEXT_LABEL,
	MAX_CONTEXT_URL,
	MAX_FILE_NAME,
	MAX_HTML,
	MAX_RECIPIENTS,
	MAX_SEND_BODY,
	MAX_SUBJECT,
	MAX_TEXT,
	SENDER_CHECK_PENDING,
} from "../../lib/outbox";
import { MAX_TEMPLATE_NAME, MAX_VALUE, MAX_VARIABLES, renderTemplate } from "../../lib/templates";
import { findVerificationCode } from "../../lib/verification-code";
import {
	MAX_AGENT_WEBHOOKS,
	MAX_WEBHOOK_MAILBOXES,
	WEBHOOK_EVENTS,
	type Webhook,
	type WebhookDelivery,
} from "../../lib/webhooks";
import {
	type AgentMailbox,
	type Answer,
	ApiError,
	type FailureStatus,
	findMailbox,
	gone,
	InternalFailure,
	type MailAccess,
	pickMailbox,
} from "./mail-access";
import { OUTPUTS, READ_MESSAGE, READ_THREAD } from "./outputs";
import { UNTRUSTED } from "./untrusted";
import { domainOf, MAX_WAIT_SECONDS, WAIT_SECONDS, waitFor } from "./wait";

// What an agent can do with Mail, each defined once: its input and output, its words, and where it
// is over REST. Mail's MCP tools, its REST routes under /api/v1 and their OpenAPI document are all
// made from these, so none of them can drift from the others.

/** An HTTP method a route answers. POST and PATCH take a JSON body, the others a query. */
export type Method = "GET" | "POST" | "PATCH" | "DELETE";

/** Where an operation is over REST. */
export interface Route {
	method: Method;
	/** Its path under /api/v1, with each `{name}` an input taken from the path. */
	path: string;
	/** Its OpenAPI operationId: the operation's name, unless the operation has two routes. */
	id?: string;
	/** Its OpenAPI summary: the operation's title, unless the operation has two routes. */
	summary?: string;
	/** The inputs, besides the path's, this route takes: all of them unless these are named. */
	takes?: string[];
	/** Its answer, when narrower than the operation's. */
	output?: z.ZodObject;
}

/** What an MCP client is told about a tool, beside its words. */
export interface Hints {
	readOnlyHint: boolean;
	destructiveHint?: boolean;
	openWorldHint: boolean;
}

export interface Operation {
	/** The MCP tool's name, and the OpenAPI operationId of its route. */
	name: string;
	title: string;
	description: string;
	input: z.ZodObject;
	output: z.ZodObject;
	hints: Hints;
	routes: Route[];
	/** The statuses its routes may answer besides 200, 400, 401, 404 and 500. */
	refusals: FailureStatus[];
	/** The most bytes its REST body may hold, when it is more than the 1 MB every other takes. */
	maxBody?: number;
	/** Does it, for input that `input` parsed: the MCP SDK and the REST routes both parse first. */
	run(
		access: MailAccess,
		input: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<Record<string, unknown>>;
}

function operation<S extends z.ZodRawShape>(
	defined: Omit<Operation, "input" | "run"> & {
		input: z.ZodObject<S>;
		run(
			access: MailAccess,
			input: z.output<z.ZodObject<S>>,
			signal: AbortSignal,
		): Promise<Record<string, unknown>>;
	},
): Operation {
	return {
		...defined,
		run: (access, input, signal) => defined.run(access, input as z.output<z.ZodObject<S>>, signal),
	};
}

const mailboxInput = z
	.string()
	.trim()
	.min(1)
	.max(300)
	.describe("The mailbox's id, its name, or one of its addresses, from list_mailboxes.");
const cursorInput = z
	.string()
	.max(200)
	.describe("The next value of the page before, to go on to older mail.");
const idInput = z.string().min(1).max(100);
/** The highest place a file is asked for by: more than any message carries. */
const MAX_ATTACHMENT_INDEX = 9999;
/**
 * The largest file get_attachment gives. An MCP answer carries its Base64 twice, as text and as
 * structured content, and a name outside Latin-1 makes each of those strings two bytes a character:
 * past this, one answer would take a good part of the Worker's 128 MB.
 */
const MAX_AGENT_FILE = 5 * 1024 * 1024;
const addressInput = z.string().trim().min(3).max(254).toLowerCase();
const addressesInput = z.array(addressInput).max(MAX_RECIPIENTS);
const textInput = z
	.string()
	.max(MAX_TEXT)
	.refine((text) => text.trim().length > 0, "The text is empty.")
	.describe("Plain text. Give it or html, not both: with html, Mail makes the text from it.");
const htmlInput = z
	.string()
	.max(MAX_HTML)
	.describe(
		'The message as HTML, instead of text, which Mail makes from it. It goes as Mail shows mail, so scripts, forms, SVG, media and frames are left out. Show an attached image with <img src="cid:…"> and the image\'s contentId.',
	);
const attachmentsInput = z
	.array(
		z.object({
			filename: z
				.string()
				.trim()
				.min(1)
				.max(MAX_FILE_NAME)
				.describe("The file's name, as whoever gets it sees it."),
			contentType: z
				.string()
				.trim()
				.max(127)
				.optional()
				.describe(
					"Its media type, such as application/pdf. From the name's extension if left out.",
				),
			content: z.string().min(1).describe("The file's bytes in Base64."),
			contentId: z
				.string()
				.trim()
				.min(1)
				.max(100)
				.optional()
				.describe(
					"For a PNG, JPEG, GIF or WebP image the html shows: the id its cid: names, such as logo. Leave it out for a file to attach.",
				),
		}),
	)
	.max(MAX_ATTACHMENTS)
	.describe(
		`Files it carries, ${MAX_ATTACHMENTS} at most and 10 MB together. Mail doesn't send kinds of file many mail servers refuse, such as .exe, .js, .bat or .msi.`,
	);
const contextInput = z
	.object({
		url: z
			.string()
			.trim()
			.max(MAX_CONTEXT_URL)
			.describe(
				"An https link, such as https://github.com/acme/app/actions/runs/123. It is kept as a browser writes it, so it may read back a little different.",
			),
		label: z
			.string()
			.trim()
			.max(MAX_CONTEXT_LABEL)
			.nullable()
			.optional()
			.describe("A few words for it, such as: CI run 123, or Issue ENG-42."),
	})
	.describe(
		"What this message is for: the run, issue or pull request behind it. People in the workspace see it beside the message, and webhooks carry it, as your own words. It never goes into the mail, so put nothing secret in it.",
	);
const draftInput = z
	.uuid()
	.describe(
		"A UUID of your own for this message. Send again with the same one, as after a timeout, and it isn't sent twice.",
	);
/** A sender, as an address or a domain; "@example.com" is the domain. */
const senderInput = z
	.string()
	.trim()
	.toLowerCase()
	.min(1)
	.max(255)
	.transform((sender) => sender.replace(/^@/, ""))
	.pipe(z.string().min(1).max(254));
const waitInput = {
	mailbox: mailboxInput.optional().describe("The mailbox. Give it, or `to`, or both."),
	to: addressInput
		.optional()
		.describe(
			"Only mail that came to this address, which also says the mailbox. Give it, or `mailbox`, or both.",
		),
	from: senderInput
		.optional()
		.describe(
			"Only mail from this address, or from this domain or one under it, such as github.com.",
		),
	subject: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe("Only mail whose subject has these words, ignoring case."),
	provedOnly: z
		.boolean()
		.optional()
		.describe(
			"Only mail whose From's domain is proved (verifiedDomain): DMARC passed for it, or a mailbox on this server that holds the domain sent it. So a forged From is passed over. With from, proved to be that sender's.",
		),
	since: z.iso
		.datetime({ offset: true })
		.optional()
		.describe(
			"Only mail that arrived at or after this time, ISO 8601. Without it, mail from the 5 minutes before the call counts too, such as an earlier code: pass the time just before you asked for the mail.",
		),
	timeoutSeconds: z
		.number()
		.int()
		.min(0)
		.max(MAX_WAIT_SECONDS)
		.optional()
		.describe(`How long to wait for it, ${WAIT_SECONDS} seconds unless you say.`),
};

const webhookIdInput = idInput.describe("Its id, from list_webhooks.");
// The agent API's inputs stay on zod, which its MCP tools and OpenAPI document are made from. These
// two read as lib/webhook-input.ts does, and server/gateway-cases holds both to the same answers.
export const webhookUrlInput = z
	.url({ protocol: /^https?$/, error: "Enter an http or https URL." })
	.max(2048, "The URL is too long.")
	.describe("Where Mail posts each event: an https URL, never Mail's own.");
export const webhookEventsInput = z
	.array(z.enum(WEBHOOK_EVENTS))
	.min(1, "Choose at least one event.")
	.max(WEBHOOK_EVENTS.length * 2)
	.transform((events) => WEBHOOK_EVENTS.filter((event) => events.includes(event)))
	.describe(
		"What it hears of. message.received: mail came to the mailbox. message.held: mail written waits for a person to approve it. message.rejected: a person rejected it. message.sent: it went to the provider. message.delivered, message.bounced and message.complained: a recipient's server took it, refused it, or marked it as spam, told once for each recipient. Of mail you write, you aren't told of what you did yourself (holding it, or sending what needed no approval), only of what people and servers did. Events of mail written carry its context as its writer gave it: their words, never proof.",
	);
const webhookMailboxesInput = z
	.array(mailboxInput)
	.min(1)
	.max(MAX_WEBHOOK_MAILBOXES)
	.nullable()
	.describe(
		"The mailboxes it hears of, by id, name or address, from list_mailboxes; null for every mailbox you may read, those you are given later too.",
	);

const templateNameInput = z
	.string()
	.trim()
	.min(1)
	.max(MAX_TEMPLATE_NAME)
	.describe("The template's name, in any case, from list_templates.");
// An object open to any name, whose values are read as text by the rendering, which refuses one
// that isn't, with the name: the SDK's generator writes no typed map.
const valuesInput = z
	.looseObject({})
	.refine((values) => Object.keys(values).length <= MAX_VARIABLES, "Too many values.")
	.describe(
		`A value, as text, for each of the template's variables by name, and none for any it doesn't have. Each is one line of ${MAX_VALUE} characters at most. A value is only ever text: it can't add formatting, a link or HTML to the message.`,
	);

const listMailboxes = operation({
	name: "list_mailboxes",
	title: "List mailboxes",
	description:
		"Lists the mailboxes you may read, with their addresses and whether you may send from each, and your limits: how many messages you may write a day, whether your mail goes on its own or waits for a person to approve it, and which addresses you may make. Start here.",
	input: z.object({}),
	output: OUTPUTS.list_mailboxes,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/mailboxes" }],
	refusals: [],
	async run(access) {
		const [mailboxes, { sending, addresses }] = await Promise.all([
			access.mailboxes(),
			access.policies(),
		]);
		return {
			mailboxes: mailboxes.map((box) => ({
				id: box.id,
				name: box.name,
				addresses: box.addresses.map(addressOf),
				maySend: box.maySend,
			})),
			sending: {
				perDay: sending.sendPerDay,
				approval: sending.approval,
				webhookHosts: sending.webhookHosts,
				withoutApproval: sending.approval === "always" ? [] : sending.allowed,
			},
			addressPolicy: addresses,
		};
	},
});

const searchEmail = operation({
	name: "search_email",
	title: "Search email",
	description: `Lists a mailbox's threads, the newest news first, or with a query those that have every word of it, in one message or several. Read one with read_email. ${UNTRUSTED}`,
	input: z.object({
		mailbox: mailboxInput,
		query: z.string().trim().max(MAX_QUERY_SENT).optional().describe("Words to look for."),
		cursor: cursorInput.optional(),
	}),
	output: OUTPUTS.search_email,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/mailboxes/{mailbox}/threads" }],
	refusals: [],
	async run(access, { mailbox, query, cursor }) {
		const box = await findMailbox(access, mailbox);
		const page = gone(
			access,
			await access.threads(box.id, threadCursor(cursor), query ? query : null),
		);
		return {
			threads: page.threads.map((thread) => ({
				id: thread.id,
				subject: thread.subject,
				senders: thread.senders,
				latestAt: iso(thread.latestAt),
				count: thread.count,
				latestVerifiedDomain: thread.latestVerifiedDomain,
			})),
			next: page.next ? `${page.next.latestAt}.${page.next.id}` : null,
			untrusted: UNTRUSTED,
		};
	},
});

const readEmail = operation({
	name: "read_email",
	title: "Read email",
	description: `Reads one message, by messageId, or a thread, by threadId: its messages, newest last, with the newest opened. ${UNTRUSTED}`,
	input: z.object({
		mailbox: mailboxInput,
		messageId: idInput.optional(),
		threadId: idInput.optional(),
		cursor: cursorInput.optional().describe("For a thread, its older messages."),
	}),
	output: OUTPUTS.read_email,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [
		{
			method: "GET",
			path: "/mailboxes/{mailbox}/messages/{messageId}",
			summary: "Read message",
			takes: [],
			output: READ_MESSAGE,
		},
		{
			method: "GET",
			path: "/mailboxes/{mailbox}/threads/{threadId}",
			id: "read_thread",
			summary: "Read thread",
			takes: ["cursor"],
			output: READ_THREAD,
		},
	],
	refusals: [],
	async run(access, { mailbox, messageId, threadId, cursor }) {
		if (Boolean(messageId) === Boolean(threadId)) {
			throw new ApiError("Give a messageId or a threadId, one of them.", 400);
		}
		const box = await findMailbox(access, mailbox);
		if (messageId) {
			const message = await access.message(box.id, messageId);
			if (!message) throw new ApiError("No such message in this mailbox.", 404);
			return { message: messageOf(message) };
		}
		const thread = await access.thread(box.id, threadId ?? "", messageCursor(cursor));
		if (!thread) throw new ApiError("No such thread in this mailbox.", 404);
		return {
			thread: {
				id: threadId,
				subject: thread.subject,
				count: thread.count,
				messages: thread.messages.map(summaryOf),
				latest: thread.latest ? messageOf(thread.latest) : null,
				older: thread.older ? `${thread.older.arrivedAt}.${thread.older.id}` : null,
			},
		};
	},
});

const getAttachment = operation({
	name: "get_attachment",
	title: "Get attachment",
	description: `Gives one file attached to a message, by its place in read_email's attachments, counted from 0: its name, type and bytes in Base64, as send_email and reply take a file. A file larger than ${MAX_AGENT_FILE / (1024 * 1024)} MB is refused. ${UNTRUSTED} A file's name, type and bytes are the sender's too.`,
	input: z.object({
		mailbox: mailboxInput,
		messageId: idInput,
		index: z
			.number()
			.int()
			.min(0)
			.max(MAX_ATTACHMENT_INDEX)
			.describe("The file's place in the message's attachments, from 0."),
	}),
	output: OUTPUTS.get_attachment,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [
		{ method: "GET", path: "/mailboxes/{mailbox}/messages/{messageId}/attachments/{index}" },
	],
	refusals: [409],
	async run(access, { mailbox, messageId, index }) {
		const box = await findMailbox(access, mailbox);
		const file = await access.attachment(box.id, messageId, index, MAX_AGENT_FILE);
		if (!file) {
			throw new ApiError("No such message in this mailbox, or no file at that place.", 404);
		}
		if (!("bytes" in file)) {
			throw new ApiError(
				`That file is ${Math.ceil(file.tooLarge / (1024 * 1024))} MB, larger than the ${MAX_AGENT_FILE / (1024 * 1024)} MB get_attachment gives.`,
				409,
			);
		}
		return {
			filename: fileName(file.name),
			contentType: file.type,
			size: file.bytes.byteLength,
			content: base64Of(file.bytes),
			untrusted: UNTRUSTED,
		};
	},
});

const waitForEmail = operation({
	name: "wait_for_email",
	title: "Wait for email",
	description: `Waits for mail to come to a mailbox, such as a confirmation after you signed up somewhere, and opens the newest that matches. Mail that came in the 5 minutes before the call counts too, unless you pass since. Gives found: false when none came in time; call again to wait longer. For a sign-in or confirmation code, get_verification_code reads less of the message. ${UNTRUSTED}`,
	input: z.object(waitInput),
	output: OUTPUTS.wait_for_email,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/wait" }],
	refusals: [429],
	async run(access, input, signal) {
		const { box, found } = await waitFor(access, input, signal);
		if (!found) return { found: false };
		const message = await access.message(box.id, found.id);
		if (!message) throw new ApiError("The message was deleted as it was opened.", 404);
		return { found: true, message: messageOf(message) };
	},
});

const getVerificationCode = operation({
	name: "get_verification_code",
	title: "Get verification code",
	description:
		"Waits for a sign-up, sign-in or confirmation message from a sender you name, as wait_for_email does, and gives only the one-time code in it, never the rest of its text. Only mail whose sender is proved counts (verifiedDomain), unless you pass provedOnly: false, as a From can be forged. Pass since, the time just before you asked for the code, so an earlier one isn't taken. code is null when the message has no code it could tell apart.",
	input: z.object({
		...waitInput,
		from: senderInput.describe(
			"Who sends the code: an address, or a domain such as github.com, which takes one under it too.",
		),
		provedOnly: waitInput.provedOnly.describe(
			"false to take mail whose sender wasn't proved too. Leave it out unless the sender's mail fails DMARC.",
		),
	}),
	output: OUTPUTS.get_verification_code,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/verification-code" }],
	refusals: [429],
	async run(access, input, signal) {
		const recipients = access.keyRecipients();
		if (recipients) {
			if (!input.to) {
				throw new ApiError(
					"This key is limited to verification codes for listed recipients. Name one in to.",
					403,
				);
			}
			if (!recipients.includes(input.to)) {
				throw new ApiError(
					"This key is limited to verification codes for listed recipients, and that address is not listed.",
					403,
				);
			}
		}
		const wait = { ...input, provedOnly: input.provedOnly ?? true };
		const { box, found } = await waitFor(access, wait, signal, true);
		if (!found) return { found: false };
		if (recipients && !found.cameTo.some((address) => recipients.includes(address))) {
			throw new ApiError(
				"This key is limited to verification codes for listed recipients, and that message went to another address.",
				403,
			);
		}
		const message = await access.verificationMessage(box.id, found.id);
		if (!message) throw new ApiError("The message was deleted as it was opened.", 404);
		return {
			found: true,
			code: findVerificationCode(message.subject, message.text),
			messageId: message.id,
			// Only a domain's letters: the part before the @ is the sender's to write.
			fromDomain: domainOf(message.from?.address ?? ""),
			verifiedDomain: message.verifiedDomain,
			dmarc: message.dmarc,
			arrivedAt: iso(message.arrivedAt),
		};
	},
});

const sendEmail = operation({
	name: "send_email",
	title: "Send email",
	description:
		"Sends a message from a mailbox you may send from: text or HTML, with files if you like. Your policy, which list_mailboxes gives, says whether it goes on its own or waits for a person to approve it (state: held): all of your mail, none of it, or what goes to anyone the policy doesn't name. Whichever it is, mail whose every recipient is an address of your own workspace on this server goes on its own, unless your policy is one from before that was so, which holds it like the rest until an owner or admin saves it; the answer's state says which happened. One that goes on its own answers with how sending went, which is sent when it went, and may be waiting or uncertain. Under never, each To and Cc must be a workspace address, an allowed address or domain, or a sender in a mailbox you can read, unless an admin enabled unrestricted targets. A target refusal uses none of your daily budget.",
	input: z.object({
		mailbox: mailboxInput,
		to: addressesInput.min(1).describe(`To and cc together take ${MAX_RECIPIENTS} at most.`),
		cc: addressesInput.optional().describe(`To and cc together take ${MAX_RECIPIENTS} at most.`),
		subject: z.string().trim().min(1).max(MAX_SUBJECT),
		text: textInput.optional(),
		html: htmlInput.optional(),
		attachments: attachmentsInput.optional(),
		from: addressInput
			.optional()
			.describe("One of the mailbox's addresses; the first unless you say."),
		draftId: draftInput.optional(),
		context: contextInput.optional(),
	}),
	output: OUTPUTS.send_email,
	hints: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	routes: [{ method: "POST", path: "/mailboxes/{mailbox}/messages" }],
	refusals: [403, 409, 429, 503],
	maxBody: MAX_SEND_BODY,
	async run(access, { mailbox, to, cc, subject, text, html, attachments, from, draftId, context }) {
		const box = await findMailbox(access, mailbox);
		return sent(
			await access.outbox(box.id, {
				action: "send",
				to,
				cc: cc ?? [],
				subject,
				text: text ?? "",
				html: html ?? null,
				attachments: attachments ?? [],
				from: from ?? null,
				draft: draftId ?? crypto.randomUUID(),
				context: context ?? null,
			}),
		);
	},
});

const listTemplates = operation({
	name: "list_templates",
	title: "List templates",
	description:
		"Lists the workspace's message templates: each one's name, the variables to give a value for, its latest version and its subject. The body isn't given. Send one with send_template.",
	input: z.object({}),
	output: OUTPUTS.list_templates,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/templates" }],
	refusals: [],
	async run(access) {
		const templates = await access.templates();
		return {
			templates: templates.map((template) => ({
				name: template.name,
				variables: template.variables,
				version: template.number,
				subject: template.subject,
			})),
		};
	},
});

const sendTemplate = operation({
	name: "send_template",
	title: "Send template",
	description:
		"Sends a message made from one of the workspace's templates, from a mailbox you may send from, with a value for each of its variables. It goes as send_email does: on its own, answering with how sending went, or waiting for a person to approve it (state: held), as your policy says, and it counts against your messages a day either way. The template's subject and body, which people in the workspace wrote, can't be changed here, only filled in.",
	input: z.object({
		mailbox: mailboxInput,
		template: templateNameInput,
		version: z
			.number()
			.int()
			.min(1)
			.max(1_000_000)
			.optional()
			.describe("A version of the template, from 1. The latest unless you say."),
		values: valuesInput,
		to: addressesInput.min(1).describe(`To and cc together take ${MAX_RECIPIENTS} at most.`),
		cc: addressesInput.optional().describe(`To and cc together take ${MAX_RECIPIENTS} at most.`),
		draftId: draftInput.optional(),
		context: contextInput.optional(),
	}),
	output: OUTPUTS.send_template,
	hints: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	routes: [{ method: "POST", path: "/mailboxes/{mailbox}/template-messages" }],
	refusals: [403, 409, 429, 503],
	async run(access, { mailbox, template, version, values, to, cc, draftId, context }) {
		const box = await findMailbox(access, mailbox);
		const found = await access.template(template, version ?? null);
		if (!found) {
			throw new ApiError(
				version === undefined
					? `No template "${template}". See list_templates.`
					: `No template "${template}" at version ${version}. See list_templates.`,
				404,
			);
		}
		const rendered = renderTemplate(found.template, values);
		if (!rendered.ok) throw new ApiError(rendered.error, 400);
		// Through the same route as send_email, so that policy, approval, limits, the suppression list
		// and a pause all hold. A message with formatting goes as its HTML alone and Mail makes the
		// text, as for any message an agent writes, so that whoever approves it sees all that goes.
		const outcome = sent(
			await access.outbox(box.id, {
				action: "send",
				to,
				cc: cc ?? [],
				subject: rendered.subject,
				text: rendered.html === null ? rendered.text : "",
				html: rendered.html,
				attachments: [],
				from: null,
				draft: draftId ?? crypto.randomUUID(),
				context: context ?? null,
				template: { name: found.template.name, version: found.template.number },
			}),
		);
		return { ...outcome, template: found.template.name, version: found.template.number };
	},
});

const reply = operation({
	name: "reply",
	title: "Reply",
	description:
		"Answers a message in its thread, from the address the message came to or from, or when that address has expired, from the mailbox's first available address. A reply to proved mail follows Reply-To. For unproved mail it goes to From and keeps only permitted Cc addresses. You can send text or HTML, with files if you like. Goes on its own or waits for approval as send_email does. A draft-replies key requires text and a stable draftId for an incoming message in its pinned mailbox. Mail derives the To from the stored message, omits Cc, and always holds the suggestion for a person to approve.",
	input: z.object({
		mailbox: mailboxInput,
		messageId: idInput,
		text: textInput.optional(),
		html: htmlInput.optional(),
		attachments: attachmentsInput.optional(),
		draftId: draftInput.optional(),
		context: contextInput.optional(),
	}),
	output: OUTPUTS.reply,
	hints: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	routes: [{ method: "POST", path: "/mailboxes/{mailbox}/messages/{messageId}/reply" }],
	refusals: [403, 409, 429, 503],
	maxBody: MAX_SEND_BODY,
	async run(access, { mailbox, messageId, text, html, attachments, draftId, context }) {
		const box = await findMailbox(access, mailbox);
		if (access.suggestReply) {
			if (
				!text ||
				html !== undefined ||
				attachments !== undefined ||
				!draftId ||
				context !== undefined
			) {
				throw new ApiError("A reply suggestion needs plain text and a stable draftId.", 400);
			}
			return sent(await access.suggestReply(box.id, messageId, text, draftId));
		}
		// Opened for whom to answer, which the agent isn't given: what it sends is what it did.
		const message = await access.message(box.id, messageId, null);
		if (!message) throw new ApiError("No such message in this mailbox.", 404);
		const { reply } = message;
		if (reply.to.length === 0) throw new ApiError("The message names nobody to answer.", 409);
		return sent(
			await access.outbox(
				box.id,
				{
					action: "send",
					to: reply.to,
					cc: reply.cc,
					subject: reply.subject,
					text: text ?? "",
					html: html ?? null,
					attachments: attachments ?? [],
					replyTo: message.id,
					from: reply.from,
					draft: draftId ?? crypto.randomUUID(),
					context: context ?? null,
				},
				message.sent
					? "sent"
					: { proved: message.verifiedDomain !== null, senderDomain: reply.senderDomain ?? null },
			),
		);
	},
});

const listAddresses = operation({
	name: "list_addresses",
	title: "List addresses",
	description: "Lists the live addresses you made in a mailbox, and how many you have in all.",
	input: z.object({ mailbox: mailboxInput }),
	output: OUTPUTS.list_addresses,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/mailboxes/{mailbox}/addresses" }],
	refusals: [],
	async run(access, { mailbox }) {
		const box = await findMailbox(access, mailbox);
		const { body } = answered(await access.addresses(box.id, null));
		const addresses = (body.addresses ?? []) as AgentMailbox["addresses"];
		return { addresses: addresses.map(addressOf), live: body.live };
	},
});

const createAddress = operation({
	name: "create_address",
	title: "Create address",
	description:
		"Makes an address of your own for a mailbox you may send from, on a domain your policy names, such as one to sign up somewhere with. It takes mail at once and ends after the days you ask for, at most your policy's. Without localPart it gets a random one. A name in use, or used in the last 30 days, can't be had.",
	input: z.object({
		mailbox: mailboxInput,
		domain: z.string().trim().min(1).max(253).toLowerCase(),
		localPart: z.string().trim().min(1).max(64).optional().describe("What goes before the @."),
		days: z.number().int().min(1).max(MAX_AGENT_ADDRESS_DAYS).optional(),
	}),
	output: OUTPUTS.create_address,
	hints: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
	routes: [{ method: "POST", path: "/mailboxes/{mailbox}/addresses" }],
	refusals: [403, 409],
	async run(access, { mailbox, domain, localPart, days }) {
		const box = await findMailbox(access, mailbox);
		const { body } = answered(
			await access.addresses(box.id, {
				action: "make",
				domain,
				localPart: localPart ?? null,
				days: days ?? null,
			}),
		);
		return addressOf(body.address as AgentMailbox["addresses"][number]);
	},
});

const endAddress = operation({
	name: "end_address",
	title: "End address",
	description:
		"Ends an address you made, at once: mail to it is refused from then on. Its name can't be made again for 30 days.",
	input: z.object({
		mailbox: mailboxInput,
		addressId: idInput.describe("Its id, from list_addresses."),
	}),
	output: OUTPUTS.end_address,
	hints: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
	routes: [{ method: "DELETE", path: "/mailboxes/{mailbox}/addresses/{addressId}" }],
	refusals: [],
	async run(access, { mailbox, addressId }) {
		const box = await findMailbox(access, mailbox);
		answered(await access.addresses(box.id, { action: "end", id: addressId }));
		return { ended: true };
	},
});

const listWebhooks = operation({
	name: "list_webhooks",
	title: "List webhooks",
	description: `Lists the webhooks you made, with each one's latest deliveries and how they went. You may have ${MAX_AGENT_WEBHOOKS}.`,
	input: z.object({}),
	output: OUTPUTS.list_webhooks,
	hints: { readOnlyHint: true, openWorldHint: false },
	routes: [{ method: "GET", path: "/webhooks" }],
	refusals: [],
	async run(access) {
		const { webhooks, deliveries } = await access.webhooks();
		return {
			webhooks: webhooks.map((hook) => ({
				...webhookOf(hook),
				deliveries: deliveries.filter((delivery) => delivery.webhookId === hook.id).map(deliveryOf),
			})),
			max: MAX_AGENT_WEBHOOKS,
		};
	},
});

const createWebhook = operation({
	name: "create_webhook",
	title: "Create webhook",
	description:
		"Makes a webhook of your own, so you hear of mail without waiting for it: Mail posts each event you choose, of mailboxes you may read, to your https URL, and tries again for about 17 hours while it fails, after which an owner or admin can send a failed delivery again from settings. Each POST is signed per Standard Webhooks (webhook-id, webhook-timestamp and webhook-signature headers) with the secret this answer gives, once: keep it. A body is { type, timestamp, data }, and data names the workspace, the mailbox and the message, never its text, which read_email gives; what senders wrote comes marked as such, and members are given by id, not by name. A mailbox you may no longer read goes quiet, and the webhook goes when the key you make it with is revoked. The exact host must be listed in your webhook hosts unless an admin enabled unrestricted targets. Test it with test_webhook.",
	input: z.object({
		url: webhookUrlInput,
		events: webhookEventsInput,
		mailboxes: webhookMailboxesInput.optional(),
	}),
	output: OUTPUTS.create_webhook,
	hints: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	routes: [{ method: "POST", path: "/webhooks" }],
	refusals: [403, 409],
	async run(access, { url, events, mailboxes }) {
		const mailboxIds = await mailboxIdsOf(access, mailboxes ?? null);
		const { webhook, secret } = await access.createWebhook({ url, events, mailboxIds });
		return { webhook: webhookOf(webhook), secret };
	},
});

const updateWebhook = operation({
	name: "update_webhook",
	title: "Update webhook",
	description:
		"Changes a webhook of yours: where it goes, what it hears of, or whether it is active. Changing the URL or resuming a paused webhook requires an allowed host unless an admin enabled unrestricted targets. Pausing it drops what it had yet to deliver; taking a mailbox or an event off it drops what waited for those. One an admin paused (pausedByAdmin) only an admin resumes. With newSecret: true it gets a new secret, which this answer gives once, and signs what it sends from then on with it, retries too.",
	input: z.object({
		webhookId: webhookIdInput,
		url: webhookUrlInput.optional(),
		events: webhookEventsInput.optional(),
		mailboxes: webhookMailboxesInput.optional(),
		active: z.boolean().optional().describe("false to pause it, true to resume it."),
		newSecret: z.boolean().optional().describe("true for a new secret."),
	}),
	output: OUTPUTS.update_webhook,
	hints: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
	routes: [{ method: "PATCH", path: "/webhooks/{webhookId}" }],
	refusals: [403, 409],
	async run(access, { webhookId, url, events, mailboxes, active, newSecret }) {
		const changes = url !== undefined || events !== undefined || mailboxes !== undefined;
		if (!changes && active === undefined && !newSecret) {
			throw new ApiError("Give what to change: url, events, mailboxes, active or newSecret.", 400);
		}
		const mailboxIds = mailboxes === undefined ? undefined : await mailboxIdsOf(access, mailboxes);
		const { webhook, secret } = await access.updateWebhook(
			webhookId,
			{ url, events, mailboxIds, active },
			newSecret ?? false,
		);
		return secret === null
			? { webhook: webhookOf(webhook) }
			: { webhook: webhookOf(webhook), secret };
	},
});

const deleteWebhook = operation({
	name: "delete_webhook",
	title: "Delete webhook",
	description: "Deletes a webhook of yours, and what it had yet to deliver.",
	input: z.object({ webhookId: webhookIdInput }),
	output: OUTPUTS.delete_webhook,
	hints: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
	routes: [{ method: "DELETE", path: "/webhooks/{webhookId}" }],
	refusals: [],
	async run(access, { webhookId }) {
		await access.deleteWebhook(webhookId);
		return { deleted: true };
	},
});

const testWebhook = operation({
	name: "test_webhook",
	title: "Test webhook",
	description:
		"Has a webhook of yours post a webhook.test event, whatever it listens to, to check that your receiver gets it and checks its signature. The host must still be allowed unless an admin enabled unrestricted targets. One at a time, while it is active; see how it went with list_webhooks.",
	input: z.object({ webhookId: webhookIdInput }),
	output: OUTPUTS.test_webhook,
	hints: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	routes: [{ method: "POST", path: "/webhooks/{webhookId}/test" }],
	refusals: [403, 409],
	async run(access, { webhookId }) {
		await access.testWebhook(webhookId);
		return { queued: true };
	},
});

/** Everything an agent can do, in the order its tools and routes are listed. */
export const OPERATIONS: readonly Operation[] = [
	listMailboxes,
	searchEmail,
	readEmail,
	getAttachment,
	waitForEmail,
	getVerificationCode,
	sendEmail,
	listTemplates,
	sendTemplate,
	reply,
	listAddresses,
	createAddress,
	endAddress,
	listWebhooks,
	createWebhook,
	updateWebhook,
	deleteWebhook,
	testWebhook,
];

const iso = (ms: number) => new Date(ms).toISOString();

/** Bytes as standard, padded Base64, as send_email takes a file's, a slice at a time. */
function base64Of(bytes: Uint8Array): string {
	const parts: string[] = [];
	// A multiple of 3, so that only the last slice is padded.
	const slice = 3 * 8192;
	for (let at = 0; at < bytes.byteLength; at += slice) {
		parts.push(btoa(String.fromCharCode(...bytes.subarray(at, at + slice))));
	}
	return parts.join("");
}

function messageCursor(cursor: string | undefined): MessageCursor | null {
	const parsed = cursorOf(cursor);
	return parsed && { arrivedAt: parsed.at, id: parsed.id };
}

function threadCursor(cursor: string | undefined): ThreadCursor | null {
	const parsed = cursorOf(cursor);
	return parsed && { latestAt: parsed.at, id: parsed.id };
}

/** A cursor as a page's `next` gave it: a time, a point, an id. */
function cursorOf(cursor: string | undefined): { at: number; id: string } | null {
	if (!cursor) return null;
	const match = /^(\d{1,15})\.(.{1,100})$/.exec(cursor);
	if (!match?.[1] || !match[2]) throw new ApiError("That cursor isn't one a page gave.", 400);
	return { at: Number(match[1]), id: match[2] };
}

function addressOf(address: AgentMailbox["addresses"][number]) {
	return {
		id: address.id,
		address: address.address,
		expiresAt: address.expiresAt === null ? null : iso(address.expiresAt),
	};
}

/** The mailboxes a webhook names, by id, among those the agent may read; null for all of them. */
async function mailboxIdsOf(access: MailAccess, wanted: string[] | null): Promise<string[] | null> {
	if (wanted === null) return null;
	const all = await access.mailboxes();
	return [...new Set(wanted.map((one) => pickMailbox(access, all, one).id))].sort();
}

function webhookOf(hook: Webhook) {
	return {
		id: hook.id,
		url: hook.url,
		events: hook.events,
		mailboxIds: hook.mailboxIds,
		active: hook.active,
		pausedByAdmin: hook.pausedByAdmin,
		secretStart: hook.secretStart,
		createdAt: iso(hook.createdAt),
		updatedAt: iso(hook.updatedAt),
	};
}

function deliveryOf(delivery: WebhookDelivery) {
	return {
		id: delivery.id,
		event: delivery.event,
		status: delivery.status,
		attempts: delivery.attempts,
		responseStatus: delivery.responseStatus,
		error: delivery.error,
		nextAttemptAt: delivery.nextAttemptAt === null ? null : iso(delivery.nextAttemptAt),
		createdAt: iso(delivery.createdAt),
	};
}

function summaryOf(message: ListedMessage) {
	return {
		id: message.id,
		threadId: message.threadId,
		arrivedAt: iso(message.arrivedAt),
		from: message.from,
		subject: message.subject,
		verifiedDomain: message.verifiedDomain,
		cameTo: message.cameTo,
		sent: message.sent ? { state: message.sent.status?.state ?? null } : null,
	};
}

function messageOf(message: OpenedMessage) {
	return {
		id: message.id,
		threadId: message.threadId,
		arrivedAt: iso(message.arrivedAt),
		from: message.from,
		to: message.to,
		cc: message.cc,
		subject: message.subject,
		date: message.date,
		verifiedDomain: message.verifiedDomain,
		dmarc: message.dmarc,
		text: message.text,
		textCut: message.textCut,
		attachments: message.attachments,
		sent: message.sent
			? {
					state: message.sent.status?.state ?? null,
					code: message.sent.status?.code ?? null,
					deliveries: message.sent.deliveries,
				}
			: null,
		untrusted: UNTRUSTED,
	};
}

const FAILURES: readonly number[] = [400, 403, 404, 409, 429] satisfies FailureStatus[];

/** A route's answer when it did what was asked; its own words, and status, for why not. */
function answered(answer: Answer): Answer {
	if (answer.status >= 200 && answer.status < 300 && answer.body.ok !== false) return answer;
	// A route's own failure is Mail's, not the caller's to put right.
	if (answer.status >= 500) throw new InternalFailure(`an agent's route answered ${answer.status}`);
	const error = typeof answer.body.error === "string" ? answer.body.error : "That didn't work.";
	const status = (FAILURES.includes(answer.status) ? answer.status : 400) as FailureStatus;
	const retryAfter = typeof answer.body.retryAfter === "number" ? answer.body.retryAfter : null;
	throw new ApiError(
		error === "Not found" ? "No such mailbox or address of yours." : error,
		status,
		retryAfter,
	);
}

/** What became of a message the outbox took. */
function sent(answer: Answer) {
	if (answer.status === 503 && answer.body.error === SENDER_CHECK_PENDING) {
		throw new ApiError(SENDER_CHECK_PENDING, 503);
	}
	const { body } = answered(answer);
	return { id: body.id, threadId: body.threadId, state: body.state };
}
