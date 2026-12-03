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

function declaredNames(env, wrangler) {
	const names = new Set([...env.matchAll(/^\t\t([A-Z][A-Z0-9_]+)\??:/gm)].map((match) => match[1]));
	for (const block of wrangler.matchAll(/"secrets"\s*:\s*\{\s*"required"\s*:\s*\[([\s\S]*?)\]/g)) {
		for (const name of block[1].matchAll(/"([A-Z][A-Z0-9_]+)"/g)) names.add(name[1]);
	}
	return names;
}

function exampleNames(example) {
	return new Set([...example.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]));
}

function documentedNames(docs) {
	const lines = docs.split("\n");
	const section = lines.indexOf("## Settings");
	assert.notEqual(section, -1, "the Settings section is missing");
	const start = lines.findIndex((line, at) => at > section && line.startsWith("| Name"));
	assert.notEqual(start, -1, "the Settings table is missing");
	const rows = [];
	for (let at = start; at < lines.length && lines[at].startsWith("|"); at++) rows.push(lines[at]);
	return new Set(
		rows.flatMap((line) => {
			const match = /^\| `([A-Z][A-Z0-9_]+)`/.exec(line);
			return match ? [match[1]] : [];
		}),
	);
}

const difference = (left, right) => [...left].filter((name) => !right.has(name)).sort();
const withoutExceptions = (names) => new Set([...names].filter((name) => !EXCEPTIONS.has(name)));

test("env declarations, the local example and the self-hosting settings table agree", () => {
	const env = read("apps/web/src/server/env.d.ts");
	const wrangler = read("wrangler.jsonc");
	const example = read(".dev.vars.example");
	const docs = read("docs/self-hosting.md");
	const declared = declaredNames(env, wrangler);
	const local = exampleNames(example);
	const documented = documentedNames(docs);
	for (const name of EXCEPTIONS.keys()) {
		assert.ok(
			declared.has(name) || local.has(name) || documented.has(name),
			`${name} is not an exception in use`,
		);
	}
	const sets = {
		"env.d.ts plus wrangler secrets.required": withoutExceptions(declared),
		".dev.vars.example": withoutExceptions(local),
		"docs/self-hosting.md settings table": withoutExceptions(documented),
	};
	const problems = [];
	for (const [leftName, left] of Object.entries(sets)) {
		for (const [rightName, right] of Object.entries(sets)) {
			for (const name of difference(left, right)) {
				problems.push(`${name} is in ${leftName} but not ${rightName}`);
			}
		}
	}
	assert.deepEqual(problems, []);
});

test("parsing includes required type properties and only the contiguous Settings table", () => {
	const declared = declaredNames(
		"\t\tREQUIRED_LATER: string;\n\t\tOPTIONAL_LATER?: string;",
		'"required": ["IGNORED_OUTSIDE_SECRETS"], "secrets": { "required": ["REQUIRED_SECRET"] }',
	);
	assert.deepEqual([...declared].sort(), ["OPTIONAL_LATER", "REQUIRED_LATER", "REQUIRED_SECRET"]);
	const documented = documentedNames(
		[
			"## Settings",
			"",
			"| Name | What it does |",
			"| --- | --- |",
			"| `IN_TABLE` | documented |",
			"",
			"| `AFTER_TABLE` | prose, not the table |",
		].join("\n"),
	);
	assert.deepEqual([...documented], ["IN_TABLE"]);
});

test("every exception is narrow and reasoned", () => {
	assert.deepEqual([...EXCEPTIONS.keys()].sort(), [
		"DNS_RESOLVER_URL",
		"DURABLE_OBJECT_JURISDICTION",
		"RESEND_API_URL",
	]);
	for (const [name, reason] of EXCEPTIONS) assert.ok(reason.length > 20, name);
});
