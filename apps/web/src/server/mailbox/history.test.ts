import { describe, expect, it, vi } from "vitest";
import {
	type HistoryBundle,
	type HistoryRef,
	MAX_HISTORY_BYTES,
	readHistory,
	writeHistory,
} from "./history";
import type { RawRef } from "./sealed";

const place = { workspaceId: "workspace_1", mailboxId: "mailbox_1" };
const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
	Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");

async function fixture(): Promise<HistoryBundle> {
	return {
		version: 1,
		target: { ...place },
		source: { system: "cloudflare-agentic-inbox", address: "archive@example.test" },
		folders: [{ id: "inbox", name: "Inbox" }],
		messages: [
			{
				id: "legacy-1",
				folder_id: "inbox",
				subject: "Trip <offer>",
				sender: "opaque from",
				recipient: "opaque to",
				cc: null,
				bcc: "hidden",
				date: "unparsed date",
				read: true,
				starred: false,
				body: "Original body\nwith spacing",
				in_reply_to: "<earlier>",
				email_references: "<one> <two>",
				thread_id: "thread",
				message_id: "<original>",
				raw_headers: "X-Original: yes\r\n",
				attachments: [
					{
						id: "file-1",
						filename: "empty.txt",
						mimetype: "text/plain",
						size: 0,
						content_id: null,
						disposition: "inline",
						sha256: await sha256(new Uint8Array()),
						bytesBase64: "",
					},
				],
			},
		],
	};
}

function first(input: HistoryBundle): HistoryBundle["messages"][number] {
	const message = input.messages[0];
	if (!message) throw new Error("fixture has no message");
	return message;
}

function firstFile(input: HistoryBundle): HistoryBundle["messages"][number]["attachments"][number] {
	const file = first(input).attachments[0];
	if (!file) throw new Error("fixture has no file");
	return file;
}

function fake() {
	const objects = new Map<string, Uint8Array<ArrayBuffer>>();
	const put = vi.fn(async (ref: RawRef, data: string | ReadableStream<Uint8Array>) => {
		if (typeof data !== "string") throw new Error("expected canonical text");
		objects.set(ref.object, new TextEncoder().encode(data));
	});
	const bytes = vi.fn(async (ref: RawRef) => objects.get(ref.object) ?? null);
	const newSeal = vi.fn(async () => "v2.test.salt");
	const raw = { put, bytes, newSeal };
	const reserve = vi.fn((_ref: HistoryRef): void => {});
	const write = (input: unknown) =>
		writeHistory(raw, place, new TextEncoder().encode(JSON.stringify(input)), reserve);
	return { raw, objects, put, bytes, newSeal, reserve, write };
}

