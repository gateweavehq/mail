import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { PAYLOAD_CASES } from "./payload-parity.cases";
import recorded from "./payload-parity.zod.json";
import { Addressed, Entry, Listed } from "./providers/email-sending";
import { ResendEmailEvent } from "./resend-events";

// AGT-391: the provider payloads in resend-events.ts and providers/email-sending.ts move from zod to
// Valibot. Each input of payload-parity.cases.ts must get the answer zod 4.6.7 gave: the same yes or
// no, and the same output, key for key and in the same order.
// The answers were recorded on the parent of the commit that moved these schemas, from zod. Never
// record them again from the Valibot schemas: the test would then compare them with themselves.

type Answer = { ok: boolean; output?: unknown };

const SCHEMAS = {
	resendEmailEvent: ResendEmailEvent,
	emailSendingEntry: Entry,
	emailSendingAddressed: Addressed,
	emailSendingListed: Listed,
};

/** A value as JSON can hold it: undefined, a key present but undefined, and odd objects named. */
function plain(value: unknown): unknown {
	if (value === undefined) return { $undefined: true };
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

function answer(schema: (typeof SCHEMAS)[keyof typeof SCHEMAS], input: unknown): Answer {
	const result = v.safeParse(schema, input);
	return result.success ? { ok: true, output: plain(result.output) } : { ok: false };
}

const answers = Object.fromEntries(
	Object.entries(PAYLOAD_CASES).map(([name, cases]) => [
		name,
		Object.fromEntries(
			cases.map(([label, input]) => [label, answer(SCHEMAS[name as keyof typeof SCHEMAS], input)]),
		),
	]),
);

describe("provider payloads give zod's answers", () => {
	for (const [name, cases] of Object.entries(PAYLOAD_CASES)) {
		it(`${name}: ${cases.length} inputs`, () => {
			const want = (recorded as Record<string, unknown>)[name];
			expect(answers[name]).toStrictEqual(want);
			// toStrictEqual ignores the order of keys; the text does not.
			expect(JSON.stringify(answers[name])).toBe(JSON.stringify(want));
		});
	}

	it("has a recorded answer for every input, and no more", () => {
		for (const [name, cases] of Object.entries(PAYLOAD_CASES)) {
			const labels = cases.map(([label]) => label);
			expect(new Set(labels).size).toBe(labels.length);
			expect(Object.keys((recorded as Record<string, object>)[name] ?? {})).toEqual(labels);
		}
	});

	it("records both answers: some inputs pass and some are refused", () => {
		for (const name of Object.keys(PAYLOAD_CASES)) {
			const all = Object.values((recorded as Record<string, Record<string, Answer>>)[name] ?? {});
			expect(all.some((one) => one.ok)).toBe(true);
			expect(all.some((one) => !one.ok)).toBe(true);
		}
	});
});
