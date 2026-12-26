import { MAX_TEMPLATE_NAME, MAX_VARIABLES } from "../../lib/templates";
import { MAX_WEBHOOK_MAILBOXES, WEBHOOK_EVENTS } from "../../lib/webhooks";

/**
 * Inputs for the schemas the gateways read requests with, and the webhook and template inputs
 * behind them. What zod 4.6.7 answered for each is in answers.json, recorded before the move to
 * Valibot; gateway-inputs.test.ts holds the schemas to it.
 */

class Box {
	url = "https://example.com/hook";
}
const nullProto = Object.assign(Object.create(null) as object, { url: "https://example.com/hook" });

const emoji = (n: number) => "😀".repeat(n);
const lone = "\ud800";
const id64 = "i".repeat(64);
const strangeValues: unknown[] = [
	undefined,
	null,
	true,
	0,
	-1,
	1.5,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	"",
	" ",
	"x",
	[],
	{},
	[1],
	new Date(0),
	new Map(),
	new Box(),
	nullProto,
];

const urls: unknown[] = [
	...strangeValues,
	"https://example.com/hook",
	"http://example.com",
	"HTTPS://EXAMPLE.COM/A",
	"  https://example.com/padded  ",
	"https://exa\tmple.com/a\nb",
	"https://example.com/\r\n",
	"\thttps://example.com/",
	"https:example.com",
	"https:/example.com",
	"http//example.com",
	"https://",
	"https://a b.com",
	"ftp://example.com",
	"javascript:alert(1)",
	"mailto:a@example.com",
	"data:text/plain,hi",
	"https://user:pass@example.com:8443/p?q=1#f",
	"https://[::1]/",
	"https://127.0.0.1/",
	"https://éxample.com/ü",
	`https://example.com/${"a".repeat(2048 - 20)}`,
	`https://example.com/${"a".repeat(2048 - 19)}`,
	`https://example.com/${"a".repeat(2048 - 20)}  `,
	`https://example.com/${emoji(2048 - 20)}`,
	`https://example.com/${emoji(2048 - 19)}`,
	`https://example.com/${lone}`,
	`ftp://example.com/${"a".repeat(2100)}`,
];

const events: unknown[] = [
	...strangeValues,
	["message.received"],
	[...WEBHOOK_EVENTS],
	[...WEBHOOK_EVENTS].reverse(),
	["message.sent", "message.received", "message.sent"],
	[...WEBHOOK_EVENTS, ...WEBHOOK_EVENTS],
	[...WEBHOOK_EVENTS, ...WEBHOOK_EVENTS, "message.received"],
	["message.nope"],
	["message.received", "MESSAGE.SENT"],
	["message.received", 1],
	[null],
	["message.received", undefined],
];

const mailboxes: unknown[] = [
	...strangeValues,
	["mb_1"],
	["mb_2", "mb_1", "mb_2"],
	[id64],
	["i".repeat(65)],
	[emoji(64)],
	[emoji(65)],
	[lone],
	[""],
	["a", ""],
	["a", 1],
	Array.from({ length: MAX_WEBHOOK_MAILBOXES }, (_, i) => `mb_${i}`),
	Array.from({ length: MAX_WEBHOOK_MAILBOXES + 1 }, (_, i) => `mb_${i}`),
	Array.from({ length: MAX_WEBHOOK_MAILBOXES + 1 }, () => "mb_same"),
];

const good = {
	url: "https://example.com/hook",
	events: ["message.received"],
	mailboxIds: null,
};

const webhookInputs: unknown[] = [
	...strangeValues,
	good,
	{ ...good, extra: 1 },
	{ ...good, mailboxIds: ["mb_2", "mb_1"] },
	{ url: good.url, events: good.events },
	{ url: good.url, mailboxIds: null },
	{ events: good.events, mailboxIds: null },
	{ url: 1, events: 1, mailboxIds: 1 },
	{ url: "nope", events: [], mailboxIds: [] },
	{ ...good, url: "nope", events: ["message.nope"] },
	{ ...good, events: [], mailboxIds: [""] },
	{ ...good, mailboxIds: undefined },
	Object.assign(new Box(), { events: good.events, mailboxIds: null }),
	...urls.map((url) => ({ ...good, url })),
	...events.map((list) => ({ ...good, events: list })),
	...mailboxes.map((list) => ({ ...good, mailboxIds: list })),
];

