import { describe, expect, it } from "vitest";
import { passwordResetLink } from "./reset-link";

describe("passwordResetLink", () => {
	it("moves Better Auth's token from the path to the page's fragment", () => {
		expect(
			passwordResetLink(
				"https://mail.example.com/api/auth/reset-password/secret-token?callbackURL=%2Freset-password",
			),
		).toBe("https://mail.example.com/reset-password#secret-token");
	});

	it("ignores a relative callback, so no route can carry the token onward", () => {
		expect(
			passwordResetLink(
				"https://mail.example.com/api/auth/reset-password/secret-token?callbackURL=%2Freset-password%3Ffrom%3Demail",
			),
		).toBe("https://mail.example.com/reset-password#secret-token");
	});

	it("ignores external and empty callbacks", () => {
		for (const callback of ["https%3A%2F%2Felsewhere.example%2Freset-password", ""]) {
			expect(
				passwordResetLink(
					`https://mail.example.com/api/auth/reset-password/secret-token?callbackURL=${callback}`,
				),
			).toBe("https://mail.example.com/reset-password#secret-token");
		}
	});

	it.each([
		"https://mail.example.com/reset-password#secret-token",
		"https://mail.example.com/api/auth/reset-password/?callbackURL=%2Freset-password",
		"https://mail.example.com/api/auth/reset-password/extra/part?callbackURL=%2Freset-password",
	])("refuses a link it cannot make safe: %s", (url) => {
		expect(() => passwordResetLink(url)).toThrow();
	});
});
