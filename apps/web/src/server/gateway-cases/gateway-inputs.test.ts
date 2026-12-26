import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as v from "valibot";
import { expect, describe as group, it, vi } from "vitest";
import { templateInput, templateName } from "../../lib/template-input";
import { webhookInput, webhookParts, webhookPatch } from "../../lib/webhook-input";
import { webhookEventsInput, webhookUrlInput } from "../agent-api/operations";
import { Action as audienceAction } from "../audience/gateway";
import { Action as directoryAction } from "../directory/gateway";
import { Action as suppressionAction } from "../suppressions/gateway";
import { Action as webhookAction } from "../webhooks/gateway";
import { CASE_SETS, CASES, type CaseSet, describe } from "./inputs";

vi.mock("cloudflare:workers", () => ({
	env: {},
	DurableObject: class {},
	WorkerEntrypoint: class {},
}));

interface Answer {
	ok: boolean;
	/** The output, as `describe` writes it. */
	out?: string;
	/** The first refusal's text: the one a person or an agent is shown. */
	message?: string;
}

type Read = (
	input: unknown,
) => { success: true; output: unknown } | { success: false; message: string };

/** Reads with a Valibot schema. */
const valibot =
	(schema: v.GenericSchema): Read =>
	(input) => {
		const parsed = v.safeParse(schema, input);
		return parsed.success
			? { success: true, output: parsed.output }
			: { success: false, message: parsed.issues[0].message };
	};

/** Reads with a zod schema: the agent API's own inputs, which stay on zod. */
const zod =
	(schema: {
		safeParse(input: unknown): {
			success: boolean;
			data?: unknown;
			error?: { issues: { message: string }[] };
		};
	}): Read =>
	(input) => {
		const parsed = schema.safeParse(input);
		return parsed.success
			? { success: true, output: parsed.data }
			: { success: false, message: parsed.error?.issues[0]?.message ?? "" };
	};

/** Each set's readers; all of a set's readers must give the recorded answers. */
const READERS: Record<CaseSet, Read[]> = {
	webhookInput: [valibot(webhookInput)],
	webhookPatch: [valibot(webhookPatch)],
	webhookUrl: [valibot(webhookParts.url), zod(webhookUrlInput)],
	webhookEvents: [valibot(webhookParts.events), zod(webhookEventsInput)],
	webhookActions: [valibot(webhookAction)],
	templateName: [valibot(templateName)],
	templateInput: [valibot(templateInput)],
	audienceActions: [valibot(audienceAction)],
	suppressionActions: [valibot(suppressionAction)],
	directoryActions: [valibot(directoryAction)],
};

/** These gateways answer any refusal with one text of their own, so only yes or no counts. */
const OWN_TEXT = new Set<CaseSet>(["audienceActions", "suppressionActions", "directoryActions"]);

function answer(read: Read, input: unknown): Answer {
	const parsed = read(input);
	if (!parsed.success) return { ok: false, message: parsed.message };
	const out = describe(parsed.output);
	// A long one, such as a 100,000-character body, is kept as its length and hash.
	return {
		ok: true,
		out:
			out.length <= 300
				? out
				: `${out.length} sha256:${createHash("sha256").update(out).digest("hex")}`,
	};
}

const FILE = new URL("./answers.json", import.meta.url);

// Recorded with zod 4.6.7 before the move (see the commit that added this file); never rewritten.
// The long lists at the end of five sets were added later (MAIL-98), recorded from the same zod
// schemas, which first gave every answer already here.
const recorded = JSON.parse(readFileSync(FILE, "utf8")) as Record<CaseSet, Answer[]>;

for (const set of CASE_SETS) {
	group(set, () => {
		it("has an answer for every input", () =>
			expect(recorded[set]).toHaveLength(CASES[set].length));
		READERS[set].forEach((read, reader) => {
			it(`answers every input as zod 4.6.7 did (reader ${reader + 1})`, () => {
				const wrong = CASES[set].flatMap((input, index) => {
					const want = { ...recorded[set][index] };
					const got = answer(read, input);
					if (OWN_TEXT.has(set)) {
						delete want.message;
						delete got.message;
					}
					return JSON.stringify(got) === JSON.stringify(want)
						? []
						: [{ index, input: describe(input)?.slice(0, 200), want, got }];
				});
				expect(wrong).toEqual([]);
			});
		});
	});
}
