// Makes the lock of a Dependabot pull request again, from the target branch's own.
//
//   bun run repair:lock 132
//   bun run repair:lock 132 --security-fix name@version GHSA-xxxx-xxxx-xxxx
//
// Dependabot's updater drops fields from bun.lock that Bun needs, such as `libc`, which tells the
// Linux binaries for glibc and musl apart. A lock that lost them installs, but not everywhere, and
// `bun install` does not put them back. So this starts from the lock on `main`, takes over only
// what the pull request changes in package.json files, and lets Bun work out the rest.
//
// It stops when Bun locks a version or hash that neither the pull request nor main has. The result is
// left uncommitted, for a pull request of its own. It pushes nothing and runs no install script.
//
// bunfig.toml refuses a version younger than its minimumReleaseAge, and Bun applies that here too.
// A security fix that cannot wait is named with --security-fix: one exact name@version that the pull
// request locks, and its GHSA or CVE id. Only that package is let through, and only for this run:
// Bun gets a copy of bunfig.toml with the name added to minimumReleaseAgeExcludes. The name lets any
// version of the package through, so the version Bun takes is checked against the one named.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCK = "bun.lock";

const MOVED = "If main has moved on, let Dependabot rebase the pull request, then try again.";

const USAGE = [
	"Name the pull request by its number: bun run repair:lock 132",
	"A security fix younger than the release age also names its exact version and advisory:",
	"  bun run repair:lock 132 --security-fix name@version GHSA-xxxx-xxxx-xxxx",
].join("\n");

// An exact version: no range, tag or `latest`. A scope is allowed in the name.
const EXACT =
	/^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)@(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/;
const ADVISORY = /^(GHSA(-[23456789cfghjmpqrvwx]{4}){3}|CVE-\d{4}-\d{4,})$/;

class Stop extends Error {}

function run(command, args, input) {
	const { status, stdout, stderr, error } = spawnSync(command, args, {
		encoding: "utf8",
		input,
		maxBuffer: 64 * 1024 * 1024,
		windowsHide: true,
	});
	if (error) throw new Stop(`Could not run ${command}: ${error.message}`);
	if (status !== 0) throw new Stop(`${command} ${args[0]} failed:\n${(stderr || stdout).trim()}`);
	return stdout;
}

const git = (...args) => run("git", args);

/** The packages of a lock, read with Bun's own parser since the file is JSON with commas. */
function packagesOf(text) {
	const parse = "console.log(JSON.stringify(Bun.JSONC.parse(await Bun.stdin.text()).packages))";
	return JSON.parse(run("bun", ["-e", parse], text));
}

/**
 * Every name@version of a lock with its hash. Where a package sits in the tree is left out: Bun and
 * Dependabot's updater may place the same version differently. An entry is
 * [name@version, …, { fields }, hash], and a package of this repository has no hash.
 */
const hashesOf = (packages) =>
	new Map(
		Object.values(packages).map(([id, ...rest]) => [
			id,
			rest.filter((part) => typeof part === "string").at(-1),
		]),
	);

/**
 * What Bun locked that neither the pull request nor main has, as lines to print. One version with a
 * hash on main and another in the pull request is a reason to stop too, whichever Bun took.
 */
function problems({ main, proposed, made }) {
	const found = [];
	for (const [id, hash] of made) {
		if (proposed.has(id)) {
			if (proposed.get(id) !== hash) found.push(`${id} has another hash in the pull request`);
		} else if (!main.has(id) || main.get(id) !== hash) {
			found.push(`${id} is neither in the pull request nor on main`);
		}
	}
	return found;
}

/** The pull request's number and, with --security-fix, the one young version it may bring. */
function options([number, ...rest]) {
	if (!/^[1-9]\d*$/.test(number ?? "")) throw new Stop(USAGE);
	if (rest.length === 0) return { number };
	const [flag, id, advisory] = rest;
	if (flag !== "--security-fix" || rest.length !== 3) throw new Stop(USAGE);
	const exact = EXACT.exec(id);
	if (!exact) throw new Stop(`${id} is not one exact name@version.\n${USAGE}`);
	if (!ADVISORY.test(advisory)) throw new Stop(`${advisory} is not a GHSA or CVE id.\n${USAGE}`);
	return { number, fix: { id, name: exact[1], advisory } };
}

/**
 * bunfig.toml with `name` in minimumReleaseAgeExcludes, for Bun's --config. Bun reads only that file
 * then, not the repository's, so everything else in it is kept as it is.
 */
function configLettingThrough(name) {
	let text;
	try {
		text = readFileSync("bunfig.toml", "utf8");
	} catch {
		throw new Stop("There is no bunfig.toml, so --security-fix is not needed.");
	}
	if (!/^\s*minimumReleaseAge\s*=/m.test(text)) {
		throw new Stop("bunfig.toml sets no minimumReleaseAge, so --security-fix is not needed.");
	}
	const quoted = JSON.stringify(name);
	const list = /^(\s*minimumReleaseAgeExcludes\s*=\s*\[)([^\]\n]*)\]/m;
	if (list.test(text)) {
		return text.replace(list, (_, start, items) =>
			items.trim() ? `${start}${items.replace(/,?\s*$/, "")}, ${quoted}]` : `${start}${quoted}]`,
		);
	}
	if (/^\s*minimumReleaseAgeExcludes\s*=/m.test(text)) {
		throw new Stop("Write minimumReleaseAgeExcludes in bunfig.toml on one line, then try again.");
	}
	if (!/^\[install\][ \t]*$/m.test(text)) {
		throw new Stop("bunfig.toml has no [install] table for minimumReleaseAgeExcludes.");
	}
	return text.replace(
		/^\[install\][ \t]*$/m,
		(line) => `${line}\nminimumReleaseAgeExcludes = [${quoted}]`,
	);
}

