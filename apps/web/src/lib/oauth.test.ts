import { describe, expect, it } from "vitest";
import { redirectHost } from "./oauth";

describe("redirectHost", () => {
	it("shows the host of a web redirect", () => {
		expect(redirectHost("https://app.example/callback?code=1")).toBe("app.example");
		expect(redirectHost("http://127.0.0.1:47199/callback")).toBe("127.0.0.1:47199");
	});

	it("shows the full URI of a custom-scheme redirect rather than hiding where it goes", () => {
		expect(redirectHost("com.example.app:/cb")).toBe("com.example.app:/cb");
		expect(redirectHost("com.example.app:cb")).toBe("com.example.app:cb");
		expect(redirectHost("com.evil.app://mail.gateweave.com/cb")).toBe(
			"com.evil.app://mail.gateweave.com/cb",
		);
	});

	it("shows malformed input rather than calling it the app", () => {
		expect(redirectHost("not a url")).toBe("not a url");
		expect(redirectHost(undefined)).toBe("the app");
	});
});
