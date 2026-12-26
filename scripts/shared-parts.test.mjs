import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fingerprint, problems, update, written } from "./shared-parts.mjs";

function repository(t, { files, parts, own = {} }) {
	const root = mkdtempSync(join(tmpdir(), "shared-parts-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "ui"));
	for (const [name, text] of Object.entries(files)) writeFileSync(join(root, "ui", name), text);
	const list = { source: "o/source", folders: ["ui"], parts, own };
	writeFileSync(join(root, "shared-parts.json"), JSON.stringify(list));
	const read = (path) => readFileSync(join(root, path), "utf8");
	return { root, read, list: () => JSON.parse(read("shared-parts.json")) };
}

const button = { sha256: fingerprint("a\nb\n") };

test("this repository's copies are as their sources are", () => {
	const root = join(import.meta.dirname, "..");
	assert.deepEqual(problems(root), []);
	const list = readFileSync(join(root, "shared-parts.json"), "utf8").replaceAll("\r\n", "\n");
	assert.equal(written(JSON.parse(list)), list, "an update writes it as it is formatted");
});

test("a copy may end its lines another way, and nothing else", (t) => {
	const same = repository(t, {
		files: { "button.tsx": "a\r\nb\r\n" },
		parts: { "ui/button.tsx": button },
	});
	assert.deepEqual(problems(same.root), []);
	const changed = repository(t, {
		files: { "button.tsx": "a\nc\n" },
		parts: { "ui/button.tsx": button },
	});
	assert.match(
		problems(changed.root).join(),
		/^ui\/button\.tsx is no longer the same as its source/,
	);
});

test("a copy may differ with a written reason, for as long as it differs", (t) => {
	const parts = { "ui/button.tsx": { ...button, differs: "It has no icon here." } };
	const files = { "button.tsx": "a\nc\n" };
	assert.deepEqual(problems(repository(t, { files, parts }).root), []);
	const again = repository(t, { files: { "button.tsx": "a\nb\n" }, parts });
	assert.match(problems(again.root).join(), /is the same as its source again/);
});

test("every file of a shared folder is listed, and every listed one exists", (t) => {
	const files = { "button.tsx": "a\nb\n", "switch.tsx": "s\n" };
	const parts = { "ui/button.tsx": button, "ui/gone.tsx": button };
	const found = problems(repository(t, { files, parts }).root).join("\n");
	assert.match(found, /ui\/gone\.tsx is listed and does not exist/);
	assert.match(found, /ui\/switch\.tsx is not in shared-parts\.json/);
	const own = { "ui/switch.tsx": "Only used here." };
	assert.deepEqual(
		problems(repository(t, { files, parts: { "ui/button.tsx": button }, own }).root),
		[],
	);
});

test("an update replaces the copies and leaves those that differ on purpose", async (t) => {
	const { root, read, list } = repository(t, {
		files: { "button.tsx": "a\nb\n", "toast.tsx": "mine\n" },
		parts: {
			"ui/button.tsx": button,
			"ui/toast.tsx": { sha256: fingerprint("old\n"), differs: "Fewer names." },
			"lib/new/search.tsx": { from: "o/other", sha256: "" },
		},
	});
	const asked = [];
	const done = await update(root, async (repository, path) => {
		asked.push(`${repository} ${path}`);
		return `new ${path}\n`;
	});
	assert.deepEqual(asked, [
		"o/source ui/button.tsx",
		"o/source ui/toast.tsx",
		"o/other lib/new/search.tsx",
	]);
	assert.equal(read("ui/button.tsx"), "new ui/button.tsx\n");
	assert.equal(
		read("lib/new/search.tsx"),
		"new lib/new/search.tsx\n",
		"a new part is only listed, then fetched, its folder too",
	);
	assert.equal(read("ui/toast.tsx"), "mine\n");
	assert.equal(done.length, 3);
	assert.match(done.join("\n"), /ui\/toast\.tsx differs on purpose, and its source changed/);
	assert.equal(list().parts["ui/toast.tsx"].differs, "Fewer names.");
	assert.deepEqual(problems(root), []);
});

test("an update that cannot read a source changes nothing", async (t) => {
	const { root, read } = repository(t, {
		files: { "button.tsx": "a\nb\n", "input.tsx": "a\nb\n" },
		parts: { "ui/button.tsx": button, "ui/input.tsx": button },
	});
	const before = read("shared-parts.json");
	await assert.rejects(
		update(root, async (_, path) => {
			if (path.endsWith("input.tsx")) throw new Error("404");
			return "new\n";
		}),
		/404/,
	);
	assert.equal(read("ui/button.tsx"), "a\nb\n");
	assert.equal(read("shared-parts.json"), before);
});
