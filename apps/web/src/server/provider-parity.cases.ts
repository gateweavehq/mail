// Inputs for provider-parity.test.ts: what Resend and Cloudflare Email Sending might send, and what a
// page might send to the provider key endpoints. Each schema's answers were recorded from zod 4.6.7
// before the move to Valibot, so the move must give the same answer for every one of them.

/** Text of exactly `count` code points; an emoji is one code point but two UTF-16 units. */
const text = (count: number, unit = "a") => unit.repeat(count);
const emoji = (count: number) => text(count, "\u{1F600}");

class Thing {
	readonly reason = "made by a class";
}

type Cases = Array<[string, unknown]>;

/** Values that are objects but not plain records, or not objects at all. */
const oddParts: Cases = [
	["absent", undefined],
	["null", null],
	["text", "bounced"],
	["array", ["a"]],
	["date", new Date(0)],
	["class instance", new Thing()],
	["null prototype", Object.assign(Object.create(null), { message: "no prototype" })],
	["plain", { message: "Mailbox full" }],
	["empty", {}],
];

const notObjects: Cases = [
	["null", null],
	["undefined", undefined],
	["text", "x"],
	["number", 5],
	["array", []],
];

const madeWebhook: Cases = [
	["valid", { id: "wh_1", signing_secret: "whsec_abc" }],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
	["extra keys", { id: "wh_1", signing_secret: "s", endpoint: "https://a.test" }],
	["id empty", { id: "", signing_secret: "s" }],
	["id 200", { id: text(200), signing_secret: "s" }],
	["id 201", { id: text(201), signing_secret: "s" }],
	["id 200 emoji", { id: emoji(200), signing_secret: "s" }],
	["id 201 emoji", { id: emoji(201), signing_secret: "s" }],
	["id a number", { id: 1, signing_secret: "s" }],
	["secret empty", { id: "wh_1", signing_secret: "" }],
	["secret missing", { id: "wh_1" }],
	["secret null", { id: "wh_1", signing_secret: null }],
];

const webhookState: Cases = [
	["empty", {}],
	["valid", { status: "enabled", endpoint: "https://a.test/hook", events: ["email.sent"] }],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
	["all null", { status: null, endpoint: null, events: null }],
	["all undefined", { status: undefined, endpoint: undefined, events: undefined }],
	["status 100 emoji", { status: emoji(100) }],
	["status 101 emoji", { status: emoji(101) }],
	["status 101", { status: text(101) }],
	["status a number", { status: 1 }],
	["endpoint 2000 emoji", { endpoint: emoji(2000) }],
	["endpoint 2001", { endpoint: text(2001) }],
	["endpoint a number", { endpoint: 2 }],
	["events text", { events: "email.sent" }],
	["events a number", { events: 3 }],
	["events an object", { events: {} }],
	["an array with a status", Object.assign([], { status: "enabled" })],
	["events empty", { events: [] }],
	["events hold a number", { events: ["email.sent", 4] }],
	["events 100", { events: Array.from({ length: 100 }, (_, i) => `e${i}`) }],
	["events 101", { events: Array.from({ length: 101 }, (_, i) => `e${i}`) }],
	["event 100 emoji", { events: [emoji(100)] }],
	["event 101 emoji", { events: [emoji(101)] }],
	["bad events, bad status", { status: 5, events: 5 }],
];

const received = (over: Record<string, unknown> = {}) => ({
	id: "4ef9a417",
	from: "news@acme.test",
	to: ["one@example.com"],
	authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
	raw: { download_url: "https://raw.resend.test/abc" },
	...over,
});
const only = (over: Record<string, unknown>) => ({ id: "4ef9a417", ...over });

