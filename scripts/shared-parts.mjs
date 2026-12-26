// Gateweave's products copy some files from one another: the UI primitives and a few helpers.
// `shared-parts.json` lists each copy with the fingerprint of its source, which is the same path on
// the main branch of the repository named there. `node scripts/shared-parts.mjs` needs no network
// and fails when a copy was changed here, unless `differs` says why. Change a part at its source,
// then run it with `--update` here: it fetches every source, replaces the copies and leaves those
// that differ on purpose to a person.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIST = "shared-parts.json";

/** Of the text, however its lines end. */
export const fingerprint = (text) =>
	createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex");

/** The list as Biome formats it, so an update leaves nothing for `check` to complain about. */
export const written = (list) =>
	`${JSON.stringify(list, null, "\t").replace(/("folders": )\[([^\]]*)\]/, (_, name, items) => `${name}[${items.trim().replace(/\s+/g, " ")}]`)}\n`;

/** What is wrong with the copies under `root`, one sentence each. */
export function problems(root) {
	const { folders, parts, own } = JSON.parse(readFileSync(join(root, LIST), "utf8"));
	const found = [];
	for (const [path, { sha256, differs }] of Object.entries(parts)) {
		if (!existsSync(join(root, path))) {
			found.push(`${path} is listed and does not exist.`);
			continue;
		}
		const same = fingerprint(readFileSync(join(root, path), "utf8")) === sha256;
		if (!same && !differs)
			found.push(
				`${path} is no longer the same as its source. Change it there and run \`node scripts/shared-parts.mjs --update\`, or write in ${LIST} why it \`differs\`.`,
			);
		if (same && differs)
			found.push(`${path} is the same as its source again. Take its \`differs\` out of ${LIST}.`);
	}
	for (const folder of folders)
		for (const name of readdirSync(join(root, folder))) {
			const path = `${folder}/${name}`;
			if (!parts[path] && !own[path])
				found.push(
					`${path} is not in ${LIST}: list it under \`parts\`, or under \`own\` with a word on why.`,
				);
		}
	return found;
}

/** Fetches every source, replaces the copies that should be the same, and says what it did. */
export async function update(root, read = fetchSource) {
	const list = JSON.parse(readFileSync(join(root, LIST), "utf8"));
	const done = [];
	// All of them first: a source that cannot be read leaves everything as it was.
	const sources = await Promise.all(
		Object.entries(list.parts).map(async ([path, part]) => {
			return { path, part, text: await read(part.from ?? list.source, path) };
		}),
	);
	for (const { path, part, text } of sources) {
		const now = fingerprint(text);
		if (!part.differs) {
			const file = join(root, path);
			if (!existsSync(file) || fingerprint(readFileSync(file, "utf8")) !== now) {
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, text);
				done.push(`${path} is replaced.`);
			}
		} else if (part.sha256 !== now)
			done.push(`${path} differs on purpose, and its source changed. Compare the two.`);
		part.sha256 = now;
	}
	writeFileSync(join(root, LIST), written(list));
	return done;
}

async function fetchSource(repository, path) {
	const address = `https://raw.githubusercontent.com/${repository}/main/${path}`;
	const response = await fetch(address, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`${address} answered ${response.status}.`);
	return response.text();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const root = join(import.meta.dirname, "..");
	if (process.argv.includes("--update"))
		console.log((await update(root)).join("\n") || "Every copy is the same as its source.");
	const found = problems(root);
	if (found.length > 0) {
		console.error(found.join("\n"));
		process.exitCode = 1;
	}
}
