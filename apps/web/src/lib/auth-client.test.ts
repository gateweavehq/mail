import { afterEach, describe, expect, it, vi } from "vitest";
import { authClient, fetchOrAnswer, NOT_SENT } from "./auth-client";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("the auth client, when a request does not reach the server", () => {
	it("answers with an error a page shows, instead of throwing past it", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		// Before, this threw, and the page that waits for `error` stayed busy with nothing said.
		const result = await authClient.organization.delete({ organizationId: "w1" });
		expect(result.data).toBeNull();
		expect(result.error?.message).toBe(NOT_SENT);
	});

	it("still passes on what the server says", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(Response.json({ message: "No such workspace" }, { status: 404 })),
		);
		const result = await authClient.organization.delete({ organizationId: "w1" });
		expect(result.error?.message).toBe("No such workspace");
	});

	it("throws a request the page called off itself", async () => {
		const stop = new AbortController();
		stop.abort();
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")));
		await expect(fetchOrAnswer("http://localhost/x", { signal: stop.signal })).rejects.toThrow(
			"Aborted",
		);
	});
});
