import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { secretsKeys } from "../src/server/secrets-key";
import { createWorkspace, signUp } from "./accounts";
import { startMail } from "./mail-worker";

const origin = "https://mail.test";
const slug = "archive-test";
const domain = "archive.example.com";
const foreignOrigin = "https://other.example.com";
const address = `help@${domain}`;
const file = "historical fixture";

const PREVIOUS = randomBytes(32).toString("base64");

let mail: Awaited<ReturnType<typeof startMail>>;
let owner: Awaited<ReturnType<typeof signUp>>;
let member: Awaited<ReturnType<typeof signUp>>;
let outsider: Awaited<ReturnType<typeof signUp>>;
let target: { workspaceId: string; mailboxId: string };
let secondBox: string;

const directory = `${origin}/api/directory/${slug}`;
const path = () => `${origin}/api/mail/${slug}/${target.mailboxId}/history`;
const filePath = () => `${path()}/old-1/file-1`;

function snapshot() {
	return {
		version: 1,
		target,
		source: { system: "cloudflare-agentic-inbox", address },
		folders: [{ id: "inbox", name: "Inbox" }],
		messages: [
			{
				id: "old-1",
				folder_id: "inbox",
				subject: "Past booking fixture",
				sender: "sender@example.com",
				recipient: address,
				cc: null,
				bcc: null,
				date: "2026-01-01T10:00:00.000Z",
				read: true,
				starred: false,
				body: "<p>Recovered plaintext fixture</p>",
				in_reply_to: null,
				email_references: null,
				thread_id: null,
				message_id: "<fixture@example.com>",
				raw_headers: "X-Fixture: readonly",
				attachments: [
					{
						id: "file-1",
						filename: "fixture.txt",
						mimetype: "text/plain",
						size: file.length,
						content_id: null,
						disposition: "attachment",
						sha256: createHash("sha256").update(file).digest("hex"),
						bytesBase64: Buffer.from(file).toString("base64"),
					},
				],
			},
		],
	};
}

function send(body: unknown, headers: HeadersInit, expected = "none") {
	const supplied = new Headers(headers);
	supplied.set("x-mail-history-expected", expected);
	return mail.fetch(path(), { method: "POST", headers: supplied, body: JSON.stringify(body) });
}

beforeAll(async () => {
	mail = await startMail(origin, {
		inspectMailboxes: true,
		settings: { SECRETS_KEY_PREVIOUS: PREVIOUS },
	});
	owner = await signUp(mail, origin, "HistoryOwner");
	member = await signUp(mail, origin, "HistoryMember");
	outsider = await signUp(mail, origin, "HistoryOutsider");
	const workspaceId = await createWorkspace(mail, origin, owner.headers, slug);
	await mail.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, member.userId, Date.now())
		.run();
	await mail.db
		.prepare(
			"INSERT INTO mail_domain (id, organization_id, name, verification_token, verified_at) VALUES (?, ?, ?, 'synthetic', ?)",
		)
		.bind("archive-proof", workspaceId, domain, Date.now())
		.run();
	const change = (name: string, everyone: boolean) =>
		mail.fetch(directory, {
			method: "POST",
			headers: owner.headers,
			body: JSON.stringify({ action: "add-mailbox", name, everyone }),
		});
	expect((await change("help", true)).status).toBe(200);
	expect((await change("other", false)).status).toBe(200);
	const list = (await (await mail.fetch(directory, { headers: owner.headers })).json()) as {
		mailboxes: { id: string; name: string }[];
	};
	target = { workspaceId, mailboxId: list.mailboxes.find(({ name }) => name === "help")?.id ?? "" };
	secondBox = list.mailboxes.find(({ name }) => name === "other")?.id ?? "";
	expect(target.mailboxId && secondBox).toBeTruthy();
});

afterAll(async () => {
	await mail?.dispose();
});