const webhookPatches: unknown[] = [
	...strangeValues,
	{ active: true },
	{ active: false },
	{ active: "yes" },
	{ active: null },
	{ active: undefined },
	{ url: undefined, events: undefined, mailboxIds: undefined },
	{ mailboxIds: null },
	{ url: "https://example.com/b", extra: true },
	{ url: "nope", active: 1 },
	{ events: [], active: true },
	{ events: ["message.sent", "message.received"] },
	...urls.map((url) => ({ url })),
	...events.map((list) => ({ events: list })),
	...mailboxes.map((list) => ({ mailboxIds: list })),
];

const ids: unknown[] = [...strangeValues, "w", id64, "i".repeat(65), emoji(64), emoji(65), lone];

const webhookActions: unknown[] = [
	...strangeValues,
	{ action: "create", input: good },
	{ action: "create", input: good, id: "x" },
	{ action: "create" },
	{ action: "create", input: { url: "nope" } },
	{ action: "update", id: "w", patch: { active: false } },
	{ action: "update", id: "w", patch: {} },
	{ action: "update", id: "w" },
	{ action: "update", patch: { active: false } },
	{ action: "update", id: "", patch: { url: "nope" } },
	{ action: "nope", id: "w" },
	{ action: "CREATE", input: good },
	{ action: 1 },
	{ id: "w" },
	{ action: "redeliver", id: "w" },
	{ action: "redeliver", deliveryId: "d" },
	...ids.flatMap((id) => (["delete", "rotate", "test"] as const).map((action) => ({ action, id }))),
	...ids.map((deliveryId) => ({ action: "redeliver", deliveryId })),
	...webhookInputs
		.slice(strangeValues.length, strangeValues.length + 40)
		.map((input) => ({ action: "create", input })),
	...webhookPatches.map((patch) => ({ action: "update", id: "w", patch })),
];

const templateNames: unknown[] = [
	...strangeValues,
	"Welcome",
	"  Welcome  ",
	"\tWelcome\n",
	"Wel\ncome",
	"Wel\u2028come",
	"Wel\u202ecome",
	"Wel\u0000come",
	"a".repeat(MAX_TEMPLATE_NAME),
	"a".repeat(MAX_TEMPLATE_NAME + 1),
	` ${"a".repeat(MAX_TEMPLATE_NAME)} `,
	emoji(MAX_TEMPLATE_NAME),
	emoji(MAX_TEMPLATE_NAME + 1),
	lone,
	"\u00a0",
	"\ufeffName",
];

const template = {
	name: "Welcome",
	subject: "Hi {{name}}",
	body: "Hello {{name}}",
	variables: ["name"],
};
const templateInputs: unknown[] = [
	...strangeValues,
	template,
	{ ...template, extra: 1 },
	{ name: "Welcome" },
	{ ...template, variables: undefined },
	{ ...template, name: "", subject: "", body: "", variables: 1 },
	{ ...template, body: "a\r\nb\rc\n{{name}}" },
	{ ...template, body: "   \r\n " },
	{ ...template, body: "a".repeat(100_000) },
	{ ...template, body: "a".repeat(100_001) },
	{ ...template, body: `${emoji(100_000)}` },
	{ ...template, body: `${emoji(100_001)}` },
	{ ...template, subject: "  Hi  " },
	{ ...template, subject: "s".repeat(998) },
	{ ...template, subject: "s".repeat(999) },
	{ ...template, subject: `  ${"s".repeat(998)}  ` },
	{ ...template, subject: emoji(999) },
	{ ...template, variables: [] },
	{ ...template, variables: ["name", "other"] },
	{ ...template, variables: ["v".repeat(64)] },
	{ ...template, variables: ["v".repeat(65)] },
	{ ...template, variables: [emoji(65)] },
	{ ...template, variables: [1] },
	{ ...template, variables: Array.from({ length: MAX_VARIABLES }, (_, i) => `v${i}`) },
	{ ...template, variables: Array.from({ length: MAX_VARIABLES + 1 }, (_, i) => `v${i}`) },
	{ ...template, body: "Hello {{missing}}" },
	{ ...template, body: "Hello {{name" },
	{ ...template, subject: "Hi {{other}}", variables: ["name"] },
	{ ...template, body: "\ue000 marker" },
	{ ...template, name: "Wel\ncome", body: "" },
	{ ...template, name: "a".repeat(MAX_TEMPLATE_NAME + 1), subject: "s".repeat(999) },
	...templateNames.map((name) => ({ ...template, name })),
];

