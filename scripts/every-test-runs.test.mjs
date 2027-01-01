import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// A test file that no workflow starts is never run, and nobody notices. This one follows what the
// workflows run, through the package scripts, to the runners, and asks each runner for its files.
const root = fileURLToPath(new URL("../", import.meta.url));

/** Test files left out on purpose: path to reason. */
const LEFT_OUT = {};

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const posix = (path) => relative(root, path).split(sep).join("/");

/** The folders of the root package's workspaces. */
function workspaces() {
	return json(join(root, "package.json")).workspaces.packages.flatMap((pattern) =>
		readdirSync(join(root, pattern.replace("/*", "")))
			.map((name) => join(root, pattern.replace("/*", ""), name))
			.filter((dir) => existsSync(join(dir, "package.json"))),
	);
}

/** What the `run:` keys of a workflow hold, one command per line. */
function runLines(workflow) {
	const lines = workflow.split("\n");
	return lines.flatMap((line, at) => {
		const run = /^(\s*(?:- )?)run:\s*(.*)$/.exec(line);
		if (!run) return [];
		if (!/^[|>]/.test(run[2])) return [run[2]];
		const end = lines.findIndex(
			(next, index) => index > at && next.trim() && next.search(/\S/) <= run[1].length,
		);
		return lines.slice(at + 1, end < 0 ? lines.length : end);
	});
}

/** Every runner call the command leads to, following `bun run` into package scripts. */
function runnerCalls(command, dir, seen = new Set()) {
	return command.split(/&&|\|\||;/).flatMap((part) => {
		const words = part.trim().split(/\s+/);
		if (words[0] === "bun" && words[1] === "run") {
			let at = 2;
			let folders = [dir];
			for (; words[at]?.startsWith("--"); at++) {
				if (words[at] === "--cwd") folders = [join(dir, words[++at])];
				if (words[at] === "--workspaces") folders = workspaces();
			}
			return folders.flatMap((folder) => {
				const script = json(join(folder, "package.json")).scripts?.[words[at]];
				const key = `${folder} ${words[at]}`;
				if (!script || seen.has(key)) return [];
				// Bun puts the words after the script's name at the end of the script.
				const full = [script, ...words.slice(at + 1)].join(" ");
				return runnerCalls(full, folder, new Set([...seen, key]));
			});
		}
		if (words[0] === "vitest" && words[1] === "run") return [{ runner: "vitest", dir, words }];
		if (words[0] === "playwright" && words[1] === "test")
			return [{ runner: "playwright", dir, words }];
		if (words[0] === "node" && words.includes("--test")) return [{ runner: "node", dir, words }];
		return [];
	});
}

function ask(dir, name, args) {
	const own = join(dir, "node_modules/.bin", name);
	const bin = existsSync(own) ? own : join(root, "node_modules/.bin", name);
	return execFileSync(bin, args, { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

/** The test files one call starts. A filter after the command narrows it, as the runner would. */
function filesOf({ runner, dir, words }) {
	if (runner === "node") {
		const globs = words.slice(1).filter((word) => !word.startsWith("-"));
		return (file) =>
			globs.some((glob) => matchesGlob(posix(join(root, file)), posix(join(dir, glob))));
	}
	let found;
	if (runner === "vitest") {
		// `--json` goes last: before a filter it would take it as the file to write to.
		const list = ask(dir, "vitest", ["list", "--filesOnly", ...words.slice(2), "--json"]);
		found = JSON.parse(list).map(({ file }) => posix(file));
	} else {
		const list = ask(dir, "playwright", ["test", "--list", "--reporter=json", ...words.slice(2)]);
		const { config, suites } = JSON.parse(list);
		found = suites.map(({ file }) => posix(join(config.rootDir, file)));
	}
	return (file) => found.includes(file);
}

/** The test files that no call starts and no reason excuses. */
export function notRun(files, calls, leftOut = {}) {
	const started = calls.map(filesOf);
	return files.filter((file) => !(file in leftOut) && !started.some((starts) => starts(file)));
}

function workflowCalls() {
	const folder = join(root, ".github/workflows");
	return readdirSync(folder)
		.flatMap((name) => runLines(readFileSync(join(folder, name), "utf8")))
		.flatMap((line) => runnerCalls(line, root));
}

const testFiles = () =>
	execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
		.split("\0")
		.filter((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file));

test("every test file is run by a workflow", () => {
	const files = testFiles();
	assert.ok(files.length > 50, "the list of test files could not be read");
	assert.deepEqual(
		notRun(files, workflowCalls(), LEFT_OUT),
		[],
		"start these from a script a workflow runs, or name them in LEFT_OUT with a reason",
	);
	assert.deepEqual(
		Object.keys(LEFT_OUT).filter((file) => !files.includes(file)),
		[],
		"LEFT_OUT names files that are gone",
	);
});

test("a file that nothing runs is found", () => {
	const calls = workflowCalls();
	const made = [
		"apps/web/elsewhere/made-up.test.ts",
		"apps/web/e2e/made-up.test.ts",
		"scripts/made-up.test.mjs",
	];
	assert.deepEqual(notRun([...made, "scripts/every-test-runs.test.mjs"], calls), made);
	assert.deepEqual(notRun(made, calls, { [made[0]]: "made up" }), made.slice(1));
});

test("a filter is kept through a package script and the listing leaves its file alone", () => {
	const kept = "packages/mail/test/client.test.ts";
	const other = "packages/mail/test/cli.test.ts";
	const before = readFileSync(join(root, kept), "utf8");
	const calls = runnerCalls("bun run --cwd packages/mail test test/client.test.ts", root);
	assert.deepEqual(notRun([kept, other], calls), [other]);
	assert.equal(readFileSync(join(root, kept), "utf8"), before);
});
