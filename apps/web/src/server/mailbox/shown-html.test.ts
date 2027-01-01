import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, describe, expect, it } from "vitest";

// A message's page, cleaned by workerd's HTML parser with only the sanitizer modules loaded.
const source = (name: string) =>
	stripTypeScriptTypes(readFileSync(new URL(`./${name}.ts`, import.meta.url), "utf8"));
const worker = new Miniflare(
	convertV4MiniflareOptions({
		modules: [
			{
				type: "ESModule",
				path: "entry.js",
				contents: `
				import { cleanHtml } from "./html";
				export default {
					async fetch(request) {
						const size = Number(new URL(request.url).searchParams.get("size"));
						const photo = { contentId: "<photo@shop.example>", mimeType: "image/jpeg", disposition: "inline", content: new Uint8Array(size) };
						return new Response(await cleanHtml('<p>Photo:</p><img src="cid:photo@shop.example">', [photo], { images: false }));
					},
				};
			`,
			},
			{ type: "ESModule", path: "html", contents: source("html") },
			{ type: "ESModule", path: "agent-style", contents: source("agent-style") },
		],
	}),
);

afterAll(() => worker.dispose());

const page = async (size: number) =>
	(await worker.dispatchFetch(`https://mail.test/?size=${size}`)).text();

describe("a photo placed in a received message", () => {
	it("says when it is too large to show", async () => {
		const large = await page(4_000_000);
		expect(large).toContain("Some pictures are too large to show here");
		expect(large).not.toContain("data:image/jpeg");
	});

	it("is shown without a word when it fits", async () => {
		const small = await page(2_000);
		expect(small).toContain("data:image/jpeg");
		expect(small).not.toContain("too large");
	});
});
