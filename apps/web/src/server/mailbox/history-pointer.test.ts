import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
	activeHistory,
	assertHistoryPlace,
	cleanHistory,
	historyBundle,
	historyDue,
	historyInfo,
	historyKeyStatus,
	inspectHistoryKeys,
	publishHistory,
	rekeyHistory,
} from "./history-pointer";
import { migrate } from "./schema";
import { RawMail, type RawRef } from "./sealed";
import { nodeStorage } from "./testing";

const place = { workspaceId: "workspace", mailboxId: "mailbox" };
const bundle = {
	version: 1,
	target: place,
	source: { system: "cloudflare-agentic-inbox", address: "a@example.test" },
	folders: [{ id: "inbox", name: "Inbox" }],
	messages: [],
};
const encode = (input: unknown) => new TextEncoder().encode(JSON.stringify(input));

function setup() {
	const { db, storage } = nodeStorage();
	migrate(storage);
	const objects = new Map<string, Uint8Array<ArrayBuffer>>();
	let key = "old";
	const raw = {
		newSeal: async () => `v2.${key}.salt`,
		put: async (ref: RawRef, data: string) => {
			objects.set(ref.object, new TextEncoder().encode(data));
		},
		bytes: async (ref: RawRef) => objects.get(ref.object) ?? null,
	} as unknown as RawMail;
	const present = vi.fn(async () => {});
	const writes = { inFlight: new Set<string>(), schedule: vi.fn(async (_at: number) => {}) };
	const publish = (input: unknown, expected: string | null) =>
		publishHistory(storage, raw, place, encode(input), expected, present, writes);
	return {
		db,
		storage,
		objects,
		raw,
		present,
		writes,
		publish,
		setKey: (next: string) => {
			key = next;
		},
	};
}