function repair(args) {
	const { number, fix } = options(args);
	process.chdir(git("rev-parse", "--show-toplevel").trim());
	if (git("status", "--porcelain").trim()) throw new Stop("Commit or remove your changes first.");

	git("fetch", "--quiet", "origin", "main");
	const main = git("rev-parse", "FETCH_HEAD").trim();
	if (git("rev-parse", "HEAD").trim() !== main) {
		throw new Stop("Start from the latest main: git switch -c chore/dependencies origin/main");
	}
	git("fetch", "--quiet", "origin", `refs/pull/${number}/head`);
	const head = git("rev-parse", "FETCH_HEAD").trim();
	const base = git("merge-base", main, head).trim();

	const paths = (...args) =>
		git("diff", "--name-only", "--no-renames", ...args, base, head)
			.split("\n")
			.filter(Boolean);
	// Only files that main has too, so that a stop can put them back.
	const manifests = paths("--diff-filter=M").filter((path) => /(^|\/)package\.json$/.test(path));
	const others = paths().filter((path) => path !== LOCK && !manifests.includes(path));
	if (others.length > 0) {
		throw new Stop(
			`#${number} does more than change package.json files and ${LOCK}: ${others.join(", ")}`,
		);
	}
	if (manifests.length === 0) throw new Stop(`#${number} changes no package.json.`);

	const before = readFileSync(LOCK, "utf8");
	const proposed = hashesOf(packagesOf(git("show", `${head}:${LOCK}`)));
	if (fix) {
		if (!proposed.has(fix.id)) throw new Stop(`#${number} does not lock ${fix.id}.`);
		if (hashesOf(packagesOf(before)).has(fix.id)) {
			throw new Stop(`main already locks ${fix.id}, so --security-fix is not needed.`);
		}
	}
	const config = fix ? configLettingThrough(fix.name) : null;
	const patch = git("diff", "--binary", base, head, "--", ...manifests);
	try {
		// All of it or nothing, so a failure here leaves nothing to put back.
		run("git", ["apply"], patch);
	} catch (error) {
		throw new Stop(`${error.message}\n${MOVED}`);
	}
	const folder = config ? mkdtempSync(join(tmpdir(), "repair-lock-")) : null;
	try {
		const install = ["install", "--lockfile-only", "--ignore-scripts"];
		if (config) {
			writeFileSync(join(folder, "bunfig.toml"), config);
			install.push(`--config=${join(folder, "bunfig.toml")}`);
		}
		run("bun", install);
		const made = hashesOf(packagesOf(readFileSync(LOCK, "utf8")));
		if (fix && !made.has(fix.id)) throw new Stop(`Bun did not lock ${fix.id}.\n${MOVED}`);
		const found = problems({ main: hashesOf(packagesOf(before)), proposed, made });
		if (found.length > 0) {
			throw new Stop(
				`The lock Bun made differs from #${number}:\n  ${found.join("\n  ")}\n` + MOVED,
			);
		}
		const back = [...made.keys()].filter((id) => !proposed.has(id));
		const gone = [...proposed.keys()].filter((id) => !made.has(id));
		console.log(`${LOCK} is made again for #${number}, with ${made.size} packages.`);
		if (back.length > 0) console.log(`Missing in #${number}, and back: ${back.join(", ")}`);
		if (gone.length > 0) console.log(`Only in #${number}, not needed here: ${gone.join(", ")}`);
		if (fix) {
			console.log(
				`Let through although younger than the release age: ${fix.id}, for ${fix.advisory}. ` +
					"Name both in the pull request.",
			);
		}
		console.log("Next: bun install, bun run verify, then commit.");
	} catch (error) {
		// The checkout was clean, so these files hold nothing but what this script wrote.
		git("checkout", "--quiet", "HEAD", "--", LOCK, ...manifests);
		throw error;
	} finally {
		if (folder) rmSync(folder, { recursive: true, force: true });
	}
}

try {
	repair(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof Stop)) throw error;
	console.error(error.message);
	process.exitCode = 1;
}
