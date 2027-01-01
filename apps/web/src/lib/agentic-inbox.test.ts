import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	HISTORY_LIMITS,
	ImportProblem,
	importMailbox,
	matchingMailbox,
	openArchive,
	projectMailbox,
} from "./agentic-inbox";
import type { Directory } from "./directory";

// The command line's own code: the page must open what it seals and build what it builds.
type Cli = {
	encryptArchive: (archive: unknown, publicPem: string) => unknown;
	projectMailbox: (
		mailbox: unknown,
		workspaceId: string,
		mailboxId: string,
	) => { body: unknown; sha256: string; counts: unknown };
};
const cli = (name: string) =>
	new URL(`../../../../scripts/agentic-inbox/${name}`, import.meta.url).href;
const envelopeModule = (await import(/* @vite-ignore */ cli("envelope.mjs"))) as Cli;
const destinationModule = (await import(/* @vite-ignore */ cli("destination.mjs"))) as Cli;

const keys = generateKeyPairSync("rsa", {
	modulusLength: 3072,
	publicKeyEncoding: { type: "spki", format: "pem" },
	privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function makeMailbox(email: string, messages = 1) {
	const bytes = Buffer.from("made-up file");
	return {
		id: `source-${email}`,
		email,
		folders: [
			{ id: "inbox", name: "Inbox", messageCount: messages },
			{ id: "archive", name: "Arşiv", messageCount: 0 },
		],
		records: Array.from({ length: messages }, (_, i) => {
			const list = {
				id: `m${i}`,
				folder_id: "inbox",
				subject: `Made-up subject ${i} “quoted” 🙂`,
				sender: "sender@example.test",
				recipient: email,
				cc: null,
				bcc: null,
				date: "2026-12-01T10:00:00.000Z",
				read: i % 2 === 0,
				starred: false,
				thread_id: null,
				snippet: "made-up",
			};
			return {
				list,
				detail: {
					...list,
					body: "<p>Made-up body</p>",
					in_reply_to: null,
					email_references: null,
					message_id: `<m${i}@example.test>`,
					raw_headers: null,
					attachments: [
						{
							id: `a${i}`,
							email_id: list.id,
							filename: "made-up.txt",
							mimetype: "text/plain",
							// A declared size that differs from the bytes, as the source sometimes has.
							size: i === 0 ? 99 : bytes.length,
							actual_size: bytes.length,
							content_id: null,
							disposition: "attachment",
							sha256: createHash("sha256").update(bytes).digest("hex"),
							base64: bytes.toString("base64"),
						},
					],
				},
			};
		}),
	};
}

const archive = {
	format: "gateweave-agentic-inbox-source",
	version: 1,
	upstream: "cloudflare/agentic-inbox@48039bb6785af34e592c2966f87cde2b255c4c80",
	mailboxes: [makeMailbox("one@example.test", 3), makeMailbox("two@example.test")],
};
const sealed = JSON.stringify(envelopeModule.encryptArchive(archive, keys.publicKey));

describe("openArchive", () => {
	it("opens an archive the command line sealed", async () => {
		const opened = await openArchive(sealed, keys.privateKey);
		expect(opened.mailboxes.map((m) => m.email)).toEqual(["one@example.test", "two@example.test"]);
	});

	it("refuses another key, a changed archive and the older key form", async () => {
		const other = generateKeyPairSync("rsa", {
			modulusLength: 3072,
			privateKeyEncoding: { type: "pkcs8", format: "pem" },
			publicKeyEncoding: { type: "spki", format: "pem" },
		});
		await expect(openArchive(sealed, other.privateKey)).rejects.toMatchObject({
			code: "DECRYPT_FAILED",
		});
		const envelope = JSON.parse(sealed);
		const flipped = Buffer.from(envelope.ciphertext, "base64");
		flipped[0] = (flipped[0] ?? 0) ^ 1;
		await expect(
			openArchive(
				JSON.stringify({ ...envelope, ciphertext: flipped.toString("base64") }),
				keys.privateKey,
			),
		).rejects.toMatchObject({ code: "DECRYPT_FAILED" });
		const pkcs1 = generateKeyPairSync("rsa", {
			modulusLength: 3072,
			privateKeyEncoding: { type: "pkcs1", format: "pem" },
			publicKeyEncoding: { type: "spki", format: "pem" },
		});
		await expect(openArchive(sealed, pkcs1.privateKey)).rejects.toMatchObject({
			code: "KEY_PKCS1",
		});
		await expect(openArchive("not json", keys.privateKey)).rejects.toBeInstanceOf(ImportProblem);
	});
});

describe("projectMailbox", () => {
	it("builds the command line's body byte for byte, so both give the same SHA-256", async () => {
		const opened = await openArchive(sealed, keys.privateKey);
		for (const [index, mailbox] of opened.mailboxes.entries()) {
			const page = await projectMailbox(mailbox, "workspace", `dest${index}`);
			const cli = destinationModule.projectMailbox(
				archive.mailboxes[index],
				"workspace",
				`dest${index}`,
			);
			if (!page.ok) throw new Error("expected a projection");
			expect(page.body).toBe(JSON.stringify(cli.body));
			expect(page.sha256).toBe(cli.sha256);
			expect(page.counts).toEqual(cli.counts);
		}
	});

	it("names each limit a mailbox is over, and builds no body for it", async () => {
		const big = makeMailbox("big@example.test", HISTORY_LIMITS.messages + 1);
		const result = await projectMailbox(
			big as unknown as Parameters<typeof projectMailbox>[0],
			"w",
			"m",
		);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.over).toContain("messages");
			expect(result.over).not.toContain("folders");
			expect(result.counts.messages).toBe(501);
		}
	});
});

