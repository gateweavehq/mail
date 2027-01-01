import { expect, it } from "vitest";
import { endingAddresses } from "./mailbox-access";

const now = Date.UTC(2027, 0, 1);
const agents = [
	{ memberId: "agent-triage", name: "Triage" },
	{ memberId: "agent-replies", name: "Replies" },
];
const addresses = [
	{ madeById: "agent-triage", expiresAt: null },
	{ madeById: "agent-triage", expiresAt: now + 60_000 },
	{ madeById: "agent-triage", expiresAt: now - 60_000 },
	{ madeById: "agent-replies", expiresAt: null },
	{ madeById: null, expiresAt: null },
];

it("counts the live addresses of an agent that may no longer send from here", () => {
	const senderIds = ["agent-triage", "agent-replies"];
	// Triage is unticked; Replies keeps reading but no longer sends.
	expect(
		endingAddresses(agents, senderIds, new Set(["agent-replies"]), new Set(), addresses, now),
	).toEqual([
		{ name: "Triage", count: 2 },
		{ name: "Replies", count: 1 },
	]);
});

it("counts nothing for an agent that keeps sending, or never could", () => {
	expect(
		endingAddresses(
			agents,
			["agent-triage"],
			new Set(["agent-triage"]),
			new Set(["agent-triage"]),
			addresses,
			now,
		),
	).toEqual([]);
	// Replies could only read: it made no address it can lose here.
	expect(endingAddresses(agents, [], new Set(), new Set(), addresses, now)).toEqual([]);
});
