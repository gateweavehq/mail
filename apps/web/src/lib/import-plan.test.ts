import { describe, expect, it } from "vitest";
import { type PlanRow, planState, SKIP } from "./import-plan";

const fits = (target: string): PlanRow => ({
	target,
	projection: {
		ok: true,
		body: "{}",
		sha256: "a".repeat(64),
		bytes: 2,
		counts: { messages: 12, folders: 2, attachments: 1 },
	},
	live: null,
	replace: false,
});
const tooLarge: PlanRow = {
	target: "box-sales",
	projection: {
		ok: false,
		over: ["messages"],
		bytes: 9_000_000,
		counts: { messages: 812, folders: 4, attachments: 40 },
	},
	live: null,
	replace: false,
};

describe("the import plan", () => {
	it("lets the others in once an address that is too large is skipped", () => {
		const held = planState([fits("box-info"), tooLarge]);
		expect(held.canImport).toBe(false);
		expect(held.ready[1]?.words).toContain("500 messages");
		expect(held.ready[1]?.words).toContain("Don't import this address");

		const skipped = planState([fits("box-info"), { ...tooLarge, target: SKIP, projection: null }]);
		expect(skipped.canImport).toBe(true);
		expect(skipped.wanted).toBe(1);
	});

	it("has nothing to import when every address is skipped", () => {
		const skip = { ...tooLarge, target: SKIP, projection: null };
		expect(planState([skip, skip]).canImport).toBe(false);
	});
});
