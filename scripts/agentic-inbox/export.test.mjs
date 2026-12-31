import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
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

// A made-up inbox behind a made-up Access: the CLI's HTTPS requests are sent to a loopback server.
async function guidedExport(input, { token = "aaaa.bbbb.cccc", args = [], existing } = {}) {
	const item = row(0);
	const seen = [];
	const server = createServer((request, response) => {
		seen.push({ method: request.method, url: request.url });
		if (request.headers["cf-access-token"] !== token) {
			response.writeHead(302, { location: "https://login.example.test/" });
			return response.end();
		}
		let body = detail(item);
		if (request.url === "/api/v1/mailboxes") body = manifest.mailboxes;
		else if (request.url.endsWith("/folders"))
			body = [{ id: "inbox", name: "Inbox", unreadCount: 0 }];
		else if (request.url.includes("/emails?")) body = { emails: [item], totalCount: 1 };
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify(body));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const dir = await mkdtemp(join(tmpdir(), "agentic-inbox-guided-"));
	try {
		const preload = join(dir, "made-up-network.mjs");
		await writeFile(
			preload,
			`const real = globalThis.fetch;
globalThis.fetch = (url, options) =>
	real(String(url).replace("https://mail.example.test", "http://127.0.0.1:${server.address().port}"), options);
`,
		);
		if (existing) await writeFile(join(dir, existing), "untouched");
		const child = spawn(
			process.execPath,
			[
				"--import",
				pathToFileURL(preload).href,
				fileURLToPath(new URL("./cli.mjs", import.meta.url)),
				"export",
				...args,
			],
			{ cwd: dir },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.on("data", (chunk) => (stderr += chunk));
		child.stdin.on("error", () => {});
		child.stdin.end(input.map((line) => `${line}\n`).join(""));
		const status = await new Promise((resolve) => child.on("close", resolve));
		const read = (name) => readFile(join(dir, name), "utf8").catch(() => null);
		const archive = await read("agentic-inbox-export.enc.json");
		const keyFile = "agentic-inbox-export.enc.json.private-key.pem";
		const privateKey = await read(keyFile);
		const keyMode = privateKey ? (await stat(join(dir, keyFile))).mode & 0o777 : null;
		return { status, stdout, stderr, seen, archive, privateKey, keyMode };
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
}

test("guided export needs no --cdp and writes the file the import page takes", async () => {
	const run = await guidedExport([
		"https://mail.example.test/",
		"CF_Authorization=aaaa.bbbb.cccc",
		"y",
		"",
		"",
	]);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(JSON.parse(run.stdout), {
		state: "encrypted_archive_created",
		mailboxes: 1,
		folders: 1,
		messages: 1,
		attachments: 0,
		sizeDiscrepancies: 0,
	});
	assert.equal(verifyEnvelope(JSON.parse(run.archive), run.privateKey).messages, 1);
	if (process.platform !== "win32") assert.equal(run.keyMode, 0o600);
	assert.match(run.stderr, /user@example\.test/);
	for (const secret of ["aaaa.bbbb.cccc", "PRIVATE KEY"])
		assert.equal(`${run.stdout}${run.stderr}`.includes(secret), false);
	assert.ok(run.seen.every((request) => request.method === "GET"));
});

test("guided export stops without a file on a refused sign-in, a no, or a file in the way", async () => {
	const origin = "https://mail.example.test";
	const cases = [
		["SIGN_IN_FAILED", [origin, "dddd.eeee.ffff"], {}],
		["TOKEN_INVALID", [origin, "not a token"], {}],
		["NOT_CONFIRMED", [origin, "aaaa.bbbb.cccc", ""], {}],
		["INPUT_ENDED", [origin], {}],
		["OUTPUT_EXISTS", [origin, "aaaa.bbbb.cccc", "y", "", ""], "agentic-inbox-export.enc.json"],
	];
	for (const [code, input, existing] of cases) {
		const run = await guidedExport(input, typeof existing === "string" ? { existing } : {});
		assert.equal(run.status, 1, code);
		assert.equal(run.stdout, "", code);
		assert.equal(JSON.parse(run.stderr.trim().split("\n").at(-1)).code, code);
		assert.equal(run.privateKey, null, code);
		if (code !== "OUTPUT_EXISTS") assert.equal(run.archive, null, code);
		else assert.equal(run.archive, "untouched");
		assert.equal(run.stderr.includes("dddd.eeee.ffff"), false);
	}
});