const receivedEmail: Cases = [
	["valid", received()],
	["id only", { id: "4ef9a417" }],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
	["id empty", received({ id: "" })],
	["id 200 emoji", received({ id: emoji(200) })],
	["id 201 emoji", received({ id: emoji(201) })],
	["id 201", received({ id: text(201) })],
	["id missing", received({ id: undefined })],
	["from null", received({ from: null })],
	["from undefined", received({ from: undefined })],
	["from a number", received({ from: 1 })],
	["from 1000 emoji", received({ from: emoji(1000) })],
	["from 1001 emoji", received({ from: emoji(1001) })],
	["to null", received({ to: null })],
	["to undefined", received({ to: undefined })],
	["to text", received({ to: "one@example.com" })],
	["to an object", received({ to: {} })],
	["to mixed", received({ to: ["a@b.test", 1, null, { a: 1 }, "c@d.test"] })],
	["to 1000 letters", received({ to: [text(1000)] })],
	["to 1001 letters", received({ to: [text(1001)] })],
	["to 500 emoji", received({ to: [emoji(500)] })],
	["to 501 emoji", received({ to: [emoji(501)] })],
	["authentication null", received({ authentication: null })],
	["authentication undefined", received({ authentication: undefined })],
	["authentication absent", only({})],
	["authentication empty", received({ authentication: {} })],
	["authentication text", received({ authentication: "pass" })],
	["authentication array", received({ authentication: [] })],
	["dmarc only", received({ authentication: { dmarc: "fail" } })],
	["dmarc unknown word", received({ authentication: { dmarc: "softfail" } })],
	["dmarc a number", received({ authentication: { dmarc: 1 } })],
	["dmarc null", received({ authentication: { dmarc: null } })],
	["dmarc undefined", received({ authentication: { dmarc: undefined } })],
	[
		"every verdict",
		received({ authentication: { spf: "gray", dkim: "processing_failed", dmarc: "unknown" } }),
	],
	["authentication extra key", received({ authentication: { dmarc: "pass", arc: "pass" } })],
	["raw null", received({ raw: null })],
	["raw undefined", received({ raw: undefined })],
	["raw text", received({ raw: "https://raw.resend.test/abc" })],
	["raw empty", received({ raw: {} })],
	[
		"raw an array with a url",
		received({ raw: Object.assign([], { download_url: "https://a.test/x" }) }),
	],
	["raw extra key", received({ raw: { download_url: "https://a.test/x", expires_at: "soon" } })],
	["url http", received({ raw: { download_url: "http://raw.resend.test/abc" } })],
	["url ftp", received({ raw: { download_url: "ftp://raw.resend.test/abc" } })],
	["url capitals", received({ raw: { download_url: "HTTPS://Raw.Resend.Test/A" } })],
	["url with spaces around", received({ raw: { download_url: "  https://a.test/x  " } })],
	[
		"url with tab and line breaks",
		received({ raw: { download_url: "https://exa\tmple.test/x\r\ny" } }),
	],
	["url one slash", received({ raw: { download_url: "https:/a.test/x" } })],
	["url no slashes", received({ raw: { download_url: "https:a.test" } })],
	["url no host", received({ raw: { download_url: "https://" } })],
	["url not a url", received({ raw: { download_url: "raw.resend.test/abc" } })],
	["url empty", received({ raw: { download_url: "" } })],
	["url a number", received({ raw: { download_url: 1 } })],
	["url 8000", received({ raw: { download_url: `https://a.test/${text(8000 - 15)}` } })],
	["url 8001", received({ raw: { download_url: `https://a.test/${text(8001 - 15)}` } })],
	["url 8000 emoji", received({ raw: { download_url: `https://a.test/${emoji(8000 - 15)}` } })],
	["url 8001 emoji", received({ raw: { download_url: `https://a.test/${emoji(8001 - 15)}` } })],
	[
		"url 8000 after trimming",
		received({ raw: { download_url: ` https://a.test/${text(8000 - 15)} ` } }),
	],
	[
		"url 8000 after tabs go",
		received({ raw: { download_url: `https://a.test/\t${text(8000 - 15)}` } }),
	],
];

const sentEmail: Cases = [
	["valid", { from: "Acme <news@acme.test>", to: ["x"] }],
	["from missing", {}],
	["from null", { from: null }],
	["from a number", { from: 1 }],
	["from 1000 emoji", { from: emoji(1000) }],
	["from 1001 emoji", { from: emoji(1001) }],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
];