it("publishes sealed history only as the authorized owner and lets the team read exact attachments", async () => {
	const source = snapshot();
	const readStatus = () => mail.fetch(path(), { headers: owner.headers });
	expect(await (await readStatus()).json()).toEqual({ history: null });
	expect((await send(source, member.headers)).status).toBe(404);
	expect((await send(source, { ...owner.headers, origin: foreignOrigin })).status).toBe(403);
	expect(
		(await send(source, { ...owner.headers, authorization: "Bearer gwm_synthetic" })).status,
	).toBe(404);
	expect(
		(await send({ ...source, target: { ...target, mailboxId: secondBox } }, owner.headers)).status,
	).toBe(400);
	expect(
		(
			await send(
				{ ...source, source: { ...source.source, address: `other@${domain}` } },
				owner.headers,
			)
		).status,
	).toBe(409);
	await mail.db
		.prepare(
			"INSERT INTO mail_address (id, domain_id, local_part, mailbox_id, expires_at) VALUES (?, ?, ?, ?, ?)",
		)
		.bind("expired-source", "archive-proof", "help", secondBox, Date.now() - 10_000)
		.run();
	expect((await send(source, owner.headers)).status).toBe(409);
	await mail.db.prepare("DELETE FROM mail_address WHERE id = 'expired-source'").run();
	expect(
		(await send({ ...source, folders: [{ id: "draft", name: "Drafts" }] }, owner.headers)).status,
	).toBe(400);
	expect(await (await readStatus()).json()).toEqual({ history: null });

	const sentBefore = (await mail.emails()).length;
	const imported = await send(source, owner.headers);
	expect(imported.status, await imported.clone().text()).toBe(200);
	const result = (await imported.json()) as { status: string; sha256: string };
	expect(result.status).toBe("published");
	expect(await (await send(source, owner.headers)).json()).toEqual({
		...result,
		status: "unchanged",
	});
	expect((await send({ ...source, messages: [] }, owner.headers)).status).toBe(409);
	const status = await readStatus();
	expect(status.headers.get("cache-control")).toBe("private, no-store");
	expect(await status.json()).toEqual({
		history: { sha256: result.sha256, messages: 1, folders: 1, attachments: 1 },
	});
	const archive = await mail.fetch(
		`${origin}/${slug}/mailboxes/${target.mailboxId}/history?message=old-1`,
		{ headers: member.headers },
	);
	expect(archive.status).toBe(200);
	expect(await archive.text()).toContain("Recovered plaintext fixture");
	const downloaded = await mail.fetch(filePath(), { headers: member.headers });
	expect(downloaded.status).toBe(200);
	expect(downloaded.headers.get("content-disposition")).toContain("attachment");
	expect(downloaded.headers.get("cache-control")).toBe("private, no-store");
	expect(await downloaded.text()).toBe(file);
	expect((await mail.fetch(filePath(), { headers: outsider.headers })).status).toBe(404);
	expect(
		(
			await mail.fetch(filePath(), {
				headers: { ...member.headers, authorization: "Bearer gwm_synthetic" },
			})
		).status,
	).toBe(404);
	const prefix = `${target.workspaceId}/${target.mailboxId}/history/`;
	const stored = (await mail.bucket.list({ prefix })).objects[0];
	if (!stored) throw new Error("Missing archive object");
	const bytes = await (await mail.bucket.get(stored.key))?.arrayBuffer();
	expect(bytes?.byteLength).toBeGreaterThan(0);
	expect(new TextDecoder().decode(bytes)).not.toContain("Recovered plaintext fixture");
	expect((await mail.emails()).length).toBe(sentBefore);
});

it("says so when the only thing under the previous key is an archive that doesn't open", async () => {
	const { current } = await secretsKeys({ SECRETS_KEY: PREVIOUS });
	const sql = await mail.mailboxStorage(target.mailboxId);
	// Sealed under the previous key by name, which doesn't open it.
	await sql.exec(
		"UPDATE history_pointer SET seal = ? WHERE state = 'active'",
		`v2.${current?.id}.${randomBytes(16).toString("base64")}`,
	);
	const refused = () =>
		mail.logs.filter((log) => log.message.includes("archived mail could not be resealed")).length;
	const noted = () =>
		mail.db
			.prepare("SELECT step FROM alarm_failure WHERE object = ?")
			.bind(`mailbox:${target.mailboxId}`)
			.all<{ step: string }>();
	// Each daily run has the mailbox's alarm try the archive again.
	for (let night = 1; night <= 3; night++) {
		expect((await noted()).results).toEqual([]);
		await mail.runScheduled();
		const row = await mail.db
			.prepare("SELECT failed_steps AS steps FROM job_run WHERE name = 'daily'")
			.first<{ steps: string }>();
		expect(JSON.parse(row?.steps ?? "[]")).toEqual(["reseal-mail"]);
		await expect.poll(refused, { timeout: 15_000 }).toBe(night);
	}
	await expect
		.poll(async () => (await noted()).results, { timeout: 5000 })
		.toEqual([{ step: "reseal" }]);
});
