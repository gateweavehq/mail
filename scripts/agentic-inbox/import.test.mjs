import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
	destinationAllowed,
	destinationPage,
	importArchive,
	projectMailbox,
} from "./destination.mjs";
import { encryptArchive } from "./envelope.mjs";

const keys = generateKeyPairSync("rsa", {
	modulusLength: 3072,
	publicKeyEncoding: { type: "spki", format: "pem" },
	privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const addresses = ["one@example.test", "two@example.test"];
const makeMailbox = (email, i) => {
	const list = {
		id: `m${i}`,
		folder_id: "inbox",
		subject: "private subject",
		sender: "sender@example.test",
		recipient: email,
		cc: null,
		bcc: null,
		date: null,
		read: false,
		starred: true,
		thread_id: null,
		snippet: "private snippet",
	};
	const bytes = Buffer.from("abc");
	const attachment = {
		id: "a",
		email_id: list.id,
		filename: "private.txt",
		mimetype: "text/plain",
		size: 7,
		actual_size: 3,
		content_id: null,
		disposition: "attachment",
		sha256: createHash("sha256").update(bytes).digest("hex"),
		base64: bytes.toString("base64"),
	};
	return {
		id: `source${i}`,
		email,
		folders: [{ id: "inbox", name: "Inbox", messageCount: 1 }],
		records: [
			{
				list,
				detail: {
					...list,
					body: "private body",
					in_reply_to: null,
					email_references: null,
					message_id: null,
					raw_headers: null,
					attachments: [attachment],
				},
			},
		],
	};
};
const archive = {
	format: "gateweave-agentic-inbox-source",
	version: 1,
	upstream: "cloudflare/agentic-inbox@48039bb6785af34e592c2966f87cde2b255c4c80",
	mailboxes: addresses.map(makeMailbox),
};
const envelope = encryptArchive(archive, keys.publicKey);
const manifest = () => ({
	slug: "team",
	workspaceId: "workspace",
	entries: addresses.map((sourceAddress, i) => ({
		sourceAddress,
		mailboxId: `dest${i}`,
		expectedSha256: null,
	})),
});
const directory = {
	domains: [{ name: "example.test", verifiedAt: Date.parse("2026-01-01") }],
	mailboxes: addresses.map((address, i) => ({
		id: `dest${i}`,
		name: `name${i}`,
		addresses: [{ address, expiresAt: null, domainProved: true, madeBy: null }],
	})),
};
function fixture(changes = {}) {
	const calls = [];
	const histories = [null, null];
	const request = async (path, method = "GET", body, expected) => {
		calls.push({ path, method, expected });
		if (path === "/api/auth/organization/list")
			return { status: 200, value: changes.orgs ?? [{ id: "workspace", slug: "team" }] };
		if (path === "/api/directory/team")
			return { status: 200, value: changes.directory ?? directory };
		const match = /^\/api\/mail\/team\/dest([01])\/history$/.exec(path);
		assert.ok(match, `unapproved route: ${path}`);
		const i = Number(match[1]);
		if (method === "GET") return { status: 200, value: { history: histories[i] } };
		assert.equal(method, "POST");
		if (changes.failAt === i) return { status: 500, value: {} };
		assert.deepEqual(expected, { kind: "none" });
		const digest = createHash("sha256").update(JSON.stringify(body)).digest("hex");
		histories[i] = {
			sha256: changes.badReadback && i === 0 ? "f".repeat(64) : digest,
			messages: body.messages.length,
			folders: body.folders.length,
			attachments: body.messages.reduce((n, m) => n + m.attachments.length, 0),
		};
		return {
			status: 200,
			value: { status: changes.unchangedAt === i ? "unchanged" : "published", sha256: digest },
		};
	};
	return { calls, histories, request };
}
const run = (f, target = manifest(), apply = false) =>
	importArchive(f.request, envelope, keys.privateKey, target, apply);

test("projection uses canonical order and actual attachment bytes", () => {
	const { body, sha256 } = projectMailbox(archive.mailboxes[0], "workspace", "dest0");
	assert.deepEqual(Object.keys(body), ["version", "target", "source", "folders", "messages"]);
	assert.deepEqual(Object.keys(body.messages[0]), [
		"id",
		"folder_id",
		"subject",
		"sender",
		"recipient",
		"cc",
		"bcc",
		"date",
		"read",
		"starred",
		"body",
		"in_reply_to",
		"email_references",
		"thread_id",
		"message_id",
		"raw_headers",
		"attachments",
	]);
	assert.deepEqual(Object.keys(body.messages[0].attachments[0]), [
		"id",
		"filename",
		"mimetype",
		"size",
		"sourceSize",
		"content_id",
		"disposition",
		"sha256",
		"bytesBase64",
	]);
	assert.equal(body.messages[0].attachments[0].size, 3);
	assert.equal(body.messages[0].attachments[0].sourceSize, 7);
	assert.equal(sha256, createHash("sha256").update(JSON.stringify(body)).digest("hex"));
});

test("plan only GETs, returns aggregate counts and hashes without PII", async () => {
	const f = fixture();
	const result = await run(f);
	assert.equal(result.state, "planned");
	assert.deepEqual(result.hashes.length, 2);
	assert.ok(f.calls.every((call) => call.method === "GET"));
	assert.deepEqual(
		f.calls.map((call) => call.path),
		[
			"/api/auth/organization/list",
			"/api/directory/team",
			"/api/mail/team/dest0/history",
			"/api/mail/team/dest1/history",
		],
	);
	assert.doesNotMatch(JSON.stringify(result), /example|private|dest|source/);
});

test("bad scope, mapping, stale hash, and duplicate source block all writes", async () => {
	const cases = [
		{ f: fixture({ orgs: [{ id: "wrong", slug: "team" }] }), target: manifest() },
		{
			f: fixture({ directory: { ...directory, mailboxes: directory.mailboxes.slice(1) } }),
			target: manifest(),
		},
		{
			f: fixture(),
			target: {
				...manifest(),
				entries: [
					{ ...manifest().entries[0], expectedSha256: "a".repeat(64) },
					manifest().entries[1],
				],
			},
		},
		{
			f: fixture(),
			target: {
				...manifest(),
				entries: [manifest().entries[0], { ...manifest().entries[1], sourceAddress: addresses[0] }],
			},
		},
	];
	for (const { f, target } of cases) {
		await assert.rejects(run(f, target, true));
		assert.ok(f.calls.every((call) => call.method === "GET"));
	}
});

test("a name fallback needs a unique exact local part and a proved domain", async () => {
	const byName = structuredClone(directory);
	byName.mailboxes[0].addresses = [];
	byName.mailboxes[0].name = "one";
	assert.equal((await run(fixture({ directory: byName }))).checked, 2);
	byName.mailboxes.push({ id: "extra", name: "one", addresses: [] });
	await assert.rejects(run(fixture({ directory: byName }), manifest(), true), /TARGET_MAPPING/);
	const unproved = structuredClone(directory);
	unproved.domains[0].verifiedAt = null;
	await assert.rejects(run(fixture({ directory: unproved }), manifest(), true), /TARGET_SCOPE/);
});

test("an expired or agent-owned address blocks a name fallback", async () => {
	for (const fields of [{ expiresAt: Date.now() - 10_000 }, { madeBy: "Route agent" }]) {
		const altered = structuredClone(directory);
		altered.mailboxes[0].name = addresses[0].split("@")[0];
		Object.assign(altered.mailboxes[0].addresses[0], fields);
		const f = fixture({ directory: altered });
		await assert.rejects(run(f, manifest(), true), /TARGET_MAPPING/);
		assert.ok(f.calls.every(({ method }) => method === "GET"));
	}
});

test("projection limits are checked before any import write", () => {
	const large = structuredClone(archive.mailboxes[0]);
	large.folders = Array.from({ length: 501 }, (_, i) => ({
		id: `folder${i}`,
		name: "F",
		messageCount: 0,
	}));
	assert.throws(() => projectMailbox(large, "workspace", "dest0"), /TARGET_SIZE_LIMIT/);
});

test("the source address must fit the Worker's history schema", () => {
	const domain = "@example.test";
	const valid = `${"a".repeat(320 - domain.length)}${domain}`;
	const mailbox = { ...archive.mailboxes[0], email: valid };
	assert.equal(projectMailbox(mailbox, "workspace", "dest0").body.source.address, valid);
	for (const email of ["one..two@example.test", `a${valid}`]) {
		assert.throws(
			() => projectMailbox({ ...mailbox, email }, "workspace", "dest0"),
			/TARGET_INVALID/,
		);
	}
});

test("preflight makes no POST when a later mailbox exceeds the JSON structure budget", async () => {
	const large = structuredClone(archive);
	const mailbox = large.mailboxes[1];
	const { list, detail } = mailbox.records[0];
	mailbox.folders[0].messageCount = 500;
	mailbox.records = Array.from({ length: 500 }, (_, i) => {
		const id = `fixture-${i}`;
		return {
			list: { ...list, id },
			detail: {
				...detail,
				id,
				attachments: ["a", "b"].map((fileId) => ({
					...detail.attachments[0],
					id: fileId,
					email_id: id,
				})),
			},
		};
	});
	const f = fixture();
	await assert.rejects(
		importArchive(
			f.request,
			encryptArchive(large, keys.publicKey),
			keys.privateKey,
			manifest(),
			true,
		),
		{ code: "TARGET_SIZE_LIMIT", receipt: { checked: 1, written: 0, exactlyExisting: 0 } },
	);
	assert.ok(f.calls.every(({ method }) => method === "GET"));
	assert.deepEqual(f.histories, [null, null]);
});

test("apply verifies readback, exact replay and partial recovery", async () => {
	const f = fixture();
	assert.deepEqual(await run(f, manifest(), true), {
		state: "applied",
		checked: 2,
		written: 2,
		exactlyExisting: 0,
	});
	assert.deepEqual(await run(f, manifest(), true), {
		state: "applied",
		checked: 2,
		written: 0,
		exactlyExisting: 2,
	});
	assert.equal(f.calls.filter((c) => c.method === "POST").length, 2);
	const partial = fixture({ failAt: 1 });
	await assert.rejects(run(partial, manifest(), true), (error) => {
		assert.deepEqual(error.receipt, { checked: 2, written: 1, exactlyExisting: 0 });
		return true;
	});
	const recovered = fixture();
	recovered.histories[0] = partial.histories[0];
	assert.deepEqual(await run(recovered, manifest(), true), {
		state: "applied",
		checked: 2,
		written: 1,
		exactlyExisting: 1,
	});
	const concurrent = fixture({ unchangedAt: 0 });
	assert.deepEqual(await run(concurrent, manifest(), true), {
		state: "applied",
		checked: 2,
		written: 1,
		exactlyExisting: 1,
	});
});

test("reports only acknowledged publications on failure and skips the POST on exact retry", async () => {
	const oneMailbox = encryptArchive(
		{ ...archive, mailboxes: [archive.mailboxes[0]] },
		keys.publicKey,
	);
	const target = { ...manifest(), entries: [manifest().entries[0]] };
	for (const outcome of ["published", "unchanged", "lost-acknowledgment"]) {
		const f = fixture(outcome === "unchanged" ? { unchangedAt: 0 } : {});
		const lostAcknowledgment = outcome === "lost-acknowledgment";
		let failReadback = !lostAcknowledgment;
		const request = async (path, method = "GET", ...args) => {
			const result = await f.request(path, method, ...args);
			if (method === "POST" && lostAcknowledgment) throw new Error("Connection closed");
			if (method === "GET" && result.value?.history && failReadback) {
				failReadback = false;
				return { status: 503, value: {} };
			}
			return result;
		};
		const apply = () => importArchive(request, oneMailbox, keys.privateKey, target, true);
		await assert.rejects(apply(), {
			code: lostAcknowledgment ? "TARGET_FAILED" : "TARGET_READBACK_FAILED",
			receipt: {
				checked: 1,
				written: 0,
				exactlyExisting: 0,
				...(outcome === "published" ? { publishedUnverified: 1 } : {}),
			},
		});
		assert.ok(f.histories[0]);
		assert.deepEqual(await apply(), {
			state: "applied",
			checked: 1,
			written: 0,
			exactlyExisting: 1,
		});
		assert.equal(f.calls.filter(({ method }) => method === "POST").length, 1);
	}
});

test("readback mismatch and archive byte tampering fail", async () => {
	const f = fixture({ badReadback: true });
	await assert.rejects(run(f, manifest(), true), (error) => {
		assert.equal(error.code, "TARGET_READBACK_FAILED");
		assert.doesNotMatch(
			JSON.stringify({ code: error.code, ...error.receipt }),
			/example|private|dest|source/,
		);
		return true;
	});
	const damaged = structuredClone(archive);
	damaged.mailboxes[0].records[0].detail.attachments[0].base64 = "AAAA";
	const badEnvelope = encryptArchive(damaged, keys.publicKey);
	const untouched = fixture();
	await assert.rejects(
		importArchive(untouched.request, badEnvelope, keys.privateKey, manifest(), true),
		/ARCHIVE_INVALID/,
	);
	assert.equal(untouched.calls.length, 0);
});

test("exact digest with changed eligible counts is a conflict", async () => {
	const f = fixture();
	const projection = projectMailbox(archive.mailboxes[0], "workspace", "dest0");
	f.histories[0] = { sha256: projection.sha256, folders: 1, messages: 2, attachments: 1 };
	await assert.rejects(run(f, manifest(), true), /TARGET_CONFLICT/);
	assert.ok(f.calls.every((call) => call.method === "GET"));
});

test("tab fetch policy permits only destination GETs and explicit history POST", async () => {
	assert.equal(destinationAllowed("/api/mail/team/dest0/history", "POST", manifest()), true);
	assert.equal(destinationAllowed("/api/mail/team/other/history", "POST", manifest()), false);
	assert.equal(destinationAllowed("/api/directory/team", "POST", manifest()), false);
	const origin = "https://mail.example.test";
	const calls = [];
	const read = async (path, method, body = null, expected = null) =>
		runInNewContext(`(${destinationPage.toString()})(origin,path,method,body,expected)`, {
			origin,
			path,
			method,
			body,
			expected,
			location: { origin },
			URL,
			AbortSignal,
			fetch: async (url, init) => {
				calls.push({ url, init });
				const response = new Response(JSON.stringify({ history: null }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
				Object.defineProperty(response, "url", { value: url });
				return response;
			},
		});
	assert.equal((await read("/api/mail/team/box/history", "GET")).ok, true);
	assert.equal(
		(await read("/api/mail/team/box/history", "POST", { version: 1 }, { kind: "none" })).ok,
		true,
	);
	assert.equal(calls[1].init.headers["x-mail-history-expected"], "none");
	for (const [path, method] of [
		["/api/directory/team", "POST"],
		["/api/mail/team/box", "POST"],
		["https://other.test/api/mail/team/box/history", "GET"],
		["/api/mail/team/box/history?x=1", "GET"],
	])
		assert.equal((await read(path, method, {}, { kind: "none" })).ok, false);
	assert.equal(calls.length, 2);
});
