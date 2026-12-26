import { z } from "zod";
import { MAX_WEBHOOK_MAILBOXES, WEBHOOK_EVENTS } from "./webhooks";

// The server reads a webhook with these. They live apart from webhooks.ts, which the pages import,
// so that zod stays out of the browser.

const webhookUrl = z
	.url({ protocol: /^https?$/, error: "Enter an http or https URL." })
	.max(2048, "The URL is too long.");

const webhookEvents = z
	.array(z.enum(WEBHOOK_EVENTS))
	.min(1, "Choose at least one event.")
	.max(WEBHOOK_EVENTS.length * 2)
	.transform((events) => WEBHOOK_EVENTS.filter((event) => events.includes(event)));

const webhookMailboxes = z
	.array(z.string().min(1).max(64))
	.min(1, "Choose a mailbox, or every mailbox.")
	.max(
		MAX_WEBHOOK_MAILBOXES,
		`Choose at most ${MAX_WEBHOOK_MAILBOXES} mailboxes, or every mailbox.`,
	)
	.transform((ids) => [...new Set(ids)].sort())
	.nullable();

export const webhookInput = z.object({
	url: webhookUrl,
	events: webhookEvents,
	mailboxIds: webhookMailboxes,
});
export type WebhookInput = z.input<typeof webhookInput>;

export const webhookPatch = webhookInput.partial().extend({ active: z.boolean().optional() });
export type WebhookPatch = z.input<typeof webhookPatch>;
