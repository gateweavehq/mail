import { describe, expect, it } from "vitest";
import { confirmationLink } from "./confirm-address";

const sent = (query: string) => `https://mail.example.com/api/auth/verify-email?${query}`;

describe("confirmationLink", () => {
	it("moves Better Auth's token to the fragment of our page", () => {
		expect(confirmationLink(sent("token=a.signed-token&callbackURL=%2F"))).toBe(
			"https://mail.example.com/verify-email#a.signed-token",
		);
	});

	it("keeps where to go next, such as an invitation", () => {
		expect(confirmationLink(sent("token=a.b.c&callbackURL=%2Finvite%3Fflow%3Dxyz"))).toBe(
			"https://mail.example.com/verify-email?callbackURL=%2Finvite%3Fflow%3Dxyz#a.b.c",
		);
	});

	it.each(["https://elsewhere.example/", "//elsewhere.example", "/\\elsewhere.example", ""])(
		"drops a way back that is not a path of ours: %s",
		(callback) => {
			expect(
				confirmationLink(sent(`token=a.b.c&callbackURL=${encodeURIComponent(callback)}`)),
			).toBe("https://mail.example.com/verify-email#a.b.c");
		},
	);

	it.each([
		"https://mail.example.com/verify-email#a.b.c",
		"https://mail.example.com/api/auth/verify-email?callbackURL=%2F",
		"https://mail.example.com/api/auth/other?token=a.b.c",
	])("refuses a link it cannot make safe: %s", (url) => {
		expect(() => confirmationLink(url)).toThrow();
	});
});
