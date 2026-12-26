// Inputs for payload-parity.test.ts: what Resend and Cloudflare Email Sending might send, good and
// bad. Each schema's answers were recorded from zod 4.6.7 before the move to Valibot, so the move
// must give the same yes or no and the same output for every one of them.

/** Text of exactly `count` code points; an emoji is one code point but two UTF-16 units. */
const text = (count: number, unit = "a") => unit.repeat(count);
const emoji = (count: number) => text(count, "\u{1F600}");
/** Half of an emoji: one code point, one UTF-16 unit, not valid text. */
const LONE = "\uD83D";

class Thing {
	readonly reason = "made by a class";
}

/** Values that are objects but not plain records, or not objects at all. */
const oddParts: Array<[string, unknown]> = [
	["absent", undefined],
	["null", null],
	["text", "bounced"],
	["number", 5],
	["array", ["a", "b"]],
	["empty array", []],
	["date", new Date(0)],
	["map", new Map([["a", 1]])],
	["class instance", new Thing()],
	["null prototype", Object.assign(Object.create(null), { message: "no prototype" })],
	["plain", { message: "Mailbox full", subType: "General" }],
	["nested", { diagnostic: { code: 550 }, list: [1, 2] }],
	["empty", {}],
];

const resendEvent = (data: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
	type: "email.bounced",
	created_at: "2026-12-26T18:00:00.000Z",
	data: {
		email_id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
		from: "Acme <news@acme.test>",
		to: ["one@example.com"],
		...data,
	},
	...top,
});

const resendCases: Array<[string, unknown]> = [
	["valid", resendEvent()],
	["not an object: null", null],
	["not an object: text", "email.bounced"],
	["not an object: array", [resendEvent()]],
	["no data", { type: "email.bounced" }],
	["data is an array", { type: "email.bounced", data: [] }],
	["extra keys at both levels", resendEvent({ extra: 1 }, { extra: 2 })],
	["type missing", resendEvent({}, { type: undefined })],
	["type a number", resendEvent({}, { type: 3 })],
	["type 100", resendEvent({}, { type: text(100) })],
	["type 101", resendEvent({}, { type: text(101) })],
	["type 100 emoji", resendEvent({}, { type: emoji(100) })],
	["type 101 emoji", resendEvent({}, { type: emoji(101) })],
	["type 100 lone halves", resendEvent({}, { type: LONE.repeat(100) })],
	["type 101 lone halves", resendEvent({}, { type: LONE.repeat(101) })],
	["created_at missing", resendEvent({}, { created_at: undefined })],
	["created_at absent", (({ created_at: _, ...rest }) => rest)(resendEvent())],
	["created_at null", resendEvent({}, { created_at: null })],
	["created_at a number", resendEvent({}, { created_at: 1_766_772_000_000 })],
	["created_at 64", resendEvent({}, { created_at: text(64) })],
	["created_at 65", resendEvent({}, { created_at: text(65) })],
	["created_at 64 emoji", resendEvent({}, { created_at: emoji(64) })],
	["created_at 65 emoji", resendEvent({}, { created_at: emoji(65) })],
	["email_id empty", resendEvent({ email_id: "" })],
	["email_id 100", resendEvent({ email_id: text(100) })],
	["email_id 101", resendEvent({ email_id: text(101) })],
	["email_id with a dot", resendEvent({ email_id: "a.b" })],
	["email_id with a line break", resendEvent({ email_id: "abc\n" })],
	["email_id a number", resendEvent({ email_id: 7 })],
	["from 2", resendEvent({ from: "ab" })],
	["from 3", resendEvent({ from: "a@b" })],
	["from 2 emoji", resendEvent({ from: emoji(2) })],
	["from 3 emoji", resendEvent({ from: emoji(3) })],
	["from 1000", resendEvent({ from: text(1000) })],
	["from 1001", resendEvent({ from: text(1001) })],
	["from 1000 emoji", resendEvent({ from: emoji(1000) })],
	["from 1001 emoji", resendEvent({ from: emoji(1001) })],
	["from missing", resendEvent({ from: undefined })],
	["to empty", resendEvent({ to: [] })],
	["to 50", resendEvent({ to: Array.from({ length: 50 }, (_, i) => `r${i}@example.com`) })],
	["to 51", resendEvent({ to: Array.from({ length: 51 }, (_, i) => `r${i}@example.com`) })],
	["to text", resendEvent({ to: "one@example.com" })],
	["to holds a number", resendEvent({ to: ["one@example.com", 5] })],
	["to item 1000", resendEvent({ to: [text(1000)] })],
	["to item 1001", resendEvent({ to: [text(1001)] })],
	["to item 1000 emoji", resendEvent({ to: [emoji(1000)] })],
	["to item 1001 emoji", resendEvent({ to: [emoji(1001)] })],
	...oddParts.flatMap(
		([label, part]): Array<[string, unknown]> => [
			[`bounce ${label}`, resendEvent({ bounce: part })],
			[`failed ${label}`, resendEvent({ failed: part })],
			[`suppressed ${label}`, resendEvent({ suppressed: part })],
		],
	),
	["all three parts", resendEvent({ bounce: { a: 1 }, failed: { b: 2 }, suppressed: { c: 3 } })],
];