function directory(overrides: Partial<Directory> = {}): Directory {
	return {
		domains: [{ id: "d", name: "example.test", verifiedAt: 1 }],
		mailboxes: [
			{ id: "box-one", name: "one", addresses: [] },
			{ id: "box-team", name: "team", addresses: [] },
		],
		...overrides,
	} as Directory;
}

describe("matchingMailbox", () => {
	it("picks the mailbox that holds the address, else the one named like it", () => {
		expect(matchingMailbox(directory(), "One@Example.test")).toBe("box-one");
		const held = directory({
			mailboxes: [
				{ id: "box-one", name: "one", addresses: [] },
				{
					id: "box-team",
					name: "team",
					addresses: [
						{
							id: "a",
							address: "one@example.test",
							expiresAt: null,
							domainProved: true,
							madeBy: null,
						},
					],
				},
			] as Directory["mailboxes"],
		});
		expect(matchingMailbox(held, "one@example.test")).toBe("box-team");
	});

	it("picks nothing the server would refuse", () => {
		// Not proved yet.
		expect(
			matchingMailbox(
				directory({ domains: [{ id: "d", name: "example.test", verifiedAt: null }] } as never),
				"one@example.test",
			),
		).toBeNull();
		// No mailbox of that name.
		expect(matchingMailbox(directory(), "nobody@example.test")).toBeNull();
		// An agent's address.
		const agents = directory({
			mailboxes: [
				{
					id: "box-one",
					name: "one",
					addresses: [
						{
							id: "a",
							address: "one@example.test",
							expiresAt: null,
							domainProved: true,
							madeBy: "agent",
						},
					],
				},
			] as Directory["mailboxes"],
		});
		expect(matchingMailbox(agents, "one@example.test")).toBeNull();
	});
});

describe("importMailbox", () => {
	function server(initial: { sha256: string; counts: Record<string, number> } | null) {
		let stored = initial;
		const posts: { expected: string | null }[] = [];
		const request = (async (_path: string, init?: RequestInit) => {
			if (init?.method === "POST") {
				const expected = new Headers(init.headers).get("x-mail-history-expected");
				posts.push({ expected });
				const body = String(init.body);
				const sha256 = createHash("sha256").update(body).digest("hex");
				const parsed = JSON.parse(body);
				stored = {
					sha256,
					counts: {
						messages: parsed.messages.length,
						folders: parsed.folders.length,
						attachments: parsed.messages.reduce(
							(n: number, m: { attachments: unknown[] }) => n + m.attachments.length,
							0,
						),
					},
				};
				return Response.json({ status: "published", sha256 });
			}
			return Response.json({ history: stored && { sha256: stored.sha256, ...stored.counts } });
		}) as typeof fetch;
		return { request, posts };
	}

	it("writes once, and a second run only reads back", async () => {
		const opened = await openArchive(sealed, keys.privateKey);
		const [first] = opened.mailboxes;
		if (!first) throw new Error("mailbox");
		const projection = await projectMailbox(first, "w", "m");
		if (!projection.ok) throw new Error("projection");
		const { request, posts } = server(null);
		expect(await importMailbox("team", "m", projection, null, request)).toBe("written");
		expect(posts).toEqual([{ expected: "none" }]);
		const seen = {
			sha256: projection.sha256,
			...projection.counts,
		};
		expect(await importMailbox("team", "m", projection, seen, request)).toBe("matched");
		expect(posts).toHaveLength(1);
	});

	it("sends the history it was shown, and stops on a conflict", async () => {
		const opened = await openArchive(sealed, keys.privateKey);
		const [first] = opened.mailboxes;
		if (!first) throw new Error("mailbox");
		const projection = await projectMailbox(first, "w", "m");
		if (!projection.ok) throw new Error("projection");
		const shown = { sha256: "a".repeat(64), messages: 1, folders: 1, attachments: 0 };
		const conflicting = (async (_path: string, init?: RequestInit) => {
			expect(new Headers(init?.headers).get("x-mail-history-expected")).toBe("a".repeat(64));
			return Response.json({ status: "conflict" }, { status: 409 });
		}) as typeof fetch;
		await expect(importMailbox("team", "m", projection, shown, conflicting)).rejects.toThrow(
			"conflict",
		);
	});
});

describe("a history the server won't take", () => {
	it("is refused in the server's words, and not as a changed history", async () => {
		const opened = await openArchive(sealed, keys.privateKey);
		const [first] = opened.mailboxes;
		if (!first) throw new Error("mailbox");
		const projection = await projectMailbox(first, "w", "m");
		if (!projection.ok) throw new Error("projection");
		const refusing = (async () =>
			Response.json(
				{ error: "Source address does not match the target mailbox" },
				{ status: 409 },
			)) as typeof fetch;
		await expect(importMailbox("team", "m", projection, null, refusing)).rejects.toThrow(
			"Source address does not match the target mailbox",
		);
	});
});
