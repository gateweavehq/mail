import { z } from "zod";
import { parseDomainName } from "./addresses";
import {
	MAX_AGENT_ADDRESS_DAYS,
	MAX_AGENT_ADDRESS_DOMAINS,
	MAX_AGENT_LIVE_ADDRESSES,
} from "./agent-addresses";

// The server reads an agent's address policy with this. It lives apart from agent-addresses.ts,
// which the pages import, so that zod stays out of the browser.

/** A domain, as an admin picks it for an agent: its name, lower case. */
const DomainName = z
	.string()
	.max(300)
	.transform((name, context) => {
		const parsed = parseDomainName(name);
		if (!parsed) context.addIssue({ code: "custom", message: "That isn't a domain name." });
		return parsed ?? z.NEVER;
	});

export const AgentAddressPolicyInput = z.object({
	maxLive: z.number().int().min(0).max(MAX_AGENT_LIVE_ADDRESSES),
	maxDays: z.number().int().min(1).max(MAX_AGENT_ADDRESS_DAYS),
	domains: z.array(DomainName).max(MAX_AGENT_ADDRESS_DOMAINS),
});
