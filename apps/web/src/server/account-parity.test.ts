import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCOUNT_CASES } from "./account-parity.cases";
import recorded from "./account-parity.zod.json";
import { tellOfChangedPassword, validName, validRename } from "./auth/account-changes";
import { deleteAccountBody } from "./auth/delete-account";
import { cursorAfter, readForBackup } from "./backup-read";
import type { Email } from "./email/mailer";
import { parseSender } from "./email/mailer";

// AGT-391: the account and backup checks move from zod to Valibot. Each input of
// account-parity.cases.ts must get the answer zod 4.6.7 gave: the same yes or no, the same output
// key for key, and the same words where a refusal is shown to someone (the body error of
// `/delete-account` as better-call writes it, and what a backup is told).
// Record again (only on purpose, from zod): RECORD_ACCOUNT_PARITY=1 bunx vitest run account-parity

type Answer = { ok: boolean; output?: unknown; message?: string };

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

function attempt(run: () => unknown): Answer {
	try {
		return { ok: true, output: plain(run()) };
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) };
	}
}

/** What better-call's runValidation answers for a body (better-call 1.4.6, validator.mjs). */
async function bodyAnswer(input: unknown): Promise<Answer> {
	const result = await deleteAccountBody["~standard"].validate(input);
	if (!result.issues) return { ok: true, output: plain(result.value) };
	const message = result.issues
		.map((issue) => {
			const path = issue.path?.length
				? `body.${issue.path.map((part) => (typeof part === "object" ? part.key : part)).join(".")}`
				: "body";
			return `[${path}] ${issue.message}`;
		})
		.join("; ");
	return { ok: false, message };
}

/** A storage that runs nothing: each statement's rows are just its text, then it rolls back. */
const storage = {
	transactionSync(run: () => void) {
		run();
	},
	sql: { exec: (sql: string) => ({ toArray: () => [{ sql: sql.length }] }) },
} as unknown as DurableObjectStorage;

async function changedAnswer(input: unknown): Promise<Answer> {
	const sent: Email[] = [];
	await tellOfChangedPassword(input, { send: async (email) => void sent.push(email) });
	return { ok: sent.length > 0, output: sent.map(({ to }) => to) };
}

const ANSWER: Record<keyof typeof ACCOUNT_CASES, (input: never) => Answer | Promise<Answer>> = {
	name: (input) => attempt(() => validName(input)),
	rename: (input) => attempt(() => validRename(input)),
	passwordChanged: changedAnswer,
	sender: (input: string) => {
		const sender = parseSender(input);
		return { ok: sender !== undefined, output: plain(sender) };
	},
	deleteAccountBody: bodyAnswer,
	backupCursor: (input) => attempt(() => cursorAfter(input)),
	backupStatements: (input) => attempt(() => readForBackup(storage, input).length),
};

async function answersOf() {
	const all: Record<string, Record<string, Answer>> = {};
	for (const [name, cases] of Object.entries(ACCOUNT_CASES)) {
		const answer = ANSWER[name as keyof typeof ACCOUNT_CASES];
		all[name] = {};
		for (const [label, input] of cases) all[name][label] = await answer(input as never);
	}
	return all;
}

describe("account and backup checks give zod's answers", async () => {
	const answers = await answersOf();
	if (process.env.RECORD_ACCOUNT_PARITY === "1") {
		writeFileSync(
			new URL("./account-parity.zod.json", import.meta.url),
			`${JSON.stringify(answers, null, "\t")}\n`,
		);
	}

	for (const [name, cases] of Object.entries(ACCOUNT_CASES)) {
		it(`${name}: ${cases.length} inputs`, () => {
			const want = (recorded as Record<string, unknown>)[name];
			expect(answers[name]).toStrictEqual(want);
			// toStrictEqual ignores the order of keys; the text does not.
			expect(JSON.stringify(answers[name])).toBe(JSON.stringify(want));
		});
	}

	it("has a recorded answer for every input, and no more", () => {
		for (const [name, cases] of Object.entries(ACCOUNT_CASES)) {
			const labels = cases.map(([label]) => label);
			expect(new Set(labels).size).toBe(labels.length);
			expect(Object.keys((recorded as Record<string, object>)[name] ?? {})).toEqual(labels);
		}
	});

	it("records both answers: some inputs pass and some are refused", () => {
		for (const name of Object.keys(ACCOUNT_CASES)) {
			const all = Object.values((recorded as Record<string, Record<string, Answer>>)[name] ?? {});
			expect(all.some((one) => one.ok)).toBe(true);
			expect(all.some((one) => !one.ok)).toBe(true);
		}
	});
});
