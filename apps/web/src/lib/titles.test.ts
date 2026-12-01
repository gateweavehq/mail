import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A page's title belongs in its route's `head`, which the router applies on every navigation,
 * so a page without one falls back to the product's name instead of keeping the page before
 * it's. These are the pages that deliberately have none of their own: the untitled ones fall
 * back, the dynamic ones name themselves in the browser once they know what they show.
 */
const UNTITLED = new Set([
	"index.tsx",
	"login.tsx",
	"$workspace.tsx",
	// A layout whose leaves each name themselves, and a redirect that never renders.
	"$workspace/settings.tsx",
	"$workspace/settings.index.tsx",
]);

function* routeFiles(dir: string): Generator<string> {
	for (const entry of readdirSync(dir)) {
		if (entry === "api" || entry === "auth" || entry === "directory" || entry === "agents")
			continue;
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) yield* routeFiles(path);
		else if (entry.endsWith(".tsx")) yield path;
	}
}

function routeKey(dir: string, file: string): string {
	return relative(dir, file).split(sep).join("/");
}

describe("route titles", () => {
	it("every page route names itself in its head or is deliberately untitled", () => {
		const dir = join(__dirname, "../routes");
		const missing: string[] = [];
		for (const file of routeFiles(dir)) {
			const name = routeKey(dir, file);
			if (name === "__root.tsx") continue;
			const source = readFileSync(file, "utf8");
			if (!source.includes("createFileRoute") && !source.includes("createRootRoute")) continue;
			if (!/\bhead\s*:/.test(source) && !UNTITLED.has(name)) missing.push(name);
		}
		expect(missing).toEqual([]);
	});

	it("no route sets its title through the browser-only hook", () => {
		const dir = join(__dirname, "../routes");
		const offenders: string[] = [];
		for (const file of routeFiles(dir)) {
			const source = readFileSync(file, "utf8");
			if (/useDocumentTitle\(/.test(source)) offenders.push(routeKey(dir, file));
		}
		// settings.account names its post-action states, which no loader can know.
		expect(offenders).toEqual(["settings.account.tsx"]);
	});
});
