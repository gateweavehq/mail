import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMail } from "./mail-worker";

// What search engines and shared links get. A posted reset or invitation address must not be
// listed; the pages anybody may open stay findable.

const origin = "https://mail.test";

describe("a deployment for the public", () => {
	let mail: Awaited<ReturnType<typeof startMail>>;
	beforeAll(async () => {
		mail = await startMail(origin);
	});
	afterAll(async () => {
		await mail?.dispose();
	});

	it("keeps the pages anybody may open findable", async () => {
		for (const path of ["/login", "/forgot-password"]) {
			const response = await mail.fetch(`${origin}${path}`);
			expect(response.headers.get("x-robots-tag"), path).toBeNull();
		}
	});

	it("says noindex on pages with a token in their address and on signed-in pages", async () => {
		for (const path of [
			"/reset-password?token=abc",
			"/verify-email?token=abc",
			"/invite/some-id",
			"/some-workspace",
			"/settings/account",
		]) {
			const response = await mail.fetch(`${origin}${path}`, { redirect: "manual" });
			expect(response.headers.get("x-robots-tag"), path).toBe("noindex");
		}
	});

	it("answers robots.txt and sitemap.xml itself, instead of sending them to sign in", async () => {
		const robots = await mail.fetch(`${origin}/robots.txt`, { redirect: "manual" });
		expect(robots.status).toBe(200);
		const text = await robots.text();
		expect(text).toContain("User-agent: *");
		expect(text).not.toContain("Disallow");
		const sitemap = await mail.fetch(`${origin}/sitemap.xml`, { redirect: "manual" });
		expect(sitemap.status).toBe(404);
	});

	it("gives a shared link words, and the sign-in page its own title", async () => {
		const html = await (await mail.fetch(`${origin}/login`)).text();
		expect(html).toContain('property="og:title" content="Gateweave Mail"');
		expect(html).toContain('property="og:description"');
		expect(html).toContain("<title>Sign in · Gateweave Mail</title>");
	});
});

describe("a deployment searchers should not find (staging)", () => {
	let mail: Awaited<ReturnType<typeof startMail>>;
	beforeAll(async () => {
		mail = await startMail(origin, { settings: { SEARCH_NOINDEX: "1" } });
	});
	afterAll(async () => {
		await mail?.dispose();
	});

	it("says noindex on every page, the sign-in page too", async () => {
		const response = await mail.fetch(`${origin}/login`);
		expect(response.headers.get("x-robots-tag")).toBe("noindex");
	});
});