const audienceActions: unknown[] = [
	...strangeValues,
	{ action: "save", id: null, input: template },
	{ action: "save", id: "t", input: 1 },
	{ action: "save", id: "t" },
	{ action: "save", input: template },
	{ action: "save", id: undefined, input: template },
	{ action: "save", id: null, input: undefined },
	{ action: "save", id: "t", input: template, extra: true },
	{ action: "remove", id: null },
	{ action: "remove" },
	{ action: "nope" },
	...ids.flatMap((id) => [
		{ action: "remove", id },
		{ action: "save", id, input: {} },
	]),
];

const suppressionActions: unknown[] = [
	...strangeValues,
	{ action: "remove" },
	{ action: "remove", id: "s", extra: 1 },
	{ action: "nope", id: "s" },
	{ id: "s" },
	...ids.map((id) => ({ action: "remove", id })),
];

const names: unknown[] = [
	...strangeValues,
	"example.com",
	"a".repeat(300),
	"a".repeat(301),
	emoji(300),
	emoji(301),
	lone,
];
const days: unknown[] = [
	...strangeValues,
	1,
	365,
	366,
	30.5,
	2 ** 60,
	-0,
	"30",
	Number.NEGATIVE_INFINITY,
];
const many = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`);

const directoryActions: unknown[] = [
	...strangeValues,
	{ action: "check-receiving" },
	{ action: "check-receiving", id: "x" },
	{ action: "nope" },
	...names.flatMap((name) => [
		{ action: "add-domain", name },
		{ action: "add-mailbox", name },
		{ action: "add-mailbox", name, everyone: true },
	]),
	{ action: "add-mailbox", name: "Inbox", everyone: "yes" },
	{ action: "add-mailbox", name: "Inbox", everyone: null },
	{ action: "add-mailbox", name: "Inbox", everyone: undefined },
	...ids.flatMap((id) => [
		{ action: "check-domain", id },
		{ action: "remove-domain", id },
		{ action: "remove-mailbox", id },
		{ action: "remove-address", id },
	]),
	...["cloudflare", "resend", "RESEND", "", null, 1].flatMap((value) => [
		{ action: "set-domain-sending", id: "d", sendsWith: value },
		{ action: "set-domain-receiving", id: "d", receivesWith: value },
	]),
	{ action: "set-domain-sending", sendsWith: "resend" },
	{ action: "set-mailbox-access", mailboxId: "m", everyone: false, memberIds: [] },
	{
		action: "set-mailbox-access",
		mailboxId: "m",
		everyone: true,
		memberIds: ["a"],
		senderIds: ["a"],
	},
	{
		action: "set-mailbox-access",
		mailboxId: "m",
		everyone: false,
		memberIds: ["a"],
		senderIds: undefined,
	},
	{
		action: "set-mailbox-access",
		mailboxId: "m",
		everyone: false,
		memberIds: ["a"],
		senderIds: null,
	},
	{ action: "set-mailbox-access", mailboxId: "m", everyone: false, memberIds: [""] },
	{ action: "set-mailbox-access", mailboxId: "m", everyone: false, memberIds: [1] },
	{ action: "set-mailbox-access", mailboxId: "m", everyone: false, memberIds: many(1000) },
	{ action: "set-mailbox-access", mailboxId: "m", everyone: false, memberIds: many(1001) },
	{
		action: "set-mailbox-access",
		mailboxId: "m",
		everyone: false,
		memberIds: [],
		senderIds: many(1001),
	},
	{ action: "set-mailbox-access", mailboxId: "m", everyone: 0, memberIds: [] },
	{ action: "set-mailbox-access", mailboxId: "m", memberIds: [] },
	...days.map((expiresInDays) => ({
		action: "add-address",
		domainId: "d",
		mailboxId: "m",
		localPart: "hi",
		expiresInDays,
	})),
	{ action: "add-address", domainId: "d", mailboxId: "m", localPart: "hi" },
	{
		action: "add-address",
		domainId: "d",
		mailboxId: "m",
		localPart: "a".repeat(301),
		expiresInDays: null,
	},
	{ action: "add-address", domainId: "", mailboxId: "m", localPart: "hi", expiresInDays: null },
];

/**
 * Lists past their maximum with wrong items in them, and at it. zod counted a list's items before it
 * read any (core/schemas.js `capSize`), so a list that is too long was refused for that alone, in
 * the maximum's own words. Added after the rest (MAIL-98), so each set's earlier answers keep
 * their place.
 */
const longEvents: unknown[] = [
	Array.from({ length: WEBHOOK_EVENTS.length * 2 + 1 }, () => "message.nope"),
	Array.from({ length: WEBHOOK_EVENTS.length * 2 + 1 }, () => 1),
	[...WEBHOOK_EVENTS, ...WEBHOOK_EVENTS, "message.nope"],
	Array.from({ length: WEBHOOK_EVENTS.length * 2 }, () => "message.nope"),
];
const longMailboxes: unknown[] = [
	Array.from({ length: MAX_WEBHOOK_MAILBOXES + 1 }, () => ""),
	Array.from({ length: MAX_WEBHOOK_MAILBOXES + 1 }, () => 1),
	[...Array.from({ length: MAX_WEBHOOK_MAILBOXES }, (_, i) => `mb_${i}`), "i".repeat(65)],
	Array.from({ length: MAX_WEBHOOK_MAILBOXES }, () => ""),
];
const longVariables: unknown[] = [
	Array.from({ length: MAX_VARIABLES + 1 }, () => 1),
	Array.from({ length: MAX_VARIABLES + 1 }, () => "v".repeat(65)),
	[...Array.from({ length: MAX_VARIABLES }, (_, i) => `v${i}`), emoji(65)],
	Array.from({ length: MAX_VARIABLES }, () => 1),
];
const longWebhookPatches: unknown[] = [
	...longEvents.map((list) => ({ events: list })),
	...longMailboxes.map((list) => ({ mailboxIds: list })),
];

export const CASES = {
	webhookInput: [
		...webhookInputs,
		...longEvents.map((list) => ({ ...good, events: list })),
		...longMailboxes.map((list) => ({ ...good, mailboxIds: list })),
	],
	webhookPatch: [...webhookPatches, ...longWebhookPatches],
	webhookUrl: urls,
	webhookEvents: [...events, ...longEvents],
	webhookActions: [
		...webhookActions,
		...longWebhookPatches.map((patch) => ({ action: "update", id: "w", patch })),
		...longEvents.map((list) => ({ action: "create", input: { ...good, events: list } })),
	],
	templateName: templateNames,
	templateInput: [
		...templateInputs,
		...longVariables.map((variables) => ({ ...template, variables })),
	],
	audienceActions,
	suppressionActions,
	directoryActions,
} satisfies Record<string, unknown[]>;

export type CaseSet = keyof typeof CASES;
export const CASE_SETS = Object.keys(CASES) as CaseSet[];

/** Writes an answer as text, keeping what JSON drops: undefined, NaN, Infinity and key order. */
export function describe(value: unknown): string {
	return JSON.stringify(value, (_key, item: unknown) => {
		if (item === undefined) return "<undefined>";
		if (typeof item === "number" && !Number.isFinite(item)) return `<${item}>`;
		if (Object.is(item, -0)) return "<-0>";
		return item;
	});
}
