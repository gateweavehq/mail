import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare, type V4ModuleDefinition } from "miniflare";
import { expect, it } from "vitest";

const serverDir = resolve(import.meta.dirname, "../dist/server");

/** Cancels its request to the Worker while that still loads, as the edge does when a visitor leaves. */
const VISITOR = `export default {
	async fetch(request, env) {
		const visitor = new AbortController();
		const answer = env.APP.fetch(request, { signal: visitor.signal }).then(() => "answered", () => "left");
		await scheduler.wait(400);
		visitor.abort();
		return new Response(await answer);
	}
}`;

/** `source` with one change, which has to find its place in the build. */
function changed(source: string, place: RegExp, to: string): string {
	const result = source.replace(place, to);
	if (result === source) throw new Error(`The build has nothing like ${place}`);
	return result;
}

/**
 * The statuses of a page after the isolate's first request was cancelled. workerd loads local modules
 * at once, so the imports TanStack Start keeps are made to take a while: its entries or its manifest.
 *
 * It runs with the build's own compatibility date. From 2026-11-17 on a cancelled request also aborts
 * `request.signal`, so Start answers before it has loaded and this fails: Start then needs a request
 * with a signal of its own.
 */
async function afterCancelledRequest(slow: "router" | "_tanstack-start-manifest", repaired = true) {
	const config = JSON.parse(readFileSync(join(serverDir, "wrangler.json"), "utf8"));
	const modules: V4ModuleDefinition[] = [];
	for (const file of readdirSync(serverDir, { recursive: true, encoding: "utf8" })) {
		const path = join(serverDir, file);
		if (file.endsWith(".sql")) modules.push({ type: "Text", path });
		if (!file.endsWith(".js")) continue;
		let contents = readFileSync(path, "utf8");
		if (file === "index.js") {
			const load = new RegExp(`import\\("\\./assets/${slow}[^"]*"\\)`);
			contents = changed(contents, load, "scheduler.wait(1200).then(() => $&)");
			if (!repaired) contents = changed(contents, /waitUntil\(finished\.then\([^)]*\)\)/, "0");
		}
		modules.push({ type: "ESModule", path, contents });
	}
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			// The failures are expected, so they stay out of the output.
			handleStructuredLogs: () => {},
			workers: [
				{
					name: "visitor",
					modules: true,
					script: VISITOR,
					compatibilityDate: config.compatibility_date,
					serviceBindings: { APP: "app" },
				},
				{
					name: "app",
					routes: ["app.test/*"],
					modules,
					modulesRoot: serverDir,
					compatibilityDate: config.compatibility_date,
					compatibilityFlags: config.compatibility_flags,
					bindings: {
						BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
						BETTER_AUTH_URL: "https://app.test",
					},
					d1Databases: { DB: "app" },
				},
			],
		}),
	);
	const page = { headers: { accept: "text/html" } };
	try {
		const first = await mf.dispatchFetch("https://visitor.test/no-such-page", page);
		expect(await first.text()).toBe("left");
		await new Promise((done) => setTimeout(done, 1200));
		const statuses: number[] = [];
		for (let i = 0; i < 2; i++) {
			const response = await mf.dispatchFetch("https://app.test/no-such-page", page);
			await response.arrayBuffer();
			statuses.push(response.status);
		}
		return statuses;
	} finally {
		await mf.dispose();
	}
}

it.each(["router", "_tanstack-start-manifest"] as const)(
	"answers later requests when the first was cancelled while %s loaded",
	async (slow) => {
		expect(await afterCancelledRequest(slow)).toEqual([200, 200]);
		// Without the repair the same isolate fails for everyone.
		expect(await afterCancelledRequest(slow, false)).toEqual([500, 500]);
	},
);
