import { describe, expect, it } from "vitest";
import { redirectHost } from "./oauth";

describe("redirectHost", () => {
	it("shows the host of a web redirect", () => {
		expect(redirectHost("https://app.example/callback?code=1")).toBe("app.example");
		expect(redirectHost("http://127.0.0.1:47199/callback")).toBe("127.0.0.1:47199");
	});

	it("shows a custom-scheme redirect that has no host rather than hiding it", () => {
		expect(redirectHost("com.example.app:/cb")).toBe("com.example.app:/cb");
		expect(redirectHost("com.example.app:cb")).toBe("com.example.app:cb");
	});

	it("shows malformed input rather than calling it the app", () => {
		expect(redirectHost("not a url")).toBe("not a url");
		expect(redirectHost(undefined)).toBe("the app");
	});
});
