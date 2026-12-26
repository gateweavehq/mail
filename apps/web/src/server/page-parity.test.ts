import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
	agentInput,
	agentLogInput,
	consentInput,
	invitationInput,
	mailboxInput,
	mailboxPageInput,
	messageInput,
	slugInput,
	threadInput,
	threadsInput,
	trashInput,
} from "../lib/page-inputs";
import { payloadSchema } from "./auth/agent-credentials";
import { Action as imageAction } from "./images";
import { identifier } from "./mailbox/history-view";
import { trashAction } from "./mailbox/read";
import { PAGE_CASES } from "./page-parity.cases";

vi.mock("cloudflare:workers", () => ({
	env: {},
	DurableObject: class {},
	WorkerEntrypoint: class {},
	waitUntil: () => {},
}));

// AGT-391: the pages' server function inputs, the image and Trash changes, an agent's credential
// and a history file's name move from zod to Valibot. Each input of page-parity.cases.ts must get
// the answer zod 4.6.7 gave: the same yes or no, and the same output key for key and in the same
// order. Every refusal here is answered with a text of its own, so the words are not compared.
// Each schema is asked through `~standard.validate`, as TanStack Start asks a server function's,
// so this test is the same before and after the move.
// Record again (only on purpose, from zod): RECORD_PAGE_PARITY=1 bunx vitest run page-parity

type Answer = { ok: boolean; output?: unknown };
type Standard = {
	"~standard": {
		validate: (value: unknown) => { value?: unknown; issues?: unknown } | Promise<unknown>;
	};
};

/** A value as JSON can hold it: undefined, odd numbers and odd objects named. */
function plain(value: unknown): unknown {
	if (value === undefined) return { $undefined: true };
	if (typeof value === "bigint") return { $bigint: String(value) };
	if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0)))
		return { $number: Object.is(value, -0) ? "-0" : String(value) };
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map(plain);
	const prototype = Object.getPrototypeOf(value);
	const kind =
		prototype === Object.prototype
			? undefined
			: prototype === null
				? "null"
				: prototype.constructor.name;
	const entries = Object.entries(value).map(([key, item]) => [key, plain(item)]);
	return kind ? { $kind: kind, entries } : Object.fromEntries(entries);
}

const SCHEMAS: Record<keyof typeof PAGE_CASES, Standard> = {
	slug: slugInput(),
	invitation: invitationInput(),
	consent: consentInput(),
	agent: agentInput(),
	agentLog: agentLogInput(),
	mailboxPage: mailboxPageInput(),
	mailbox: mailboxInput(),
	trash: trashInput(),
	threads: threadsInput(),
	thread: threadInput(),
	message: messageInput(),
	imageAction,
	trashAction,
	credential: payloadSchema,
	historyName: identifier,
};

async function answersOf() {
	const all: Record<string, Record<string, Answer>> = {};
	for (const [name, cases] of Object.entries(PAGE_CASES)) {
		const schema = SCHEMAS[name as keyof typeof PAGE_CASES];
		all[name] = {};
		for (const [label, input] of cases) {
			if (label in all[name]) throw new Error(`${name}: "${label}" twice`);
			const result = (await schema["~standard"].validate(input)) as {
				value?: unknown;
				issues?: unknown;
			};
			all[name][label] = result.issues ? { ok: false } : { ok: true, output: plain(result.value) };
		}
	}
	return all;
}

const FILE = new URL("./page-parity.zod.json", import.meta.url);

describe("the moved page and action checks answer as zod 4.6.7 did", () => {
	it("gives zod's answer for every input", async () => {
		const answers = await answersOf();
		if (process.env.RECORD_PAGE_PARITY) {
			writeFileSync(FILE, `${JSON.stringify(answers, null, "\t")}\n`);
			return;
		}
		const recorded = JSON.parse(readFileSync(FILE, "utf8")) as typeof answers;
		expect(Object.keys(answers)).toEqual(Object.keys(recorded));
		for (const name of Object.keys(recorded)) {
			expect({ [name]: answers[name] }).toEqual({ [name]: recorded[name] });
			// toEqual ignores the order of keys; the text does not.
			expect(JSON.stringify(answers[name])).toBe(JSON.stringify(recorded[name]));
		}
	});
});
