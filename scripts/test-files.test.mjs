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

/** The files that import `module` and declare a test with it. */
function testsOf(module) {
	const importing = new RegExp(`^import ([^;]+) from "${module}";`, "m");
	return files.filter((path) => {
		const source = read(path);
		const imported = importing.exec(source)?.[1];
		if (!imported) return false;
		// Helpers use expect or vi without declaring a test; those are not runner files. A default
		// import is the test function itself, as node:test is usually imported.
		const declares =
			!imported.trimStart().startsWith("{") ||
			imported
				.replace(/^[^{]*\{([^}]*)\}.*/, "$1")
				.split(",")
				.map((part) => part.trim().split(/\s+as\s+/)[0])
				.some((name) => ["describe", "it", "test"].includes(name));
		return declares && /^\s*(?:test|it|describe)(?:\.\w+)*\(/m.test(source);
	});
}

const RUNNERS = [
	// The patterns of apps/web's two Vitest configs (smoke/ has its own), and Vitest's default in
	// packages/mail. smoke/checks.ts holds the checks that two test files share.
	[
		"Vitest",
		"vitest",
		/^(?:apps\/web\/src\/.*\.test\.tsx?|(?:apps\/web\/(?:scripts|test|smoke)|packages\/mail)\/.*\.test\.ts|apps\/web\/smoke\/checks\.ts)$/,
	],
	[
		"Playwright",
		String.raw`(?:@playwright/test|\./fixtures(?:\.ts)?)`,
		/^apps\/web\/e2e\/.*\.spec\.ts$/,
	],
];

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

test("the root test script names every node:test file", () => {
	const { scripts } = JSON.parse(read("package.json"));
	const named = scripts.test.split(" ").filter((word) => word.startsWith("scripts/"));
	assert.deepEqual(named.sort(), testsOf("node:test").sort());
});
