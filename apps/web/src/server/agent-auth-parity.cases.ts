// Inputs for agent-auth-parity.test.ts: what a page, an agent's setup or a provider might send to
// the agent and sign-in endpoints of server/auth. Each schema's answers were recorded from zod
// 4.6.7 before the move to Valibot, so the move must give the same answer for every one of them.

import {
	MAX_AGENT_ADDRESS_DAYS,
	MAX_AGENT_ADDRESS_DOMAINS,
	MAX_AGENT_LIVE_ADDRESSES,
} from "../lib/agent-addresses";
import {
	MAX_AGENT_NAME,
	MAX_AGENT_SEND_PER_DAY,
	MAX_ALLOWED_ENTRIES,
	MAX_CHOSEN_MAILBOXES,
} from "../lib/agent-policy";
import { MAX_AGENT_KEY_EXPIRY } from "./auth/agents";

/** Text of exactly `count` code points; an emoji is one code point but two UTF-16 units. */
const text = (count: number, unit = "a") => unit.repeat(count);
const emoji = (count: number) => text(count, "\u{1F600}");

class Thing {
	readonly reason = "made by a class";
}

type Cases = Array<[string, unknown]>;

/** Leaves the key out of the body. */
const MISSING = Symbol("missing");

/** Wrong values any key may get. */
const WRONG: Cases = [
	["missing", MISSING],
	["undefined", undefined],
	["null", null],
	["a number", 5],
	["NaN", Number.NaN],
	["Infinity", Number.POSITIVE_INFINITY],
	["empty text", ""],
	["text", "x"],
	["true", true],
	["an array", []],
	["an object", {}],
	["a date", new Date(0)],
];

/** The base with `key` set to `value`, or left out for MISSING. */
function withKey(base: Record<string, unknown>, key: string, value: unknown) {
	const copy: Record<string, unknown> = { ...base };
	if (value === MISSING) delete copy[key];
	else copy[key] = value;
	return copy;
}

/**
 * A body: the base, values that are not objects, and for each key every wrong value and its own
 * extra values.
 */
function body(base: Record<string, unknown>, extra: Record<string, Cases> = {}): Cases {
	const cases: Cases = [
		["valid", base],
		["null", null],
		["undefined", undefined],
		["text", "x"],
		["an array", []],
		["an array with the keys", Object.assign([], base)],
		["a date", new Date(0)],
		["a class instance", new Thing()],
		["extra key", { ...base, extra: 1 }],
		["empty", {}],
	];
	for (const key of Object.keys(base)) {
		for (const [label, value] of [...WRONG, ...(extra[key] ?? [])]) {
			cases.push([`${key} ${label}`, withKey(base, key, value)]);
		}
	}
	// Two keys wrong at once, so the order of the problems counts.
	const keys = Object.keys(base);
	if (keys.length > 1) {
		cases.push([
			"first and last wrong",
			withKey(withKey(base, keys[0] as string, 5), keys.at(-1) as string, null),
		]);
		cases.push(["all wrong", Object.fromEntries(keys.map((key) => [key, 5]))]);
	}
	return cases;
}

const ID: Cases = [
	["64 emoji", emoji(64)],
	["65 emoji", emoji(65)],
	["65 letters", text(65)],
	["spaces", "  "],
];

const NAME: Cases = [
	["spaces only", "   "],
	["spaces around", "  Ops bot  "],
	[`${MAX_AGENT_NAME} emoji`, emoji(MAX_AGENT_NAME)],
	[`${MAX_AGENT_NAME + 1} emoji`, emoji(MAX_AGENT_NAME + 1)],
	[`${MAX_AGENT_NAME} letters with spaces around`, ` ${text(MAX_AGENT_NAME)} `],
	[`${MAX_AGENT_NAME + 1} letters`, text(MAX_AGENT_NAME + 1)],
	["a line break", "Ops\nbot"],
];

const EXPIRY: Cases = [
	["zero", 0],
	["negative", -1],
	["a fraction", 1.5],
	["in the past", 1_000],
	["far ahead", 4_102_444_800_000],
	["the latest date", MAX_AGENT_KEY_EXPIRY],
	["past the latest date", MAX_AGENT_KEY_EXPIRY + 1_000_000],
	["2^53", 2 ** 53],
	["-Infinity", Number.NEGATIVE_INFINITY],
	["text of a number", "4102444800000"],
];

const SCOPE: Cases = [
	["full", "full"],
	["codes", "codes"],
	["draft-replies", "draft-replies"],
	["capitals", "FULL"],
	["another", "read"],
];

const RECIPIENTS: Cases = [
	["empty list", []],
	["one", ["Ops@Example.org"]],
	["spaces around", [" ops@example.org "]],
	["trailing space", ["ops@example.org "]],
	["capitals", ["OPS@EXAMPLE.ORG"]],
	["not an address", ["ops"]],
	["a number inside", ["ops@example.org", 5]],
	["50", Array.from({ length: 50 }, (_, i) => `r${i}@example.org`)],
	["51", Array.from({ length: 51 }, (_, i) => `r${i}@example.org`)],
	["51 bad", Array.from({ length: 51 }, () => "bad")],
	["an emoji address", ["\u{1F600}@example.org"]],
	["one address as text", "ops@example.org"],
];

