import { describe, expect, it } from "vitest";
import { COPY_UNREAD_CODE, HELD_LEFT_CODE, HELD_PAUSED_CODE, type SendStatus } from "#/lib/outbox";
import { said } from "./sent-status";

const told = (state: SendStatus["state"], code: string | null) =>
	said({ state, code, nextAt: null, detail: null }, () => "noon");

describe("what a message that didn't go says", () => {
	it("says why it was put in a person's hands", () => {
		expect(told("held", HELD_LEFT_CODE)).toContain("no longer a member");
		expect(told("held", HELD_LEFT_CODE)).not.toContain("agent");
		expect(told("held", HELD_PAUSED_CODE)).toContain("was paused");
		expect(told("held", null)).toContain("its settings");
	});

	it.each(["waiting", "uncertain"] as const)(
		"does not blame Email Service for a copy that can't be read, while %s",
		(state) => {
			const words = told(state, COPY_UNREAD_CODE);
			expect(words).toContain("couldn't read its files");
			expect(words).not.toContain("Email Service");
		},
	);
});
