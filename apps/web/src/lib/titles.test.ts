import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A page's title belongs in its route's `head`, which the router applies on every navigation,
 * so a page without one falls back to the product's name instead of keeping the page before
 * it's. These are the pages that deliberately rely on the root title.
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

	it("only routes with document titles determined in the browser use the title hook", () => {
		const dir = join(__dirname, "../routes");
		const offenders: string[] = [];
		for (const file of routeFiles(dir)) {
			const source = readFileSync(file, "utf8");
			if (/useDocumentTitle\(/.test(source)) offenders.push(routeKey(dir, file));
		}
		// Fragment invitations and account post-action states are only available in the browser.
		expect(offenders).toEqual(["invite.index.tsx", "settings.account.tsx"]);
	});
});
