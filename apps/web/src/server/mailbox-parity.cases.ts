import {
	MAX_ATTACHMENTS,
	MAX_CONTEXT_LABEL,
	MAX_CONTEXT_URL,
	MAX_FILE_NAME,
	MAX_RECIPIENTS,
	MAX_SUBJECT,
} from "../lib/outbox";

// Inputs for mailbox-parity.test.ts: what reaches the outbox, a history import and an agent's
// address changes, good and bad. The answers were recorded from zod 4.6.7 before the move to
// Valibot. Each refusal is answered with a text of its own, so the move must give the same yes or
// no and the same output for every input.

type Case = [label: string, input: unknown];

const repeat = (count: number, unit = "a") => unit.repeat(count);
const emoji = (count: number) => repeat(count, "\u{1F600}");
const LONE = "\uD83D";

class Thing {
	readonly action = "send";
}

const odd: Case[] = [
	["absent", undefined],
	["null", null],
	["number", 5],
	["boolean", true],
	["array", ["a"]],
	["date", new Date(0)],
	["class instance", new Thing()],
];

function texts(max: number, min = 0): Case[] {
	const cases: Case[] = [
		...odd,
		["empty", ""],
		["space", " "],
		["one", "a"],
		["spaces around", "  a  "],
		["line break", "a\nb"],
		["carriage return", "a\rb"],
		["tab", "a\tb"],
		["upper", "AbC"],
		["lone half emoji", LONE],
		["at max", repeat(max)],
		["one over", repeat(max + 1)],
		["max emoji", emoji(max)],
		["over half max emoji", emoji(Math.floor(max / 2) + 1)],
		["max with spaces around", `  ${repeat(max)}  `],
	];
	if (min > 1) cases.push(["one short", repeat(min - 1)]);
	return cases;
}

const numbers: Case[] = [
	["zero", 0],
	["one", 1],
	["minus one", -1],
	["minus zero", -0],
	["half", 1.5],
	["big safe", Number.MAX_SAFE_INTEGER],
	["past safe", 2 ** 53],
	["infinity", Number.POSITIVE_INFINITY],
	["NaN", Number.NaN],
	["text number", "1"],
	["null", null],
	["absent", undefined],
	["million", 1_000_000],
	["million and one", 1_000_001],
	["365", 365],
	["366", 366],
	["8 MiB", 8 * 1024 * 1024],
	["8 MiB and one", 8 * 1024 * 1024 + 1],
];

const addresses: Case[] = [
	["plain", "ada@example.com"],
	["upper", "Ada@Example.COM"],
	["spaces around", "  ada@example.com  "],
	["named", "Ada <ada@example.com>"],
	["no domain", "ada@"],
	["no at", "ada.example.com"],
	["inner space", "ada lovelace@example.com"],
	["line break", "ada@example.com\nBcc: x@example.com"],
	["agent target", "@example.com"],
	["empty", ""],
	["number", 5],
	["null", null],
	["unicode", "adä@example.com"],
	["long", `${repeat(250)}@example.com`],
];

function lists(item: Case[], max: number): Case[] {
	const first = item[0]?.[1];
	return [
		...odd.filter(([label]) => label !== "array"),
		["empty", []],
		["one good", [first]],
		["at max", Array.from({ length: max }, () => first)],
		["one over", Array.from({ length: max + 1 }, () => first)],
		...item.map(([label, value]): Case => [`with ${label}`, [first, value]]),
	];
}

function shapes(base: Record<string, unknown>, fields: Record<string, Case[]>): Case[] {
	const cases: Case[] = [["base", base], ...odd, ["empty object", {}]];
	cases.push(["extra key", { ...base, extra: "x" }]);
	cases.push(["keys reversed", Object.fromEntries(Object.entries(base).reverse())]);
	cases.push(["as class instance", Object.assign(new Thing(), base)]);
	cases.push(["as null prototype", Object.assign(Object.create(null), base)]);
	cases.push(["as array with keys", Object.assign([], base)]);
	for (const [field, values] of Object.entries(fields)) {
		const { [field]: _, ...without } = base;
		cases.push([`${field} left out`, without]);
		cases.push([`${field} undefined`, { ...base, [field]: undefined }]);
		for (const [label, value] of values)
			cases.push([`${field} ${label}`, { ...base, [field]: value }]);
	}
	return cases;
}