describe("history pointer", () => {
	it("rejects mismatched object, bound workspace and legacy sent workspace without binding", () => {
		const f = setup();
		expect(() => assertHistoryPlace(f.storage, "other", place)).toThrow(
			"Mailbox identity mismatch",
		);
		assertHistoryPlace(f.storage, place.mailboxId, place);
		expect(f.db.prepare("SELECT count(*) AS n FROM place").get()).toEqual({ n: 0 });
		f.db
			.prepare("INSERT INTO place (only, workspace_id, mailbox_id) VALUES (1, 'other', 'mailbox')")
			.run();
		expect(() => assertHistoryPlace(f.storage, place.mailboxId, place)).toThrow(
			"Mailbox identity mismatch",
		);
		f.db.prepare("DELETE FROM place").run();
		f.db
			.prepare(`INSERT INTO message (id, state, delivery_key, object, size, arrived_at, envelope_from, envelope_to)
			VALUES ('m', 'stored', 'k', 'other/mailbox/m.eml', 1, 1, 'a@x', 'b@y')`)
			.run();
		f.db
			.prepare(`INSERT INTO outgoing (message, state, request, attempts, attempted_at, draft, workspace_id)
			VALUES ('m', 'sent', '{}', 0, 1, 'd', 'other')`)
			.run();
		expect(() => assertHistoryPlace(f.storage, place.mailboxId, place)).toThrow(
			"Mailbox identity mismatch",
		);
	});
	it("publishes and reads a sealed bundle through RawMail and an R2 shaped bucket", async () => {
		class FixedLength extends TransformStream<Uint8Array, Uint8Array> {
			constructor(size: number) {
				let seen = 0;
				super({
					transform(chunk, controller) {
						seen += chunk.length;
						controller.enqueue(chunk);
					},
					flush() {
						if (seen !== size) throw new Error("Wrong size");
					},
				});
			}
		}
		(globalThis as { FixedLengthStream?: unknown }).FixedLengthStream ??= FixedLength;
		const f = setup();
		const objects = new Map<string, Uint8Array>();
		const bucket = {
			async put(name: string, value: ReadableStream<Uint8Array> | string) {
				objects.set(name, new Uint8Array(await new Response(value).arrayBuffer()));
			},
			async get(name: string) {
				const bytes = objects.get(name);
				return bytes
					? { size: bytes.length, body: new Blob([new Uint8Array(bytes)]).stream() }
					: null;
			},
		} as unknown as R2Bucket;
		const raw = new RawMail(bucket, { SECRETS_KEY: randomBytes(32).toString("base64") });
		await publishHistory(f.storage, raw, place, encode(bundle), null, f.present, f.writes);
		const stored = objects.get(activeHistory(f.storage)?.object ?? "");
		expect(stored).toBeDefined();
		expect(new TextDecoder().decode(stored)).not.toContain("cloudflare-agentic-inbox");
		expect(await historyBundle(f.storage, raw, place)).toEqual(bundle);
	});
	it("keeps empty mailboxes empty and publishes without native mail side effects", async () => {
		const f = setup();
		expect(await historyBundle(f.storage, f.raw, place)).toBeNull();
		expect(await historyInfo(f.storage, f.raw, place)).toBeNull();
		const first = await f.publish(bundle, null);
		expect(first.status).toBe("published");
		expect(await historyInfo(f.storage, f.raw, place)).toEqual({
			sha256: first.sha256,
			messages: 0,
			folders: 1,
			attachments: 0,
		});
		for (const table of ["message", "outgoing", "event", "delivery"])
			expect((f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
	});

	it("accepts exact replay and rejects stale replacements without changing the live ref", async () => {
		const f = setup();
		const first = await f.publish(bundle, null);
		const object = activeHistory(f.storage)?.object;
		expect(await f.publish(bundle, null)).toEqual({ status: "unchanged", sha256: first.sha256 });
		const replacement = { ...bundle, folders: [{ id: "inbox", name: "Other" }] };
		expect(await f.publish(replacement, null)).toEqual({
			status: "conflict",
			sha256: first.sha256,
		});
		expect(activeHistory(f.storage)?.object).toBe(object);
		const second = await f.publish(replacement, first.sha256);
		expect(second.status).toBe("published");
		expect(await historyBundle(f.storage, f.raw, place)).toEqual(replacement);
		expect(f.objects.has(object ?? "")).toBe(true);
	});

	it("allows only one of two concurrent initial candidates to become active", async () => {
		const f = setup();
		const other = { ...bundle, folders: [{ id: "inbox", name: "Changed" }] };
		const [one, two] = await Promise.all([f.publish(bundle, null), f.publish(other, null)]);
		expect([one.status, two.status].sort()).toEqual(["conflict", "published"]);
		expect(activeHistory(f.storage)?.sha256).toBe((one.status === "published" ? one : two).sha256);
	});

	it("does not promote a candidate eligible for cleanup over the active ref", async () => {
		const f = setup();
		const first = await f.publish(bundle, null);
		const put = f.raw.put.bind(f.raw);
		f.raw.put = async (ref, data) => {
			await put(ref, data);
			f.db.prepare("UPDATE history_pointer SET expires_at = 0 WHERE state = 'pending'").run();
		};
		const result = await f.publish({ ...bundle, folders: [] }, first.sha256);
		expect(result).toEqual({ status: "conflict", sha256: first.sha256 });
		await cleanHistory(
			f.storage,
			async (names) => {
				for (const name of names) f.objects.delete(name);
			},
			f.writes.inFlight,
		);
		expect(await historyBundle(f.storage, f.raw, place)).toEqual(bundle);
	});

	it("keeps a failed cleanup claim retired", async () => {
		const f = setup();
		await f.publish(bundle, null);
		const replacement = { ...bundle, folders: [] };
		expect((await f.publish(replacement, null)).status).toBe("conflict");
		f.db.prepare("UPDATE history_pointer SET expires_at = 0 WHERE state = 'pending'").run();
		await expect(
			cleanHistory(
				f.storage,
				async () => {
					throw new Error("storage unavailable");
				},
				f.writes.inFlight,
			),
		).rejects.toThrow("storage unavailable");
		expect(f.db.prepare("SELECT state FROM history_pointer WHERE expires_at = 0").get()).toEqual({
			state: "retired",
		});
		expect(await historyBundle(f.storage, f.raw, place)).toEqual(bundle);
	});

	it("arms cleanup before R2 and skips a pinned expired candidate until the storage call returns", async () => {
		const f = setup();
		const first = await f.publish(bundle, null);
		f.writes.schedule.mockClear();
		const started = Promise.withResolvers<string>();
		const finish = Promise.withResolvers<void>();
		const put = f.raw.put.bind(f.raw);
		f.raw.put = async (ref, data) => {
			started.resolve(ref.object);
			await finish.promise;
			await put(ref, data);
		};
		const publishing = f.publish({ ...bundle, folders: [] }, first.sha256);
		const candidate = await started.promise;
		try {
			expect(f.writes.schedule).toHaveBeenCalledOnce();
			expect(f.writes.inFlight.has(candidate)).toBe(true);
			const expiresAt = f.writes.schedule.mock.calls[0]?.[0];
			expect(historyDue(f.storage, f.writes.inFlight)).toBe(expiresAt);
			f.db.prepare("UPDATE history_pointer SET expires_at = 0 WHERE state = 'pending'").run();
			const remove = vi.fn(async (_objects: string[]) => {});
			await cleanHistory(f.storage, remove, f.writes.inFlight);
			expect(remove).not.toHaveBeenCalled();
			expect(
				f.db.prepare("SELECT state FROM history_pointer WHERE object = ?").get(candidate),
			).toEqual({ state: "pending" });
			expect(historyDue(f.storage, new Set())).toBe(0);
		} finally {
			finish.resolve();
		}
		expect((await publishing).status).toBe("conflict");
		expect(f.writes.inFlight.size).toBe(0);
		expect(historyDue(f.storage, f.writes.inFlight)).toBe(0);
		await cleanHistory(
			f.storage,
			async (names) => {
				for (const name of names) f.objects.delete(name);
			},
			f.writes.inFlight,
		);
		expect(f.objects.has(candidate)).toBe(false);
		expect(await historyBundle(f.storage, f.raw, place)).toEqual(bundle);
	});

	it("keeps a bounded retry for overdue pinned writes and honors earlier cleanup deadlines", () => {
		const f = setup();
		const now = 100_000;
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		try {
			const insert = f.db.prepare(
				"INSERT INTO history_pointer (object, size, seal, sha256, state, expires_at) VALUES (?, 1, 'seal', 'hash', 'pending', ?)",
			);
			const pins = new Set(["overdue", "future"]);
			insert.run("overdue", now);
			expect(historyDue(f.storage, pins)).toBe(now + 60_000);
			clock.mockReturnValue(now + 60_000);
			expect(historyDue(f.storage, pins)).toBe(now + 120_000);
			clock.mockReturnValue(now);

			insert.run("future", now + 30_000);
			expect(historyDue(f.storage, pins)).toBe(now + 30_000);
			insert.run("unpinned", now + 5_000);
			expect(historyDue(f.storage, pins)).toBe(now + 5_000);
			f.db
				.prepare("UPDATE history_pointer SET expires_at = ? WHERE object = 'unpinned'")
				.run(now - 1);
			expect(historyDue(f.storage, pins)).toBe(now - 1);
		} finally {
			clock.mockRestore();
		}
	});

	it("restores a cleanup claim after a late candidate write loses its original row", async () => {
		const f = setup();
		const first = await f.publish(bundle, null);
		const put = f.raw.put.bind(f.raw);
		f.raw.put = async (ref, data) => {
			f.db.prepare("DELETE FROM history_pointer WHERE object = ?").run(ref.object);
			await put(ref, data);
		};
		expect((await f.publish({ ...bundle, folders: [] }, first.sha256)).status).toBe("conflict");
		const retired = f.db
			.prepare("SELECT object FROM history_pointer WHERE state = 'retired'")
			.get() as { object: string };
		expect(f.objects.has(retired.object)).toBe(true);
	});

	it("keeps an old version after a failed write and cleans only expired nonactive refs", async () => {
		const f = setup();
		const first = await f.publish(bundle, null);
		const put = f.raw.put.bind(f.raw);
		f.raw.put = async () => {
			throw new Error("R2 unavailable");
		};
		await expect(f.publish({ ...bundle, folders: [] }, first.sha256)).rejects.toThrow(
			"R2 unavailable",
		);
		expect(activeHistory(f.storage)?.sha256).toBe(first.sha256);
		f.raw.put = put;
		f.present.mockImplementationOnce(async () => {}).mockRejectedValueOnce(new Error("removed"));
		await expect(f.publish({ ...bundle, folders: [] }, first.sha256)).rejects.toThrow("removed");
		expect(activeHistory(f.storage)?.sha256).toBe(first.sha256);
		await f.publish({ ...bundle, folders: [] }, first.sha256);
		const active = activeHistory(f.storage)?.object;
		f.db.prepare("UPDATE history_pointer SET expires_at = 0 WHERE state != 'active'").run();
		await cleanHistory(
			f.storage,
			async (names) => {
				for (const name of names) f.objects.delete(name);
			},
			f.writes.inFlight,
		);
		expect(f.objects.has(active ?? "")).toBe(true);
		expect(historyDue(f.storage, f.writes.inFlight)).toBeNull();
	});

	it("counts an old key until a validated copy switches and retains the original for grace", async () => {
		const f = setup();
		await f.publish(bundle, null);
		const old = activeHistory(f.storage)?.object;
		f.setKey("current");
		expect(historyKeyStatus(f.storage, "current", "old")).toEqual({ left: 1, unopened: 0 });
		expect(await rekeyHistory(f.storage, f.raw, place, "current", f.writes)).toBe("done");
		expect(historyKeyStatus(f.storage, "current", "old")).toEqual({ left: 0, unopened: 0 });
		expect(f.objects.has(old ?? "")).toBe(true);
		expect(await historyBundle(f.storage, f.raw, place)).toEqual(bundle);
	});

	it("keeps a mailbox in the retirement scan after a transient archived read failure", async () => {
		const f = setup();
		await f.publish(bundle, null);
		const before = f.raw.bytes.bind(f.raw);
		f.raw.bytes = async () => {
			throw new Error("storage unavailable");
		};
		expect(await inspectHistoryKeys(f.storage, f.raw, place, "current", "old")).toEqual({
			left: 1,
			unopened: 1,
		});
		f.raw.bytes = before;
		expect(await inspectHistoryKeys(f.storage, f.raw, place, "current", "old")).toEqual({
			left: 1,
			unopened: 0,
		});
	});
});
