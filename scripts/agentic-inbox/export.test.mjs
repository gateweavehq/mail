import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { browserRead, cdpEndpoint, fetchPage, sourceOrigin } from "./browser.mjs";
import { decryptArchive, encryptArchive, publishExclusive, verifyEnvelope } from "./envelope.mjs";
import { readSource } from "./source.mjs";

const manifest = { mailboxes: [{ id: "box/1", email: "user@example.test" }] };
const row = (id, folder = "inbox") => ({
	id: String(id),
	folder_id: folder,
	date: "2026-01-01",
	subject: "subject",
	sender: "sender@example.test",
	recipient: "person@example.test",
	cc: null,
	bcc: null,
	read: false,
	starred: false,
	thread_id: null,
	snippet: "snippet",
});
const detail = (item, attachments = []) => ({
	...item,
	body: null,
	in_reply_to: null,
	email_references: null,
	message_id: null,
	raw_headers: null,
	attachments,
});
function fixture({
	count = 101,
	badDraft = false,
	unstable = false,
	pageDrift = false,
	attachment = false,
} = {}) {
	const paths = [];
	const pageCalls = new Map();
	const items = Array.from({ length: count }, (_, i) => row(i));
	if (badDraft) items[0] = row(0, "draft");
	const read = async (path, mode) => {
		paths.push(path);
		if (path === "/api/v1/mailboxes") return manifest.mailboxes;
		if (path.endsWith("/folders"))
			return [
				{ id: "draft", name: "Drafts", unreadCount: 1 },
				{ id: "inbox", name: "Inbox", unreadCount: 0 },
			];
		if (path.includes("/emails?")) {
			assert.match(path, /folder=inbox/);
			const page = Number(new URL(path, "https://example.test").searchParams.get("page"));
			pageCalls.set(path, (pageCalls.get(path) ?? 0) + 1);
			const slice = items.slice((page - 1) * 100, page * 100);
			return {
				emails:
					pageDrift && pageCalls.get(path) > 1 && page === 1
						? slice.map((item, i) => (i === 0 ? { ...item, subject: "changed" } : item))
						: slice,
				totalCount: unstable && page === 2 ? count + 1 : count,
			};
		}
		if (path.endsWith("/attachments/a")) {
			assert.equal(mode, "bytes");
			return Buffer.from("é", "utf8");
		}
		const id = path.split("/").at(-1);
		return detail(
			row(id),
			attachment && id === "0"
				? [
						{
							id: "a",
							email_id: "0",
							filename: "file",
							mimetype: "text/plain",
							size: 1,
							content_id: null,
							disposition: "attachment",
						},
					]
				: [],
		);
	};
	return { read, paths };
}

test("pages are folder-filtered, draft is never requested, and attachment bytes control integrity", async () => {
	const { read, paths } = fixture({ attachment: true });
	const { archive, counts } = await readSource(read, manifest, { includeContents: true });
	assert.deepEqual(counts, {
		mailboxes: 1,
		folders: 1,
		messages: 101,
		attachments: 1,
		sizeDiscrepancies: 1,
	});
	assert.ok(paths.some((p) => p.includes("page=2")));
	assert.ok(paths.every((p) => !p.includes("folder=draft")));
	assert.ok(paths.every((p) => !p.endsWith("/emails")));
	assert.equal(archive.mailboxes[0].records[0].detail.attachments[0].actual_size, 2);
});

test("misrouted draft and unstable page fail", async () => {
	await assert.rejects(readSource(fixture({ badDraft: true }).read, manifest), /PAGE_INVALID/);
	await assert.rejects(readSource(fixture({ unstable: true }).read, manifest), /PAGE_INVALID/);
	await assert.rejects(readSource(fixture({ pageDrift: true }).read, manifest), /PAGE_INVALID/);
});

test("source manifest mismatch fails before folder requests", async () => {
	const { read, paths } = fixture();
	await assert.rejects(
		readSource(read, { mailboxes: [{ id: "other", email: "user@example.test" }] }),
		/SOURCE_MISMATCH/,
	);
	assert.deepEqual(paths, ["/api/v1/mailboxes"]);
});

test("origin and CDP policy reject other origins and remote debug endpoints", () => {
	assert.equal(sourceOrigin("https://mail.example.test"), "https://mail.example.test");
	for (const input of [
		"http://mail.example.test",
		"https://mail.example.test/path",
		"https://user@mail.example.test",
		"https://mail.example.test?q=1",
	])
		assert.throws(() => sourceOrigin(input), /ORIGIN_INVALID/);
	assert.throws(() => cdpEndpoint("http://192.0.2.5:9222"), /CDP_INVALID/);
	assert.throws(() => cdpEndpoint("https://127.0.0.1:9222"), /CDP_INVALID/);
	assert.equal(cdpEndpoint("http://127.0.0.1:9222").port, "9222");
});

