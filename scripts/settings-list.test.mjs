// The three hand-kept setting lists must agree: the type declaration plus Wrangler's required
// secrets, the local example, and the self-hosting table. Managed deployment topology and
// test stand-in endpoints are the only exceptions, each with its reason here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const EXCEPTIONS = new Map([
	[
		"DURABLE_OBJECT_JURISDICTION",
		"deployment topology managed as a Wrangler var, not a self-hoster secret or local-dev setting",
	],
	["DNS_RESOLVER_URL", "test-only stand-in endpoint; deployments use the default resolver"],
	["RESEND_API_URL", "test-only stand-in endpoint; deployments use Resend's API"],
]);

function declaredNames() {
	const env = read("apps/web/src/server/env.d.ts");
	const names = new Set([...env.matchAll(/^\t\t([A-Z][A-Z0-9_]+)\?:/gm)].map((match) => match[1]));
	const wrangler = read("wrangler.jsonc");
	for (const block of wrangler.matchAll(/"required":\s*\[([\s\S]*?)\]/g)) {
		for (const name of block[1].matchAll(/"([A-Z][A-Z0-9_]+)"/g)) names.add(name[1]);
	}
	return names;
}

function exampleNames() {
	const example = read(".dev.vars.example");
	return new Set([...example.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]));
}

function documentedNames() {
	const docs = read("docs/self-hosting.md");
	const table = docs.slice(docs.indexOf("## Settings"), docs.indexOf("### Your own domain"));
	return new Set([...table.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map((match) => match[1]));
}

const difference = (left, right) => [...left].filter((name) => !right.has(name)).sort();
const withoutExceptions = (names) => new Set([...names].filter((name) => !EXCEPTIONS.has(name)));

test("env declarations, the local example and the self-hosting settings table agree", () => {
	for (const name of EXCEPTIONS.keys()) {
		assert.ok(
			declaredNames().has(name) || exampleNames().has(name) || documentedNames().has(name),
			`${name} is not an exception in use`,
		);
	}
	const sets = {
		"env.d.ts plus wrangler secrets.required": withoutExceptions(declaredNames()),
		".dev.vars.example": withoutExceptions(exampleNames()),
		"docs/self-hosting.md settings table": withoutExceptions(documentedNames()),
	};
	const problems = [];
	const entries = Object.entries(sets);
	for (const [leftName, left] of entries) {
		for (const [rightName, right] of entries) {
			for (const name of difference(left, right)) {
				problems.push(`${name} is in ${leftName} but not ${rightName}`);
			}
		}
	}
	assert.deepEqual(problems, []);
});

test("every exception is narrow and reasoned", () => {
	assert.deepEqual([...EXCEPTIONS.keys()].sort(), [
		"DNS_RESOLVER_URL",
		"DURABLE_OBJECT_JURISDICTION",
		"RESEND_API_URL",
	]);
	for (const [name, reason] of EXCEPTIONS) assert.ok(reason.length > 20, name);
});