const WHOLE = (max: number, min = 0): Cases => [
	["min", min],
	["below min", min - 1],
	["max", max],
	["past max", max + 1],
	["a fraction", 1.5],
	["2^53", 2 ** 53],
	["-0", -0],
	["text of a number", "1"],
];

const ALLOWED: Cases = [
	["empty list", []],
	["entries", [" Ops@Example.org ", "@Acme.Test", "@local"]],
	["a bad entry", ["ops"]],
	["a number inside", ["ops@example.org", 5]],
	[
		`${MAX_ALLOWED_ENTRIES}`,
		Array.from({ length: MAX_ALLOWED_ENTRIES }, (_, i) => `r${i}@example.org`),
	],
	[
		`${MAX_ALLOWED_ENTRIES + 1}`,
		Array.from({ length: MAX_ALLOWED_ENTRIES + 1 }, (_, i) => `r${i}@example.org`),
	],
	[`${MAX_ALLOWED_ENTRIES + 1} bad`, Array.from({ length: MAX_ALLOWED_ENTRIES + 1 }, () => "bad")],
	["two bad", ["bad", "worse"]],
];

const HOSTS: Cases = [
	["empty list", []],
	["a host", [" Hooks.Example.com "]],
	["a bad host", ["not a host"]],
	["an address", ["ops@example.org"]],
	[
		`${MAX_ALLOWED_ENTRIES + 1}`,
		Array.from({ length: MAX_ALLOWED_ENTRIES + 1 }, (_, i) => `h${i}.example.com`),
	],
];

const APPROVAL: Cases = [
	["never", "never"],
	["unlisted", "unlisted"],
	["always", "always"],
	["another", "sometimes"],
];

const DOMAINS: Cases = [
	["empty list", []],
	["domains", ["Example.org", "acme.test."]],
	["not a domain", ["not a domain"]],
	["300 letters", [text(300)]],
	["301 letters", [text(301)]],
	["301 emoji", [emoji(301)]],
	[
		`${MAX_AGENT_ADDRESS_DOMAINS + 1}`,
		Array.from({ length: MAX_AGENT_ADDRESS_DOMAINS + 1 }, (_, i) => `d${i}.example.org`),
	],
	["a number inside", ["example.org", 5]],
];

const QUERY: Cases = [
	["empty", ""],
	["16384 letters", text(16_384)],
	["16385 letters", text(16_385)],
	["16384 emoji", emoji(16_384)],
	["16385 emoji", emoji(16_385)],
];

const MAILBOXES: Cases = [
	["empty list", []],
	[
		"two",
		[
			{ id: "mbx_1", send: true },
			{ id: "mbx_2", send: false },
		],
	],
	["send missing", [{ id: "mbx_1" }]],
	["id empty", [{ id: "", send: true }]],
	["id 65 emoji", [{ id: emoji(65), send: true }]],
	["send text", [{ id: "mbx_1", send: "yes" }]],
	["an array inside", [[]]],
	["text inside", ["mbx_1"]],
	["extra key inside", [{ id: "mbx_1", send: true, name: "Sales" }]],
	[
		`${MAX_CHOSEN_MAILBOXES}`,
		Array.from({ length: MAX_CHOSEN_MAILBOXES }, (_, i) => ({ id: `m${i}`, send: true })),
	],
	[
		`${MAX_CHOSEN_MAILBOXES + 1}`,
		Array.from({ length: MAX_CHOSEN_MAILBOXES + 1 }, (_, i) => ({ id: `m${i}`, send: true })),
	],
];

const YES_NO: Cases = [
	["false", false],
	["text of true", "true"],
	["one", 1],
];

const policy = {
	sendPerDay: 50,
	allowed: ["ops@example.org"],
	approval: "unlisted",
	webhookHosts: ["hooks.example.com"],
	anyRecipient: false,
};
const addressPolicy = { maxLive: 10, maxDays: 30, domains: ["example.org"] };
const keyFields = {
	expiresAt: 4_102_444_800_000,
	scope: "codes",
	recipients: ["ops@example.org"],
	mailboxId: "mbx_1",
};

const setup = {
	version: 1,
	id: "set_1",
	agentUserId: "usr_agent",
	memberId: "mem_1",
	organizationId: "org_1",
	createdBy: "usr_1",
	name: "Ops bot",
	mailboxes: [{ id: "mbx_1", send: true }],
	sendPerDay: 50,
	approvalRequired: true,
	expiresAt: 4_102_444_800_000,
};

const EVENT = "http://schemas.openid.net/event/backchannel-logout";
const claims = {
	iss: "https://id.test",
	sub: "usr_1",
	sid: "sid_1",
	iat: 1,
	exp: 2,
	events: { [EVENT]: {} },
};