test("the browser rejects HTML fallbacks and incomplete attachment responses", async () => {
	const origin = "https://mail.example.test";
	const path = "/api/v1/mailboxes/m/emails/e/attachments/a";
	const attachment = "attachment; filename=proof.txt";
	const fixture = (status, headers) => {
		const response = new Response("abc", { status, headers });
		Object.defineProperty(response, "url", { value: `${origin}${path}` });
		return response;
	};
	const read = async (result) =>
		runInNewContext(`(${fetchPage.toString()})(origin,path,'bytes',1024)`, {
			origin,
			path,
			location: { origin },
			fetch: async () => result,
			URL,
			AbortSignal,
			btoa,
		});
	assert.equal((await read(fixture(200, { "content-type": "text/html" }))).ok, false);
	assert.equal((await read(fixture(206, { "content-disposition": attachment }))).ok, false);
	assert.equal(
		(
			await read(
				fixture(200, { "content-disposition": attachment, "content-range": "bytes 0-2/9" }),
			)
		).ok,
		false,
	);
	const complete = await read(fixture(200, { "content-disposition": attachment }));
	assert.equal(complete.ok, true);
	assert.equal(complete.chunks.join(""), "YWJj");
});

test("encrypted round trip, wrong key, tamper, exclusive publication", async () => {
	const keys = generateKeyPairSync("rsa", {
		modulusLength: 3072,
		publicKeyEncoding: { type: "spki", format: "pem" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	});
	const wrong = generateKeyPairSync("rsa", {
		modulusLength: 3072,
		publicKeyEncoding: { type: "spki", format: "pem" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	});
	const { archive } = await readSource(fixture({ count: 1, attachment: true }).read, manifest, {
		includeContents: true,
	});
	const envelope = encryptArchive(archive, keys.publicKey);
	assert.equal(verifyEnvelope(envelope, keys.privateKey).sizeDiscrepancies, 1);
	assert.deepEqual(decryptArchive(envelope, keys.privateKey), archive);
	assert.throws(() => verifyEnvelope(envelope, wrong.privateKey), /VERIFY_FAILED/);
	assert.throws(
		() => verifyEnvelope({ ...envelope, tag: "AAAA" }, keys.privateKey),
		/VERIFY_FAILED/,
	);
	const dir = await mkdtemp(join(tmpdir(), "agentic-inbox-test-"));
	try {
		const file = join(dir, "source.enc.json");
		await publishExclusive(file, envelope);
		const original = await readFile(file, "utf8");
		assert.equal(original.includes("sender@example.test"), false);
		await assert.rejects(publishExclusive(file, envelope), /OUTPUT_EXISTS/);
		assert.equal(await readFile(file, "utf8"), original);
		const damaged = structuredClone(archive);
		damaged.mailboxes[0].records[0].detail.attachments[0].base64 = "AA==";
		assert.throws(
			() => verifyEnvelope(encryptArchive(damaged, keys.publicKey), keys.privateKey),
			/VERIFY_FAILED/,
		);
		await writeFile(join(dir, "keep"), "untouched");
		assert.equal(await readFile(join(dir, "keep"), "utf8"), "untouched");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("CLI errors contain fixed aggregate state only", () => {
	const result = spawnSync(
		process.execPath,
		[
			fileURLToPath(new URL("./cli.mjs", import.meta.url)),
			"preflight",
			"--origin",
			"https://person:secret@mail.example.test",
			"--manifest",
			"private-name.json",
			"--cdp",
			"http://127.0.0.1:9222",
		],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.deepEqual(JSON.parse(result.stderr), { state: "failed", code: "ORIGIN_INVALID" });
	assert.equal(result.stderr.includes("secret"), false);
});

test("local CDP tab from another origin is rejected before a socket opens", async () => {
	const server = createServer((_request, response) => {
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify([
				{
					type: "page",
					url: "https://other.example.test/inbox",
					webSocketDebuggerUrl: "ws://127.0.0.1:1/devtools/page/x",
				},
			]),
		);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const address = server.address();
		await assert.rejects(
			browserRead("https://mail.example.test", `http://127.0.0.1:${address.port}`),
			/TAB_AMBIGUOUS/,
		);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});
