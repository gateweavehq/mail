import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AgentAddressPolicyInput } from "../lib/agent-address-policy-input";
import { AgentPolicyInput } from "../lib/agent-policy-input";
import { AGENT_AUTH_CASES } from "./agent-auth-parity.cases";
import recorded from "./agent-auth-parity.zod.json";
import {
	AddressPolicyGiven,
	AgentRenamed,
	AgentsAsked,
	NewAgent,
	NewKey,
	OneAgent,
	OneGrant,
	OneKey,
	PolicyGiven,
} from "./auth/agents";
import { pendingSetupSchema, SetupAsked, SetupChosen } from "./auth/mcp-agent-consent";
import { LogoutPosted, logoutClaims } from "./auth/oidc-sign-in";

// AGT-391: server/auth/agents.ts, mcp-agent-consent.ts, oidc-sign-in.ts and the two policy inputs
// in lib move from zod to Valibot. Each input of agent-auth-parity.cases.ts must get the answer zod
// 4.6.7 gave: the same yes or no, the same output, key for key and in the same order, and a refusal
// in the same words. better-call sends an endpoint's refusal back to the page as every issue,
// `[body.key] message`, joined with "; ", so the words of each issue and their order count.
// Each schema is asked through `~standard.validate`, as better-call asks it, so this test is the
// same before and after the move.
// Record again (only on purpose, from zod): RECORD_AGENT_AUTH_PARITY=1 bunx vitest run agent-auth-parity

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

/** Where better-call names a refused part; the schemas no endpoint reads are named "input". */
const SCHEMAS: Record<
	keyof typeof AGENT_AUTH_CASES,
	{ schema: Standard; part: "body" | "query" | "input" }
> = {
	agentsAsked: { schema: AgentsAsked, part: "query" },
	newAgent: { schema: NewAgent, part: "body" },
	agentRenamed: { schema: AgentRenamed, part: "body" },
	oneAgent: { schema: OneAgent, part: "body" },
	agentPolicy: { schema: PolicyGiven, part: "body" },
	agentAddressPolicy: { schema: AddressPolicyGiven, part: "body" },
	newKey: { schema: NewKey, part: "body" },
	oneKey: { schema: OneKey, part: "body" },
	oneGrant: { schema: OneGrant, part: "body" },
	setupAsked: { schema: SetupAsked, part: "body" },
	setupChosen: { schema: SetupChosen, part: "body" },
	pendingSetup: { schema: pendingSetupSchema, part: "input" },
	logoutPosted: { schema: LogoutPosted, part: "body" },
	logoutClaims: { schema: logoutClaims, part: "input" },
	agentPolicyInput: { schema: AgentPolicyInput, part: "input" },
	agentAddressPolicyInput: { schema: AgentAddressPolicyInput, part: "input" },
};

/** A value as JSON can hold it: undefined, a key present but undefined, -0, and odd objects named. */
function plain(value: unknown): unknown {
	if (value === undefined) return { $undefined: true };
	// JSON writes -0 as 0, and zod gave -0 back where it was given.
	if (Object.is(value, -0)) return { $negativeZero: true };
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

/** An output past 300 characters of JSON is kept as its length and hash, to keep the file small. */
function kept(output: unknown): unknown {
	const json = JSON.stringify(output);
	if (json.length <= 300) return output;
	return { $length: json.length, $sha256: createHash("sha256").update(json).digest("hex") };
}

/** better-call's message for a refused body or query (validator.mjs, fromError). */
function refusal(
	issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<unknown> }>,
	part: string,
) {
	return issues
		.map((issue) => {
			const path = (issue.path ?? []).map((step) =>
				typeof step === "object" && step !== null ? (step as { key: unknown }).key : step,
			);
			return `[${path.length ? `${part}.${path.join(".")}` : part}] ${issue.message}`;
		})
		.join("; ");
}

function answer(name: keyof typeof AGENT_AUTH_CASES, input: unknown): Answer {
	const { schema, part } = SCHEMAS[name];
	const result = schema["~standard"].validate(input);
	if (result instanceof Promise) throw new Error(`${name} answered asynchronously`);
	const done = result as Exclude<typeof result, Promise<unknown>>;
	if (!done.issues) return { ok: true, output: kept(plain(done.value)) };
	return { ok: false, message: refusal(done.issues, part) };
}

const answers = Object.fromEntries(
	Object.entries(AGENT_AUTH_CASES).map(([name, cases]) => [
		name,
		Object.fromEntries(
			cases.map(([label, input]) => [label, answer(name as keyof typeof AGENT_AUTH_CASES, input)]),
		),
	]),
);

const FILE = new URL("./agent-auth-parity.zod.json", import.meta.url);

describe("the agent and sign-in endpoints answer as zod 4.6.7 did", () => {
	if (process.env.RECORD_AGENT_AUTH_PARITY) {
		it("records zod's answers", () => {
			writeFileSync(FILE, `${JSON.stringify(answers, null, "\t")}\n`);
		});
		return;
	}

	for (const name of Object.keys(AGENT_AUTH_CASES)) {
		it(`gives zod's answer for every input of ${name}`, () => {
			const want = (recorded as Record<string, unknown>)[name];
			expect(answers[name]).toStrictEqual(want);
			// toStrictEqual ignores the order of keys; the text does not.
			expect(JSON.stringify(answers[name])).toBe(JSON.stringify(want));
		});
	}

	it("has one label per input, as recorded", () => {
		for (const [name, cases] of Object.entries(AGENT_AUTH_CASES)) {
			const labels = cases.map(([label]) => label);
			expect(new Set(labels).size, name).toBe(labels.length);
			expect(Object.keys((recorded as Record<string, object>)[name] ?? {}), name).toEqual(labels);
		}
	});

	it("takes some inputs and refuses others for every schema", () => {
		for (const name of Object.keys(AGENT_AUTH_CASES)) {
			const all = Object.values(answers[name] as Record<string, Answer>);
			expect(
				all.some((one) => one.ok),
				name,
			).toBe(true);
			expect(
				all.some((one) => !one.ok),
				name,
			).toBe(true);
		}
	});
});
