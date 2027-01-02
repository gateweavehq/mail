import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// A test file renamed out of its runner's pattern stops running without a word. These tests find
// such a file by what it calls, not by its name.
const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const files = execFileSync(
	"git",
	["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
	{
		cwd: fileURLToPath(root),
		encoding: "utf8",
	},
)
	.split("\0")
	.filter((path) => /\.[cm]?[jt]sx?$/.test(path));

/** Whether a source imports a test function of `module`, in any of its imports, and declares a test. */
function declaresTest(source, module) {
	const imports = source.matchAll(new RegExp(`^import ([^;]+?) from "${module}";`, "gm"));
	// Helpers use expect or vi without declaring a test; those are not runner files. A default
	// import is the test function itself, as node:test is usually imported.
	const brings = [...imports].some(
		([, imported]) =>
			!imported.trimStart().startsWith("{") ||
			imported
				.replace(/^[^{]*\{([^}]*)\}.*/, "$1")
				.split(",")
				.map((part) => part.trim().split(/\s+as\s+/)[0])
				.some((name) => ["describe", "it", "test"].includes(name)),
	);
	return brings && /^\s*(?:test|it|describe)(?:\.\w+)*\(/m.test(source);
}

/** The files that import `module` and declare a test with it. */
const testsOf = (module) => files.filter((path) => declaresTest(read(path), module));

const VITEST_FILES =
	/^(?:apps\/web\/src\/.*\.test\.tsx?|(?:apps\/web\/(?:scripts|test|smoke)|packages\/mail)\/.*\.test\.ts|apps\/web\/smoke\/checks\.ts)$/;

const RUNNERS = [
	// The patterns of apps/web's two Vitest configs (smoke/ has its own), and Vitest's default in
	// packages/mail. smoke/checks.ts holds the checks that two test files share.
	["Vitest", "vitest", VITEST_FILES],
	[
		"Playwright",
		String.raw`(?:@playwright/test|\./fixtures(?:\.ts)?)`,
		/^apps\/web\/e2e\/.*\.spec\.ts$/,
	],
];

/**
 * The registration files of a sharded test kit. The checks are textual because these files only
 * call the kit; no test declaration in them lets testsOf above notice a renamed file.
 */
export function shardProblems(paths, read, runnerFinds) {
	const registrations = paths.flatMap((path) => {
		const source = read(path);
		const match =
			/import\s*\{\s*(register\w+Tests)\s*\}\s*from\s*["']\.\/([a-z0-9-]+)-kit(?:\.ts)?["'];?\s*\1\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*;/.exec(
				source,
			);
		if (!match) return [];
		return [{ path, kit: match[2], shard: Number(match[3]), count: Number(match[4]) }];
	});
	const problems = [];
	for (const registration of registrations) {
		if (!runnerFinds.test(registration.path))
			problems.push(`${registration.path} registers a shard where the runner does not find it`);
	}
	const shardedKits = new Set(
		paths.flatMap((path) => {
			const kit = /^apps\/web\/test\/([a-z0-9-]+)-kit\.ts$/.exec(path)?.[1];
			if (
				kit &&
				/export\s+function\s+register\w+Tests\(\s*shard\s*:\s*number\s*,\s*count\s*:\s*number\s*\)/.test(
					read(path),
				)
			)
				return [kit];
			return [];
		}),
	);
	const kits = Map.groupBy(registrations, ({ kit }) => kit);
	for (const kit of shardedKits) {
		if (!kits.has(kit)) problems.push(`${kit} has no shard registrations`);
	}
	for (const [kit, entries] of kits) {
		const counts = [...new Set(entries.map(({ count }) => count))].sort((a, b) => a - b);
		if (counts.length !== 1) {
			problems.push(`${kit} registers inconsistent shard counts ${counts.join(", ")}`);
			continue;
		}
		const count = counts[0];
		const byShard = Map.groupBy(entries, ({ shard }) => shard);
		for (const [shard, copies] of byShard) {
			if (copies.length > 1)
				problems.push(`${kit} shard ${shard} of ${count} is registered more than once`);
		}
		for (let shard = 0; shard < count; shard++) {
			if (!byShard.has(shard))
				problems.push(`${kit} shard ${shard} of ${count} has no registration`);
		}
	}
	return problems.sort();
}

for (const [name, module, pattern] of RUNNERS) {
	test(`${name} finds every file that declares its tests`, () => {
		const found = testsOf(module);
		assert.ok(found.length > 0, `no file declares a ${name} test`);
		assert.deepEqual(
			found.filter((path) => !pattern.test(path)),
			[],
		);
	});
}

test("a test is found in any of a file's imports, and a helper is not one", () => {
	const declares = 'it("works", () => {});';
	const split = 'import { expect } from "vitest";\nimport { it } from "vitest";';
	assert.equal(declaresTest(`${split}\n${declares}`, "vitest"), true);
	assert.equal(declaresTest(`import { expect, vi } from "vitest";\n${declares}`, "vitest"), false);
	assert.equal(declaresTest(split, "vitest"), false);
	assert.equal(
		declaresTest(`import test from "node:test";\ntest("x", () => {});`, "node:test"),
		true,
	);
});

test("the root test script names every node:test file", () => {
	const { scripts } = JSON.parse(read("package.json"));
	const named = scripts.test.split(" ").filter((word) => word.startsWith("scripts/"));
	assert.deepEqual(named.sort(), testsOf("node:test").sort());
});

test("every sharded kit registers every shard in a file Vitest finds", () => {
	assert.deepEqual(shardProblems(files, read, VITEST_FILES), []);
});

test("a shard registration outside the runner's files is found", () => {
	const entry = (shard) =>
		`import { registerMailboxTests } from "./mailbox-kit";\nregisterMailboxTests(${shard}, 3);`;
	const sources = {
		"apps/web/test/mailbox-0.ts": entry(0),
		"apps/web/test/mailbox-1.test.ts": entry(1),
		"apps/web/test/mailbox-2.test.ts": entry(2),
	};
	assert.deepEqual(
		shardProblems(Object.keys(sources), (path) => sources[path], VITEST_FILES),
		["apps/web/test/mailbox-0.ts registers a shard where the runner does not find it"],
	);
});

test("a missing shard registration is found", () => {
	const entry = (shard) =>
		`import { registerMailboxTests } from "./mailbox-kit";\nregisterMailboxTests(${shard}, 3);`;
	const sources = {
		"apps/web/test/mailbox-0.test.ts": entry(0),
		"apps/web/test/mailbox-2.test.ts": entry(2),
	};
	assert.deepEqual(
		shardProblems(Object.keys(sources), (path) => sources[path], VITEST_FILES),
		["mailbox shard 1 of 3 has no registration"],
	);
});

test("a sharded kit without registrations is found", () => {
	const sources = {
		"apps/web/test/mailbox-kit.ts":
			"export function registerMailboxTests(shard: number, count: number) {}",
	};
	assert.deepEqual(
		shardProblems(Object.keys(sources), (path) => sources[path], VITEST_FILES),
		["mailbox has no shard registrations"],
	);
});