const sending = (payload: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
	type: "email.sending.delivered",
	source: { type: "email.sending", domain: "acme.test" },
	metadata: { eventTimestamp: "2026-12-26T18:00:00Z" },
	payload: {
		messageId: "<abc@acme.test>",
		sender: "news@acme.test",
		recipient: "one@example.com",
		...payload,
	},
	...top,
});

const emailSendingEvent: Cases = [
	["valid", sending()],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
	["extra keys", sending({ extra: 1 }, { extra: 2 })],
	["type 100 emoji", sending({}, { type: emoji(100) })],
	["type 101 emoji", sending({}, { type: emoji(101) })],
	["source missing", sending({}, { source: undefined })],
	["source another type", sending({}, { source: { type: "email.routing", domain: "acme.test" } })],
	["source domain empty", sending({}, { source: { type: "email.sending", domain: "" } })],
	[
		"source domain 253 emoji",
		sending({}, { source: { type: "email.sending", domain: emoji(253) } }),
	],
	[
		"source domain 254 emoji",
		sending({}, { source: { type: "email.sending", domain: emoji(254) } }),
	],
	["source extra key", sending({}, { source: { type: "email.sending", domain: "a", zone: "z" } })],
	["metadata absent", (({ metadata: _, ...rest }) => rest)(sending())],
	["metadata null", sending({}, { metadata: null })],
	["metadata text", sending({}, { metadata: "x" })],
	["metadata empty", sending({}, { metadata: {} })],
	["metadata an array", sending({}, { metadata: [] })],
	["timestamp undefined", sending({}, { metadata: { eventTimestamp: undefined } })],
	["timestamp null", sending({}, { metadata: { eventTimestamp: null } })],
	["timestamp a number", sending({}, { metadata: { eventTimestamp: 5 } })],
	["timestamp 64 emoji", sending({}, { metadata: { eventTimestamp: emoji(64) } })],
	["timestamp 65 emoji", sending({}, { metadata: { eventTimestamp: emoji(65) } })],
	["metadata extra key", sending({}, { metadata: { eventTimestamp: "t", id: 1 } })],
	["payload missing", sending({}, { payload: undefined })],
	["messageId empty", sending({ messageId: "" })],
	["messageId 998 emoji", sending({ messageId: emoji(998) })],
	["messageId 999 emoji", sending({ messageId: emoji(999) })],
	["sender 2 emoji", sending({ sender: emoji(2) })],
	["sender 3 emoji", sending({ sender: emoji(3) })],
	["sender 320 emoji", sending({ sender: emoji(320) })],
	["sender 321 emoji", sending({ sender: emoji(321) })],
	["recipient 2", sending({ recipient: "ab" })],
	["recipient 321", sending({ recipient: text(321) })],
	["recipient a number", sending({ recipient: 1 })],
	...oddParts.flatMap(
		([label, part]): Cases => [
			[`delivery ${label}`, sending({ delivery: part })],
			[`bounce ${label}`, sending({ bounce: part })],
			[`failure ${label}`, sending({ failure: part })],
			[`rejection ${label}`, sending({ rejection: part })],
		],
	),
];

const inboundEvent: Cases = [
	["valid", { type: "email.received", data: {} }],
	["type 100 emoji", { type: emoji(100) }],
	["type 101 emoji", { type: emoji(101) }],
	["type missing", {}],
	["type a number", { type: 1 }],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
];

const inboundReceived: Cases = [
	["valid", { type: "email.received", data: { email_id: "abc-123_X", to: ["x"] } }],
	["email_id empty", { data: { email_id: "" } }],
	["email_id 100", { data: { email_id: text(100) } }],
	["email_id 101", { data: { email_id: text(101) } }],
	["email_id with a dot", { data: { email_id: "a.b" } }],
	["email_id with a line break", { data: { email_id: "abc\n" } }],
	["email_id a number", { data: { email_id: 1 } }],
	["data missing", {}],
	["data null", { data: null }],
	["data an array", { data: [] }],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
];

const removed = (data: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
	type: "contact.suppression.removed",
	created_at: "2026-12-26T18:00:00Z",
	data: { email: "one@example.com", origin: "bounce", source_id: "abc-1", ...data },
	...top,
});

