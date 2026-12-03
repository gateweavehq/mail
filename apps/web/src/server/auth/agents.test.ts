import { describe, expect, it } from "vitest";
import {
	agentKeyExpired,
	isAgentMember,
	MAX_AGENT_KEY_EXPIRY,
	readRecipients,
	readScope,
} from "./agents";

describe("an agent among the members", () => {
	it("is the agent's role on an agent's address, as the agents plugin makes them", () => {
		expect(isAgentMember({ role: "agent", email: "a1b2@agents.invalid" })).toBe(true);
		expect(isAgentMember({ role: "agent", email: "A1B2@Agents.Invalid " })).toBe(true);
	});

	it("isn't a person given the role by hand, nor anyone with another role", () => {
		expect(isAgentMember({ role: "agent", email: "ada@example.org" })).toBe(false);
		expect(isAgentMember({ role: "member", email: "a1b2@agents.invalid" })).toBe(false);
		expect(isAgentMember({ role: "agent", email: "ada@agents.invalid.example.org" })).toBe(false);
	});
});

describe("agentKeyExpired", () => {
	it("fails closed for an invalid non-null stored expiry", () => {
		expect(agentKeyExpired(new Date(Number.NaN))).toBe(true);
		expect(agentKeyExpired(new Date(MAX_AGENT_KEY_EXPIRY + 1))).toBe(true);
		expect(agentKeyExpired(null)).toBe(false);
	});
});

describe("readRecipients", () => {
	it("fails closed for a malformed stored list and lowercases a valid one", () => {
		expect(readRecipients(null)).toBeNull();
		expect(readRecipients('["Person@Example.com"]')).toEqual(["person@example.com"]);
		expect(readRecipients("not json")).toBe("invalid");
		expect(readRecipients('["person@example.com",1]')).toBe("invalid");
	});
});

describe("readScope", () => {
	it("keeps legacy NULL and explicit full unrestricted but refuses an unknown scope", () => {
		expect(readScope(null)).toBe("full");
		expect(readScope("full")).toBe("full");
		expect(readScope("codes")).toBe("codes");
		expect(readScope("unexpected")).toBe("invalid");
	});
});