function unique(cases: Case[]): Case[] {
	const seen = new Map<string, number>();
	return cases.map(([label, input]) => {
		const count = (seen.get(label) ?? 0) + 1;
		seen.set(label, count);
		return [count === 1 ? label : `${label} (${count})`, input];
	});
}

const DRAFT = "3f2c1a9e-8b7d-4c6e-9a5b-1d2e3f4a5b6c";
const send = { action: "send", to: ["ada@example.com"], subject: "Hello", draft: DRAFT };
const full = {
	...send,
	cc: ["grace@example.com"],
	text: "Hi",
	html: "<p>Hi</p>",
	attachments: [{ filename: "a.txt", contentType: "text/plain", content: "aGk=", contentId: null }],
	replyTo: "m1",
	from: "Me@Example.com",
	template: { name: "welcome", version: 2 },
	context: { url: "https://example.com/a", label: "Ticket 4" },
};
const file = { filename: "a.txt", content: "aGk=" };

const sendCases: Case[] = [
	...shapes(send, {
		action: [
			["send-again", "send-again"],
			["unknown", "nope"],
			["upper", "SEND"],
		],
		to: lists(addresses, MAX_RECIPIENTS),
		subject: texts(MAX_SUBJECT, 1),
		draft: [
			["upper", DRAFT.toUpperCase()],
			["nil", "00000000-0000-0000-0000-000000000000"],
			["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
			["max in capitals", "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"],
			["zeros ending in a capital", "00000000-0000-0000-0000-00000000000A"],
			["version 0", "3f2c1a9e-8b7d-0c6e-9a5b-1d2e3f4a5b6c"],
			["version 9", "3f2c1a9e-8b7d-9c6e-9a5b-1d2e3f4a5b6c"],
			["variant c", "3f2c1a9e-8b7d-4c6e-ca5b-1d2e3f4a5b6c"],
			["braces", `{${DRAFT}}`],
			["no dashes", DRAFT.replaceAll("-", "")],
			["spaces around", ` ${DRAFT} `],
			["number", 5],
		],
	}),
	...shapes(full, {
		cc: lists(addresses, MAX_RECIPIENTS),
		text: [["null", null], ...texts(10)],
		html: [["null", null], ...texts(10)],
		attachments: [
			...lists([["file", file]], MAX_ATTACHMENTS),
			...shapes(file, {
				filename: texts(MAX_FILE_NAME * 2),
				contentType: [["null", null], ...texts(200)],
				content: texts(10),
				contentId: [["null", null], ...texts(200)],
			}).map(([label, value]): Case => [`one ${label}`, [value]]),
		],
		replyTo: [["null", null], ...texts(100, 1)],
		from: [["null", null], ...texts(254)],
		template: [
			["null", null],
			...shapes({ name: "welcome", version: 1 }, { name: texts(100), version: numbers }),
		],
		context: [
			["null", null],
			...shapes(
				{ url: "https://example.com" },
				{
					url: texts(MAX_CONTEXT_URL * 2),
					label: [["null", null], ...texts(MAX_CONTEXT_LABEL * 4)],
				},
			),
		],
	}),
];

const messageActions: Case[] = ["send-again", "discard", "approve"].flatMap((action) =>
	shapes({ action, message: "m1" }, { message: texts(100, 1) }).map(
		([label, value]): Case => [`${action} ${label}`, value],
	),
);

const HASH = "a".repeat(64);
const attachment = {
	id: "f1",
	filename: "a.txt",
	mimetype: "text/plain",
	size: 2,
	content_id: null,
	disposition: null,
	sha256: HASH,
	bytesBase64: "aGk=",
};
const historyMessage = {
	id: "m1",
	folder_id: "inbox",
	subject: "Hi",
	sender: "ada@example.com",
	recipient: "me@example.com",
	cc: null,
	bcc: null,
	date: "2026-01-01 00:00:00",
	read: true,
	starred: false,
	body: "Hello",
	in_reply_to: null,
	email_references: null,
	thread_id: null,
	message_id: "<a@example.com>",
	raw_headers: null,
	attachments: [attachment],
};
const bundle = {
	version: 1,
	target: { workspaceId: "w1", mailboxId: "b1" },
	source: { system: "cloudflare-agentic-inbox", address: "me@example.com" },
	folders: [{ id: "inbox", name: "Inbox" }],
	messages: [historyMessage],
};
const parts: Case[] = [
	...texts(128, 1),
	["dash and underscore", "a-b_C9"],
	["dot", "a.b"],
	["slash", "a/b"],
	["unicode", "ä"],
];
const emails: Case[] = [
	...addresses,
	["dotted", "a.b@example.co"],
	["leading dot", ".a@example.com"],
	["double dot", "a..b@example.com"],
	["apostrophe", "o'neil@example.com"],
	["plus", "a+b@example.com"],
	["one-letter tld", "a@example.c"],
	["ip", "a@127.0.0.1"],
	["at 320", `${repeat(64)}@${repeat(251)}.com`],
	["over 320", `${repeat(64)}@${repeat(252)}.com`],
];

const historyCases: Case[] = shapes(bundle, {
	version: [
		["two", 2],
		["text", "1"],
	],
	target: shapes(bundle.target, { workspaceId: parts, mailboxId: parts }),
	source: shapes(bundle.source, {
		system: [
			["other", "other"],
			["upper", "Cloudflare-Agentic-Inbox"],
		],
		address: emails,
	}),
	folders: [
		...lists([["folder", { id: "inbox", name: "Inbox" }]], 3),
		...shapes({ id: "inbox", name: "Inbox" }, { id: texts(5), name: texts(5) }).map(
			([label, value]): Case => [`one ${label}`, [value]],
		),
	],
	messages: [
		...lists([["message", historyMessage]], 3),
		...shapes(historyMessage, {
			subject: [["null", null], ...texts(5)],
			read: [
				["false", false],
				["text", "true"],
				["number", 1],
				["null", null],
			],
			attachments: [
				...lists([["attachment", attachment]], 3),
				...shapes(attachment, {
					size: numbers,
					sourceSize: numbers,
					sha256: [
						["upper", HASH.toUpperCase()],
						["short", "a".repeat(63)],
						["long", "a".repeat(65)],
						["not hex", "g".repeat(64)],
						["trailing newline", `${HASH}\n`],
					],
					bytesBase64: texts(8),
					disposition: [["inline", "inline"], ...texts(5)],
				}).map(([label, value]): Case => [`one ${label}`, [value]]),
			],
		}).map(([label, value]): Case => [`one ${label}`, [value]]),
	],
});

const addressCases: Case[] = [
	...shapes(
		{ action: "make", domain: "example.com" },
		{
			action: [
				["end", "end"],
				["unknown", "nope"],
			],
			domain: texts(300),
			localPart: [["null", null], ...texts(300)],
			days: numbers,
		},
	),
	...shapes({ action: "end", id: "a1" }, { id: texts(64, 1) }),
];

const CASES = {
	send: sendCases,
	messageActions,
	historyBundle: historyCases,
	historyPart: parts,
	agentAddress: addressCases,
} satisfies Record<string, Case[]>;

export const MAILBOX_CASES = Object.fromEntries(
	Object.entries(CASES).map(([name, cases]) => [name, unique(cases)]),
) as Record<keyof typeof CASES, Case[]>;
