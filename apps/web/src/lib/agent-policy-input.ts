import { z } from "zod";
import {
	APPROVALS,
	MAX_AGENT_SEND_PER_DAY,
	MAX_ALLOWED_ENTRIES,
	normalizedHost,
	normalTarget,
} from "./agent-policy";

// The server reads an agent's sending policy with these. They live apart from agent-policy.ts,
// which the pages import, so that zod stays out of the browser.

/** One allowed entry, as typed: an address, or `@` and a domain. Lower case once read. */
export const AllowedEntry = z
	.string()
	.trim()
	.transform((entry, ctx) => {
		const host = entry.startsWith("@") ? normalizedHost(entry.slice(1), "mail") : null;
		const target = host ? `@${host}` : normalTarget(entry);
		if (target !== null) return target;
		ctx.addIssue({ code: "custom", message: "Enter an address or @domain." });
		return z.NEVER;
	});

export const WebhookHost = z
	.string()
	.trim()
	.transform((entry, ctx) => {
		const host = normalizedHost(entry, "webhook");
		if (host !== null) return host;
		ctx.addIssue({ code: "custom", message: "Enter a webhook host, such as hooks.example.com." });
		return z.NEVER;
	});

export const AgentPolicyInput = z.object({
	sendPerDay: z.number().int().min(0).max(MAX_AGENT_SEND_PER_DAY),
	allowed: z.array(AllowedEntry).max(MAX_ALLOWED_ENTRIES),
	/**
	 * Without it, what the list alone used to say: with entries, the rest waits; empty, everything
	 * does. So a page loaded before the choice existed still saves what it shows.
	 */
	approval: z.enum(APPROVALS).optional(),
	webhookHosts: z.array(WebhookHost).max(MAX_ALLOWED_ENTRIES).optional(),
	anyRecipient: z.boolean().optional(),
});
