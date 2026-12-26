// Inputs for page-parity.test.ts: what reaches the pages' server functions, the image and Trash
// changes, an agent's credential and a history file's name, good and bad. The answers were
// recorded from zod 4.6.7 before the move to Valibot. These refusals are all answered with a text
// of their own, so the move must give the same yes or no and the same output for every input.

type Case = [label: string, input: unknown];

const repeat = (count: number, unit = "a") => unit.repeat(count);
/** An emoji is one code point but two UTF-16 units. */
const emoji = (count: number) => repeat(count, "\u{1F600}");
/** Half of an emoji: one code point, one UTF-16 unit, not valid text. */
const LONE = "\uD83D";

class Thing {
	readonly id = "made-by-a-class";
}

const odd: Case[] = [
	["absent", undefined],
	["null", null],
	["number", 5],
	["NaN", Number.NaN],
	["boolean", true],
	["array", ["a"]],
	["empty object", {}],
	["date", new Date(0)],
	["map", new Map()],
	["class instance", new Thing()],
	["null prototype", Object.create(null)],
];

/** Text around the limits `min` and `max`, counted both in code points and in UTF-16 units. */
function texts(min: number, max?: number): Case[] {
	const cases: Case[] = [
		["empty", ""],
		["space", " "],
		["one", "a"],
		["spaces around", "  a  "],
		["lone half emoji", LONE],
		["one emoji", emoji(1)],
		["upper and odd", "Ab-C_d.e/f?g#h"],
	];
	if (min > 1) cases.push(["one short", repeat(min - 1)], ["at min", repeat(min)]);
	if (max !== undefined)
		cases.push(
			["at max", repeat(max)],
			["one over", repeat(max + 1)],
			["max emoji", emoji(max)],
			["half max emoji", emoji(Math.ceil(max / 2))],
			["over half max emoji", emoji(Math.floor(max / 2) + 1)],
			["max with lone half", repeat(max - 1) + LONE],
		);
	else cases.push(["long", repeat(20_000)]);
	return [...odd, ...cases];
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
	["big int", 1n],
];

/** `base`, then `base` with each field set to each of its values, left out, and with extras. */
function shapes(base: Record<string, unknown>, fields: Record<string, Case[]>): Case[] {
	const cases: Case[] = [["base", base], ...odd.filter(([label]) => label !== "empty object")];
	cases.push(["extra key", { ...base, extra: "x" }]);
	cases.push(["keys reversed", Object.fromEntries(Object.entries(base).reverse())]);
	cases.push(["as class instance", Object.assign(new Thing(), base)]);
	cases.push(["as null prototype", Object.assign(Object.create(null), base)]);
	cases.push(["as array with keys", Object.assign([], base)]);
	for (const [field, values] of Object.entries(fields)) {
		const { [field]: _, ...without } = base;
		cases.push([`${field} left out`, without]);
		for (const [label, value] of values)
			cases.push([`${field} ${label}`, { ...base, [field]: value }]);
	}
	return cases;
}

const cursor = (key: string): Case[] => [
	["null", null],
	...shapes({ [key]: 5, id: "m1" }, { [key]: numbers, id: texts(1, 100) }),
];

const slug = texts(1, 100);
const id = texts(1, 100);

/** The same cases with each label made unique, so every answer is kept. */
function unique(cases: Case[]): Case[] {
	const seen = new Map<string, number>();
	return cases.map(([label, input]) => {
		const count = (seen.get(label) ?? 0) + 1;
		seen.set(label, count);
		return [count === 1 ? label : `${label} (${count})`, input];
	});
}

const CASES = {
	slug: texts(1),
	invitation: texts(1, 128),
	consent: shapes({ clientId: "client" }, { clientId: texts(1, 256) }),
	agent: shapes({ slug: "acme", agentId: "agent" }, { slug: texts(1), agentId: texts(1) }),
	agentLog: shapes(
		{ slug: "acme", agentId: "agent", kind: null, before: null },
		{
			slug: texts(1),
			agentId: texts(1),
			kind: [
				["sent", "sent"],
				["first kind", "sent"],
				["unknown", "nope"],
				["upper", "SENT"],
				["prototype key", "toString"],
				["number", 1],
				["absent", undefined],
			],
			before: [["null", null], ...shapes({ at: 5, id: "e1" }, { at: numbers, id: texts(1, 100) })],
		},
	),
	mailboxPage: shapes(
		{ workspace: "acme", mailbox: "box", before: null },
		{ workspace: slug, mailbox: id, before: cursor("arrivedAt") },
	),
	mailbox: shapes({ workspace: "acme", mailbox: "box" }, { workspace: slug, mailbox: id }),
	trash: shapes({ workspace: "acme", mailbox: "box" }, { workspace: texts(1), mailbox: texts(1) }),
	threads: shapes(
		{ workspace: "acme", mailbox: "box", before: null, query: null },
		{
			workspace: slug,
			mailbox: id,
			before: cursor("latestAt"),
			query: [["null", null], ...texts(0, 1000)],
		},
	),
	thread: shapes(
		{ workspace: "acme", mailbox: "box", thread: "t1", before: null },
		{ workspace: slug, mailbox: id, thread: id, before: cursor("arrivedAt") },
	),
	message: shapes(
		{ workspace: "acme", mailbox: "box", message: "m1" },
		{ workspace: slug, mailbox: id, message: id },
	),
	imageAction: [
		...shapes(
			{ action: "allow", mailbox: "box", message: "m1" },
			{
				action: [
					["stop", "stop"],
					["unknown", "nope"],
					["upper", "ALLOW"],
					["number", 1],
				],
				mailbox: texts(1, 64),
				message: texts(1, 64),
			},
		),
		...shapes(
			{ action: "stop", domain: "example.com" },
			{
				action: [["allow", "allow"]],
				domain: texts(1, 253),
			},
		),
	],
	trashAction: [
		...shapes(
			{ action: "restore", id: "m1" },
			{
				action: [
					["delete-forever", "delete-forever"],
					["empty", "empty"],
					["unknown", "nope"],
				],
				id: texts(1, 100),
			},
		),
		...shapes({ action: "delete-forever", id: "m1" }, { id: texts(1, 100) }),
		...shapes({ action: "empty" }, { action: [["restore", "restore"]] }),
	],
	credential: shapes(
		{ v: 1, m: "member", c: "consent", e: 1_700_000_000_000 },
		{
			v: [
				["two", 2],
				["text one", "1"],
				["true", true],
			],
			m: texts(1, 64),
			c: texts(1, 256),
			e: numbers,
		},
	),
	historyName: texts(1, 512),
} satisfies Record<string, Case[]>;

export const PAGE_CASES = Object.fromEntries(
	Object.entries(CASES).map(([name, cases]) => [name, unique(cases)]),
) as Record<keyof typeof CASES, Case[]>;
