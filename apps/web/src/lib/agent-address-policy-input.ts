import * as v from "valibot";
import { parseDomainName } from "./addresses";
import {
	MAX_AGENT_ADDRESS_DAYS,
	MAX_AGENT_ADDRESS_DOMAINS,
	MAX_AGENT_LIVE_ADDRESSES,
} from "./agent-addresses";
import { integer, list, record, text } from "./zod-words";

// The server reads an agent's address policy with this. It lives apart from agent-addresses.ts,
// which the pages import, so that the server's checks stay out of the browser. It answers as the
// zod schema before it did, words included (agent-auth-parity.test.ts).

/** A domain, as an admin picks it for an agent: its name, lower case. */
const DomainName = v.pipe(
	text({ max: 300 }),
	v.rawTransform(({ dataset, addIssue, NEVER }) => {
		const parsed = parseDomainName(dataset.value);
		if (parsed) return parsed;
		addIssue({ message: "That isn't a domain name." });
		return NEVER;
	}),
);

/** The policy's parts, which the endpoint reads after the agent's id. */
export const agentAddressPolicyEntries = {
	maxLive: integer({ min: 0, max: MAX_AGENT_LIVE_ADDRESSES }),
	maxDays: integer({ min: 1, max: MAX_AGENT_ADDRESS_DAYS }),
	domains: list(DomainName, { max: MAX_AGENT_ADDRESS_DOMAINS }),
};

export const AgentAddressPolicyInput = record(agentAddressPolicyEntries);

/** The address policy as the page loaded it: only fields that differ from it are saved. */
export const agentAddressPolicyBefore = v.optional(record(agentAddressPolicyEntries));
