import { describe, expect, it } from "vitest";
import { receivingTrouble, resendMaybeWent, resendReason } from "./providers";

describe("resendMaybeWent", () => {
	it.each([
		"resend:unreachable",
		"resend:application_error",
		"resend:internal_server_error",
		"resend:service_unavailable",
		"resend:concurrent_idempotent_requests",
		"resend:500",
		"resend:503",
		"resend:599",
	])("leaves it open whether a message went after %s", (code) => {
		expect(resendMaybeWent(code)).toBe(true);
	});

	it.each(["resend:429", "resend:validation_error", "resend:600", "resend:5000"])(
		"rules out a send after %s",
		(code) => {
			expect(resendMaybeWent(code)).toBe(false);
		},
	);
});

describe("resendReason", () => {
	it("adds Resend's own words to a refusal only when given", () => {
		const reason = resendReason("resend:validation_error", null);
		expect(reason).toBe(resendReason("resend:restricted_api_key", null));
		expect(reason).not.toContain("Resend said:");
		expect(resendReason("resend:validation_error", "Missing subject")).toBe(
			`${reason} Resend said: “Missing subject”`,
		);
	});

	it("names an unfamiliar code without Mail's prefix", () => {
		expect(resendReason("resend:something_new", null)).toBe("Resend refused it (something_new).");
	});
});

describe("receivingTrouble", () => {
	it("explains a rejected key the same way with or without the prefix", () => {
		expect(receivingTrouble("401")).toBe(receivingTrouble("resend:401"));
		expect(receivingTrouble("401")).toBe(receivingTrouble("invalid_api_key"));
	});

	it("names an unfamiliar code when mail could not be fetched", () => {
		expect(receivingTrouble("resend:something_new")).toBe(
			"Resend didn't give Mail a message it received (something_new).",
		);
	});
});
