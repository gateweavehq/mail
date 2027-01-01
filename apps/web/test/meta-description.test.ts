import { afterAll, beforeAll, expect, it } from "vitest";
import { startMail } from "./mail-worker";

// Search results and link previews show this sentence, so it says what Mail does today.

const origin = "https://mail.test";

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	mail = await startMail(origin);
});

afterAll(async () => {
	await mail?.dispose();
});

it("describes what Mail does today, on every page", async () => {
	for (const path of ["/login", "/forgot-password", "/reset-password", "/verify-email"]) {
		const response = await mail.fetch(`${origin}${path}`);
		expect(response.status).toBe(200);
		const html = await response.text();
		const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "";
		expect(description, path).toContain("Receive, read and send mail");
		expect(description, path).toContain("MCP");
		expect(description, path).toContain("webhooks");
		expect(description, path).not.toContain("so far");
		// Search engines show about this much.
		expect(description.length, path).toBeLessThanOrEqual(160);
	}
});
