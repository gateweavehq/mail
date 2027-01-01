import * as v from "valibot";
import {
	APPROVALS,
	MAX_AGENT_SEND_PER_DAY,
	MAX_ALLOWED_ENTRIES,
	normalizedHost,
	normalTarget,
} from "./agent-policy";
import { expectedType, integer, list, oneOf, record, yesNo } from "./zod-words";

// The server reads an agent's sending policy with these. They live apart from agent-policy.ts,
// which the pages import, so that the server's checks stay out of the browser. They answer as the
// zod schemas before them did, words included (agent-auth-parity.test.ts).

/** One allowed entry, as typed: an address, or `@` and a domain. Lower case once read. */
export const AllowedEntry = v.pipe(
	v.string(expectedType("string")),
	v.trim(),
	v.rawTransform(({ dataset, addIssue, NEVER }) => {
		const entry = dataset.value;
		const host = entry.startsWith("@") ? normalizedHost(entry.slice(1), "mail") : null;
		const target = host ? `@${host}` : normalTarget(entry);
		if (target !== null) return target;
		addIssue({ message: "Enter an address or @domain." });
		return NEVER;
	}),
);

export const WebhookHost = v.pipe(
	v.string(expectedType("string")),
	v.trim(),
	v.rawTransform(({ dataset, addIssue, NEVER }) => {
		const host = normalizedHost(dataset.value, "webhook");
		if (host !== null) return host;
		addIssue({ message: "Enter a webhook host, such as hooks.example.com." });
		return NEVER;
	}),
);

/** The policy's parts, which the endpoint reads after the agent's id. */
export const agentPolicyEntries = {
	sendPerDay: integer({ min: 0, max: MAX_AGENT_SEND_PER_DAY }),
	allowed: list(AllowedEntry, { max: MAX_ALLOWED_ENTRIES }),
	/**
	 * Without it, what the list alone used to say: with entries, the rest waits; empty, everything
	 * does. So a page loaded before the choice existed still saves what it shows.
	 */
	approval: v.optional(oneOf(APPROVALS)),
	webhookHosts: v.optional(list(WebhookHost, { max: MAX_ALLOWED_ENTRIES })),
	anyRecipient: v.optional(yesNo()),
};

export const AgentPolicyInput = record(agentPolicyEntries);

/**
 * The policy as the page loaded it. With it only the fields that differ from it are saved, and a
 * field someone else changed since is not written over (409). Without it, as before.
 */
export const agentPolicyBefore = v.optional(
	record({
		sendPerDay: integer({ min: 0, max: MAX_AGENT_SEND_PER_DAY }),
		approval: oneOf(APPROVALS),
		anyRecipient: yesNo(),
		allowed: list(AllowedEntry, { max: MAX_ALLOWED_ENTRIES }),
		webhookHosts: v.optional(list(WebhookHost, { max: MAX_ALLOWED_ENTRIES })),
	}),
);