const suppressionRemoved: Cases = [
	["valid", removed()],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
	["created_at absent", (({ created_at: _, ...rest }) => rest)(removed())],
	["created_at null", removed({}, { created_at: null })],
	["created_at 64 emoji", removed({}, { created_at: emoji(64) })],
	["created_at 65 emoji", removed({}, { created_at: emoji(65) })],
	["data missing", removed({}, { data: undefined })],
	["email missing", removed({ email: undefined })],
	["email a number", removed({ email: 1 })],
	["email 1000 emoji", removed({ email: emoji(1000) })],
	["email 1001 emoji", removed({ email: emoji(1001) })],
	["origin absent", removed({ origin: undefined })],
	["origin null", removed({ origin: null })],
	["origin a number", removed({ origin: 1 })],
	["origin 64 emoji", removed({ origin: emoji(64) })],
	["origin 65 emoji", removed({ origin: emoji(65) })],
	["source_id absent", (({ source_id: _, ...data }) => ({ data }))(removed().data)],
	["source_id undefined", removed({ source_id: undefined })],
	["source_id null", removed({ source_id: null })],
	["source_id empty", removed({ source_id: "" })],
	["source_id with a dot", removed({ source_id: "a.b" })],
	["source_id 101", removed({ source_id: text(101) })],
	["source_id a number", removed({ source_id: 1 })],
	["data extra key", removed({ reason: "x" })],
];

const asked = (over: Record<string, unknown> = {}) => ({
	organizationId: "org_1",
	provider: "resend",
	...over,
});

const providerAsked: Cases = [
	["valid", asked()],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
	["a date", new Date(0)],
	["an array with the keys", Object.assign([], asked())],
	["extra key", asked({ key: "re_abcdefgh" })],
	["organizationId missing", asked({ organizationId: undefined })],
	["organizationId empty", asked({ organizationId: "" })],
	["organizationId 64 emoji", asked({ organizationId: emoji(64) })],
	["organizationId 65 emoji", asked({ organizationId: emoji(65) })],
	["organizationId 65", asked({ organizationId: text(65) })],
	["organizationId a number", asked({ organizationId: 1 })],
	["organizationId NaN", asked({ organizationId: Number.NaN })],
	["organizationId Infinity", asked({ organizationId: Number.POSITIVE_INFINITY })],
	["organizationId null", asked({ organizationId: null })],
	["organizationId true", asked({ organizationId: true })],
	["organizationId an array", asked({ organizationId: ["org_1"] })],
	["organizationId an object", asked({ organizationId: {} })],
	["organizationId a date", asked({ organizationId: new Date(0) })],
	["provider missing", asked({ provider: undefined })],
	["provider another", asked({ provider: "postmark" })],
	["provider in capitals", asked({ provider: "Resend" })],
	["provider a number", asked({ provider: 1 })],
	["both wrong", asked({ organizationId: "", provider: "x" })],
	["both missing", {}],
];

const given = (over: Record<string, unknown> = {}) => asked({ key: "re_abcdefgh", ...over });

const keyGiven: Cases = [
	["valid", given()],
	["key with spaces around", given({ key: "  re_abcdefgh\n" })],
	["key 200 after re_", given({ key: `re_${text(200)}` })],
	["key 201 after re_", given({ key: `re_${text(201)}` })],
	["key 7 after re_", given({ key: "re_abcdefg" })],
	["key without re_", given({ key: "abcdefghij" })],
	["key with an emoji", given({ key: "re_abcdefgh\u{1F600}" })],
	["key empty", given({ key: "" })],
	["key missing", given({ key: undefined })],
	["key a number", given({ key: 1 })],
	["key null", given({ key: null })],
	["all three wrong", { organizationId: 1, provider: "x", key: "y" }],
	["all three missing", {}],
	...notObjects.map(([label, value]): [string, unknown] => [`not an object: ${label}`, value]),
];

export const PROVIDER_CASES = {
	madeWebhook,
	webhookState,
	receivedEmail,
	sentEmail,
	emailSendingEvent,
	inboundEvent,
	inboundReceived,
	suppressionRemoved,
	providerAsked,
	keyGiven,
} as const;
