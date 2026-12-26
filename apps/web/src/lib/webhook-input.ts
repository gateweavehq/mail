import * as v from "valibot";
import { MAX_WEBHOOK_MAILBOXES, WEBHOOK_EVENTS } from "./webhooks";
import { list, oneOf, record, text, yesNo } from "./zod-words";

// The server reads a webhook with these. They live apart from webhooks.ts, which the pages import,
// so that the schemas stay out of the browser. They refuse in the words zod used (zod-words.ts).

const URL_ERROR = "Enter an http or https URL.";

/**
 * zod's http URL check: trimmed, `http://` or `https://` in any case, then a URL the parser
 * takes. What is kept is the trimmed text with tabs and line breaks taken out, not the parsed URL.
 */
function isHttpUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!/^https?:\/\//i.test(trimmed)) return false;
	const url = URL.parse(trimmed);
	return url !== null && /^https?$/.test(url.protocol.slice(0, -1));
}

const webhookUrl = v.pipe(
	v.string(URL_ERROR),
	v.check(isHttpUrl, URL_ERROR),
	v.transform((value) => value.trim().replace(/[\t\n\r]/g, "")),
	v.check((value) => [...value].length <= 2048, "The URL is too long."),
);

const webhookEvents = v.pipe(
	list(oneOf(WEBHOOK_EVENTS)),
	v.check((events) => events.length >= 1, "Choose at least one event."),
	v.check(
		(events) => events.length <= WEBHOOK_EVENTS.length * 2,
		`Too big: expected array to have <=${WEBHOOK_EVENTS.length * 2} items`,
	),
	v.transform((events) => WEBHOOK_EVENTS.filter((event) => events.includes(event))),
);

const webhookMailboxes = v.nullable(
	v.pipe(
		list(text({ min: 1, max: 64 })),
		v.check((ids) => ids.length >= 1, "Choose a mailbox, or every mailbox."),
		v.check(
			(ids) => ids.length <= MAX_WEBHOOK_MAILBOXES,
			`Choose at most ${MAX_WEBHOOK_MAILBOXES} mailboxes, or every mailbox.`,
		),
		v.transform((ids) => [...new Set(ids)].sort()),
	),
);

const webhookFields = { url: webhookUrl, events: webhookEvents, mailboxIds: webhookMailboxes };

export const webhookInput = record(webhookFields);
export type WebhookInput = v.InferInput<typeof webhookInput>;
export type WebhookFields = v.InferOutput<typeof webhookInput>;

export const webhookPatch = record({
	url: v.optional(webhookUrl),
	events: v.optional(webhookEvents),
	mailboxIds: v.optional(webhookMailboxes),
	active: v.optional(yesNo()),
});
export type WebhookPatch = v.InferInput<typeof webhookPatch>;
export type WebhookPatchFields = v.InferOutput<typeof webhookPatch>;

/** The parts the agent API describes in its own (zod) inputs, for the cases' test. */
export const webhookParts = { url: webhookUrl, events: webhookEvents };