describe("bounded sealed history", () => {
	it("round trips exact nullable, opaque and attachment metadata with a versioned scoped ref", async () => {
		const f = fake();
		const input = await fixture();
		const ref = await f.write(input);
		expect(ref.object).toMatch(/^workspace_1\/mailbox_1\/history\/v1-[0-9a-f-]{36}\.json$/);
		expect(ref.seal).toBe("v2.test.salt");
		expect(ref.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(f.reserve).toHaveBeenCalledWith(ref);
		expect(f.reserve).toHaveBeenCalledBefore(f.put);
		expect(await readHistory(f.raw, place, ref)).toEqual(input);
		const second = await f.write(input);
		expect(second.object).not.toBe(ref.object);
		expect(f.objects.size).toBe(2);
	});

	it("rejects a foreign target before writing, and a foreign ref before reading", async () => {
		const f = fake();
		const input = await fixture();
		input.target.mailboxId = "other";
		await expect(f.write(input)).rejects.toThrow("Invalid history snapshot");
		expect(f.put).not.toHaveBeenCalled();
		input.target.mailboxId = place.mailboxId;
		const ref = await f.write(input);
		f.bytes.mockClear();
		await expect(readHistory(f.raw, { ...place, mailboxId: "other" }, ref)).rejects.toThrow();
		expect(f.bytes).not.toHaveBeenCalled();
	});

	it("does not write without a usable seal", async () => {
		const f = fake();
		f.newSeal.mockResolvedValueOnce("");
		await expect(f.write(await fixture())).rejects.toThrow();
		expect(f.reserve).not.toHaveBeenCalled();
		expect(f.put).not.toHaveBeenCalled();
	});

	it("does not write when the candidate could not be recorded", async () => {
		const f = fake();
		f.reserve.mockImplementationOnce(() => {
			throw new Error("could not reserve");
		});
		await expect(f.write(await fixture())).rejects.toThrow("could not reserve");
		expect(f.put).not.toHaveBeenCalled();
	});

	it("checks the aggregate byte limit before processing an import", async () => {
		const f = fake();
		await expect(
			writeHistory(f.raw, place, new Uint8Array(MAX_HISTORY_BYTES + 1), f.reserve),
		).rejects.toThrow("Invalid history snapshot");
		expect(f.newSeal).not.toHaveBeenCalled();
		expect(f.reserve).not.toHaveBeenCalled();
		expect(f.put).not.toHaveBeenCalled();
	});

	it("bounds structural and record counts independently of the byte ceiling", async () => {
		const f = fake();
		const input = await fixture();
		const clone = structuredClone(first(input));
		input.messages = Array.from({ length: 501 }, (_, index) => ({ ...clone, id: `m-${index}` }));
		await expect(f.write(input)).rejects.toThrow("Invalid history snapshot");
		const dense = new TextEncoder().encode(`{"folders":[${"[],".repeat(60_001)}[]]}`);
		await expect(writeHistory(f.raw, place, dense, f.reserve)).rejects.toThrow(
			"Invalid history snapshot",
		);
		expect(f.reserve).not.toHaveBeenCalled();
	});

	it("accepts a canonical attachment several MiB in size", async () => {
		const f = fake();
		const input = await fixture();
		const file = firstFile(input);
		file.size = 4 * 1024 * 1024;
		file.bytesBase64 = btoa("\0".repeat(file.size));
		file.sha256 = await sha256(new Uint8Array(file.size));
		const ref = await f.write(input);
		expect((await readHistory(f.raw, place, ref))?.messages[0]?.attachments[0]?.sha256).toBe(
			file.sha256,
		);
	});

	it("refuses drafts even if their messages are otherwise valid", async () => {
		for (const folder of [
			{ id: " DrAfT ", name: "Other" },
			{ id: "other", name: " Drafts " },
		]) {
			const f = fake();
			const input = await fixture();
			input.folders.push(folder);
			await expect(f.write(input)).rejects.toThrow();
			expect(f.put).not.toHaveBeenCalled();
		}
	});

	it("rejects orphans, duplicate ids, bad attachment size and hash without writing", async () => {
		const changes: Array<(input: HistoryBundle) => void> = [
			(input) => {
				first(input).folder_id = "missing";
			},
			(input) => {
				input.folders.push({ id: "inbox", name: "Copy" });
			},
			(input) => {
				input.messages.push(structuredClone(first(input)));
			},
			(input) => {
				first(input).attachments.push(structuredClone(firstFile(input)));
			},
			(input) => {
				firstFile(input).size = 1;
			},
			(input) => {
				firstFile(input).sha256 = "0".repeat(64);
			},
			(input) => {
				firstFile(input).bytesBase64 = "AA";
			},
		];
		for (const change of changes) {
			const f = fake();
			const input = await fixture();
			change(input);
			await expect(f.write(input)).rejects.toThrow();
			expect(f.put).not.toHaveBeenCalled();
		}
	});

	it("never returns a ref when the sealed readback is missing or damaged", async () => {
		const f = fake();
		f.bytes.mockResolvedValueOnce(null);
		await expect(f.write(await fixture())).rejects.toThrow();
		const g = fake();
		g.bytes.mockResolvedValueOnce(new TextEncoder().encode("bad"));
		await expect(g.write(await fixture())).rejects.toThrow();
	});

	it("rejects tampered or oversized refs before a read, and a swapped embedded target", async () => {
		const f = fake();
		const ref = await f.write(await fixture());
		f.bytes.mockClear();
		await expect(
			readHistory(f.raw, place, { ...ref, size: 8 * 1024 * 1024 + 1 }),
		).rejects.toThrow();
		await expect(
			readHistory(f.raw, place, {
				...ref,
				object: `${place.workspaceId}/${place.mailboxId}/history/../other.json`,
			}),
		).rejects.toThrow();
		expect(f.bytes).not.toHaveBeenCalled();
		const swapped = await fixture();
		swapped.target.workspaceId = "another";
		const changed = new TextEncoder().encode(JSON.stringify(swapped));
		f.objects.set(ref.object, changed);
		await expect(
			readHistory(f.raw, place, { ...ref, size: changed.length, sha256: await sha256(changed) }),
		).rejects.toThrow();
	});

	it("refuses bytes outside the format and, on import, unknown fields", async () => {
		const f = fake();
		const input = await fixture();
		const ref = await f.write(input);
		const changed = new TextEncoder().encode(`\uFEFF${JSON.stringify(input)}`);
		f.objects.set(ref.object, changed);
		await expect(
			readHistory(f.raw, place, { ...ref, size: changed.length, sha256: await sha256(changed) }),
		).rejects.toThrow("Invalid history snapshot");
		await expect(f.write({ ...input, extra: true })).rejects.toThrow();
	});

	it("reads a stored snapshot another release wrote: its hash is the proof, not its byte layout (WEB-366)", async () => {
		const f = fake();
		const input = await fixture();
		const ref = await f.write(input);
		const message = first(input);
		for (const stored of [
			// Fields in another order, as a reordered schema writes them.
			{ ...input, messages: [Object.fromEntries(Object.entries(message).reverse())] },
			// A field a later release added, at the top and inside a message.
			{ ...input, note: "added later", messages: [{ ...message, label: "added later" }] },
			// Spacing another serializer chose.
			JSON.stringify(input, null, 2),
		]) {
			const changed = new TextEncoder().encode(
				typeof stored === "string" ? stored : JSON.stringify(stored),
			);
			f.objects.set(ref.object, changed);
			expect(
				await readHistory(f.raw, place, {
					...ref,
					size: changed.length,
					sha256: await sha256(changed),
				}),
			).toEqual(input);
		}
	});
});