const entry = (over: Record<string, unknown> = {}) => ({
	id: "f2a8c3b1",
	email: "one@example.com",
	reason: "bounce",
	read_only: false,
	scope: { type: "sending_domain", value: "acme.test" },
	...over,
});

const entryCases: Array<[string, unknown]> = [
	["valid", entry()],
	["not an object", "one@example.com"],
	["null", null],
	["array", [entry()]],
	["extra keys", entry({ created: "yesterday" })],
	["id empty", entry({ id: "" })],
	["id 100", entry({ id: text(100) })],
	["id 101", entry({ id: text(101) })],
	["id 100 emoji", entry({ id: emoji(100) })],
	["id 101 emoji", entry({ id: emoji(101) })],
	["id lone half", entry({ id: LONE })],
	["id a number", entry({ id: 5 })],
	["email empty", entry({ email: "" })],
	["email 1000 emoji", entry({ email: emoji(1000) })],
	["email 1001 emoji", entry({ email: emoji(1001) })],
	["email 1001", entry({ email: text(1001) })],
	["reason 100 emoji", entry({ reason: emoji(100) })],
	["reason 101", entry({ reason: text(101) })],
	["read_only missing", entry({ read_only: undefined })],
	["read_only text", entry({ read_only: "false" })],
	["read_only true", entry({ read_only: true })],
	["scope absent", (({ scope: _, ...rest }) => rest)(entry())],
	["scope undefined", entry({ scope: undefined })],
	["scope null", entry({ scope: null })],
	["scope array", entry({ scope: [] })],
	["scope array with a type", entry({ scope: Object.assign([], { type: "account" }) })],
	["scope type only", entry({ scope: { type: "account" } })],
	["scope value undefined", entry({ scope: { type: "account", value: undefined } })],
	["scope value null", entry({ scope: { type: "account", value: null } })],
	["scope extra key", entry({ scope: { type: "account", other: 1 } })],
	["scope type 101", entry({ scope: { type: text(101) } })],
	["scope value 1024 emoji", entry({ scope: { type: "x", value: emoji(1024) } })],
	["scope value 1025 emoji", entry({ scope: { type: "x", value: emoji(1025) } })],
	["scope value 1025", entry({ scope: { type: "x", value: text(1025) } })],
];

const addressedCases: Array<[string, unknown]> = [
	["valid", { email: "one@example.com" }],
	["with other keys", entry()],
	["empty", {}],
	["email a number", { email: 1 }],
	["email 1000 emoji", { email: emoji(1000) }],
	["email 1001 emoji", { email: emoji(1001) }],
	["null", null],
	["array", ["one@example.com"]],
	["class instance", new Thing()],
];

const listed = (over: Record<string, unknown> = {}) => ({
	success: true,
	result: [entry()],
	result_info: { next_cursor: "abc" },
	...over,
});
const sameObject = { kept: "by reference" };

const listedCases: Array<[string, unknown]> = [
	["valid", listed()],
	["not an object", "ok"],
	["success false", listed({ success: false })],
	["success missing", listed({ success: undefined })],
	["success text", listed({ success: "true" })],
	["result empty", listed({ result: [] })],
	["result holds anything", listed({ result: [1, "two", null, [3], sameObject, new Thing()] })],
	["result 1000", listed({ result: Array.from({ length: 1000 }, (_, i) => i) })],
	["result 1001", listed({ result: Array.from({ length: 1001 }, (_, i) => i) })],
	["result missing", listed({ result: undefined })],
	["result an object", listed({ result: {} })],
	["result_info absent", (({ result_info: _, ...rest }) => rest)(listed())],
	["result_info undefined", listed({ result_info: undefined })],
	["result_info null", listed({ result_info: null })],
	["result_info empty", listed({ result_info: {} })],
	["result_info an array", listed({ result_info: [] })],
	["next_cursor null", listed({ result_info: { next_cursor: null } })],
	["next_cursor undefined", listed({ result_info: { next_cursor: undefined } })],
	["next_cursor empty", listed({ result_info: { next_cursor: "" } })],
	["next_cursor 2048", listed({ result_info: { next_cursor: text(2048) } })],
	["next_cursor 2049", listed({ result_info: { next_cursor: text(2049) } })],
	["next_cursor 2048 emoji", listed({ result_info: { next_cursor: emoji(2048) } })],
	["next_cursor 2049 emoji", listed({ result_info: { next_cursor: emoji(2049) } })],
	["next_cursor a number", listed({ result_info: { next_cursor: 2 } })],
	["result_info extra", listed({ result_info: { next_cursor: "a", count: 3 } })],
	["extra top-level key", listed({ errors: [] })],
];

export const PAYLOAD_CASES = {
	resendEmailEvent: resendCases,
	emailSendingEntry: entryCases,
	emailSendingAddressed: addressedCases,
	emailSendingListed: listedCases,
} as const;
