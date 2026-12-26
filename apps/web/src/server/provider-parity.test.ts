import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { KeyGiven, ProviderAsked } from "./auth/provider-keys";
import { EmailSendingEvent } from "./delivery-events";
import { PROVIDER_CASES } from "./provider-parity.cases";
import recorded from "./provider-parity.zod.json";
import { MadeWebhook, ReceivedEmail, SentEmail, WebhookState } from "./providers/resend";
import { Event, Received, SuppressionRemoved } from "./resend-inbound";

// resend-inbound.ts reads the Worker's env; nothing here uses it.
vi.mock("cloudflare:workers", () => ({
	env: {},
	DurableObject: class {},
	WorkerEntrypoint: class {},
	waitUntil: () => {},
}));

// AGT-391: providers/resend.ts, delivery-events.ts, resend-inbound.ts and auth/provider-keys.ts move
// from zod to Valibot. Each input of provider-parity.cases.ts must get the answer zod 4.6.7 gave:
// the same yes or no and the same output, key for key and in the same order. For the provider key
// endpoints the refusal must also read the same, as better-call sends it back to the page.
// Each schema is asked through `~standard.validate`, as better-call asks it, so this test is the
// same before and after the move.
// Record again (only on purpose, from zod): RECORD_PROVIDER_PARITY=1 bunx vitest run provider-parity

type Answer = { ok: boolean; output?: unknown; message?: string };
type Standard = {
	"~standard": {
		validate: (
			value: unknown,
		) =>
			| { value: unknown; issues?: undefined }
			| { issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<unknown> }> }
			| Promise<unknown>;
	};
};

const SCHEMAS: Record<
	keyof typeof PROVIDER_CASES,
	{ schema: Standard; endpoint?: "body" | "query" }
> = {
	madeWebhook: { schema: MadeWebhook },
	webhookState: { schema: WebhookState },
	receivedEmail: { schema: ReceivedEmail },
	sentEmail: { schema: SentEmail },
	emailSendingEvent: { schema: EmailSendingEvent },
	inboundEvent: { schema: Event },
	inboundReceived: { schema: Received },
	suppressionRemoved: { schema: SuppressionRemoved },
	providerAsked: { schema: ProviderAsked, endpoint: "query" },
	keyGiven: { schema: KeyGiven, endpoint: "body" },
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

/** better-call's message for a refused body or query (validator.mjs, fromError). */
function refusal(
	issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<unknown> }>,
	validating: string,
) {
	return issues
		.map((issue) => {
			const path = (issue.path ?? []).map((part) =>
				typeof part === "object" && part !== null ? (part as { key: unknown }).key : part,
			);
			return `[${path.length ? `${validating}.${path.join(".")}` : validating}] ${issue.message}`;
		})
		.join("; ");
}

function answer(name: keyof typeof PROVIDER_CASES, input: unknown): Answer {
	const { schema, endpoint } = SCHEMAS[name];
	const result = schema["~standard"].validate(input);
	if (result instanceof Promise) throw new Error(`${name} answered asynchronously`);
	const done = result as Exclude<typeof result, Promise<unknown>>;
	if (!done.issues) return { ok: true, output: plain(done.value) };
	return endpoint ? { ok: false, message: refusal(done.issues, endpoint) } : { ok: false };
}

const answers = Object.fromEntries(
	Object.entries(PROVIDER_CASES).map(([name, cases]) => [
		name,
		Object.fromEntries(
			cases.map(([label, input]) => [label, answer(name as keyof typeof PROVIDER_CASES, input)]),
		),
	]),
);

if (process.env.RECORD_PROVIDER_PARITY === "1") {
	writeFileSync(
		new URL("./provider-parity.zod.json", import.meta.url),
		`${JSON.stringify(answers, null, "\t")}\n`,
	);
}

describe("provider schemas give zod's answers", () => {
	for (const [name, cases] of Object.entries(PROVIDER_CASES)) {
		it(`${name}: ${cases.length} inputs`, () => {
			const want = (recorded as Record<string, unknown>)[name];
			expect(answers[name]).toStrictEqual(want);
			// toStrictEqual ignores the order of keys; the text does not.
			expect(JSON.stringify(answers[name])).toBe(JSON.stringify(want));
		});
	}

	it("has a recorded answer for every input, and no more", () => {
		for (const [name, cases] of Object.entries(PROVIDER_CASES)) {
			const labels = cases.map(([label]) => label);
			expect(new Set(labels).size).toBe(labels.length);
			expect(Object.keys((recorded as Record<string, object>)[name] ?? {})).toEqual(labels);
		}
	});

	it("records both answers: some inputs pass and some are refused", () => {
		for (const name of Object.keys(PROVIDER_CASES)) {
			const all = Object.values((recorded as Record<string, Record<string, Answer>>)[name] ?? {});
			expect(all.some((one) => one.ok)).toBe(true);
			expect(all.some((one) => !one.ok)).toBe(true);
		}
	});
});
