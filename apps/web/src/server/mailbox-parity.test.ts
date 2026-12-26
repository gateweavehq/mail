import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Action as agentAddressAction } from "./directory/agent-addresses";
import { bundleSchema, part } from "./mailbox/history";
import { AgentAction as agentOutboxAction, Action as outboxAction } from "./mailbox/send";
import { MAILBOX_CASES } from "./mailbox-parity.cases";

vi.mock("cloudflare:workers", () => ({
	env: {},
	DurableObject: class {},
	WorkerEntrypoint: class {},
	waitUntil: () => {},
}));

// AGT-391: the outbox's actions (a person's and an agent's), a history import's bundle and key
// parts, and an agent's address changes move from zod to Valibot. Each input of
// mailbox-parity.cases.ts must get the answer zod 4.6.7 gave: the same yes or no, and the same
// output key for key and in the same order. Every refusal here is answered with a text of its own,
// so the words are not compared. Each schema is asked through `~standard.validate`, so this test
// is the same before and after the move.
// Record again (only on purpose, from zod): RECORD_MAILBOX_PARITY=1 bunx vitest run mailbox-parity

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

/** Each set's schemas; every one of a set's must give the recorded answers. */
/** An output as `plain` writes it; past 300 characters of JSON, its length and hash. */
function kept(value: unknown): unknown {
	const json = JSON.stringify(plain(value));
	if (json.length <= 300) return JSON.parse(json);
	return { $json: json.length, sha256: createHash("sha256").update(json).digest("hex") };
}

const SCHEMAS: Record<keyof typeof MAILBOX_CASES, Standard[]> = {
	send: [outboxAction, agentOutboxAction],
	messageActions: [outboxAction, agentOutboxAction],
	historyBundle: [bundleSchema],
	historyPart: [part],
	agentAddress: [agentAddressAction],
};

async function answersOf() {
	const all: Record<string, Record<string, Answer>> = {};
	for (const [name, cases] of Object.entries(MAILBOX_CASES)) {
		for (const [reader, schema] of SCHEMAS[name as keyof typeof MAILBOX_CASES].entries()) {
			const set = reader === 0 ? name : `${name} (reader ${reader + 1})`;
			all[set] = {};
			for (const [label, input] of cases) {
				if (label in all[set]) throw new Error(`${set}: "${label}" twice`);
				const result = (await schema["~standard"].validate(input)) as {
					value?: unknown;
					issues?: unknown;
				};
				all[set][label] = result.issues ? { ok: false } : { ok: true, output: kept(result.value) };
			}
		}
	}
	return all;
}

const FILE = new URL("./mailbox-parity.zod.json", import.meta.url);

describe("the moved page and action checks answer as zod 4.6.7 did", () => {
	it("gives zod's answer for every input", async () => {
		const answers = await answersOf();
		if (process.env.RECORD_MAILBOX_PARITY) {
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