const logoutClaims: Cases = [
	...body(claims, {
		sub: [["empty", ""]],
		sid: [["empty", ""]],
		events: [
			["the event with members", { [EVENT]: { reason: "signed out" } }],
			["another event", { "http://other.test/event": {} }],
			["the event null", { [EVENT]: null }],
			["the event an array", { [EVENT]: [] }],
			["the event text", { [EVENT]: "x" }],
			["the event and another", { [EVENT]: {}, other: 1 }],
		],
	}),
	["no sub and no sid", { iss: "https://id.test", events: { [EVENT]: {} } }],
	["sub only", { sub: "usr_1", events: { [EVENT]: {} } }],
	["sid only", { sid: "sid_1", events: { [EVENT]: {} } }],
	["sub and sid empty", { sub: "", sid: "", events: { [EVENT]: {} } }],
	["a nonce", { ...claims, nonce: "n" }],
	["a nonce undefined", { ...claims, nonce: undefined }],
	["a nonce null", { ...claims, nonce: null }],
];

export const AGENT_AUTH_CASES = {
	agentsAsked: body({ organizationId: "org_1" }, { organizationId: ID }),
	newAgent: body(
		{ organizationId: "org_1", name: "Ops bot", ...keyFields },
		{
			organizationId: ID,
			name: NAME,
			expiresAt: EXPIRY,
			scope: SCOPE,
			recipients: RECIPIENTS,
			mailboxId: ID,
		},
	),
	agentRenamed: body({ agentId: "agt_1", name: "Ops bot" }, { agentId: ID, name: NAME }),
	oneAgent: body({ agentId: "agt_1" }, { agentId: ID }),
	agentPolicy: body(
		{ agentId: "agt_1", ...policy },
		{
			agentId: ID,
			sendPerDay: WHOLE(MAX_AGENT_SEND_PER_DAY),
			allowed: ALLOWED,
			approval: APPROVAL,
			webhookHosts: HOSTS,
			anyRecipient: YES_NO,
		},
	),
	agentAddressPolicy: body(
		{ agentId: "agt_1", ...addressPolicy },
		{
			agentId: ID,
			maxLive: WHOLE(MAX_AGENT_LIVE_ADDRESSES),
			maxDays: WHOLE(MAX_AGENT_ADDRESS_DAYS, 1),
			domains: DOMAINS,
		},
	),
	newKey: body(
		{ agentId: "agt_1", ...keyFields },
		{ agentId: ID, expiresAt: EXPIRY, scope: SCOPE, recipients: RECIPIENTS, mailboxId: ID },
	),
	oneKey: body({ keyId: "key_1" }, { keyId: ID }),
	oneGrant: body(
		{ agentId: "agt_1", consentId: "con_1" },
		{
			agentId: ID,
			consentId: [
				["256 emoji", emoji(256)],
				["257 emoji", emoji(257)],
				["257 letters", text(257)],
			],
		},
	),
	setupAsked: body({ oauth_query: "client_id=abc&scope=mail" }, { oauth_query: QUERY }),
	setupChosen: body(
		{
			organizationId: "org_1",
			name: "Ops bot",
			mailboxes: [{ id: "mbx_1", send: true }],
			sendPerDay: 50,
			approvalRequired: true,
			oauth_query: "client_id=abc",
		},
		{
			organizationId: ID,
			name: NAME,
			mailboxes: MAILBOXES,
			sendPerDay: WHOLE(MAX_AGENT_SEND_PER_DAY),
			approvalRequired: YES_NO,
			oauth_query: QUERY,
		},
	),
	pendingSetup: body(setup, {
		version: [
			["2", 2],
			["text of 1", "1"],
		],
		id: ID,
		name: [
			["spaces around", " Ops "],
			[`${MAX_AGENT_NAME + 1} emoji`, emoji(MAX_AGENT_NAME + 1)],
		],
		mailboxes: MAILBOXES,
		sendPerDay: WHOLE(MAX_AGENT_SEND_PER_DAY),
		expiresAt: [
			["zero", 0],
			["negative", -1],
			["a fraction", 1.5],
			["2^53", 2 ** 53],
		],
	}),
	logoutPosted: body(
		{ logout_token: "eyJ.header.sig" },
		{
			logout_token: [
				["8192 letters", text(8_192)],
				["8193 letters", text(8_193)],
				["8192 emoji", emoji(8_192)],
				["8193 emoji", emoji(8_193)],
			],
		},
	),
	logoutClaims,
	// The two policy inputs on their own, as agent-policy.test.ts and agent-addresses.test.ts read them.
	agentPolicyInput: body(policy, {
		sendPerDay: WHOLE(MAX_AGENT_SEND_PER_DAY),
		allowed: ALLOWED,
		approval: APPROVAL,
		webhookHosts: HOSTS,
		anyRecipient: YES_NO,
	}),
	agentAddressPolicyInput: body(addressPolicy, {
		maxLive: WHOLE(MAX_AGENT_LIVE_ADDRESSES),
		maxDays: WHOLE(MAX_AGENT_ADDRESS_DAYS, 1),
		domains: DOMAINS,
	}),
} as const;
