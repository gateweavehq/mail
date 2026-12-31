import { afterEach, expect, it, vi } from "vitest";
import type { Database } from "../db";
import type { DomainRecords } from "../directory/dns";

vi.mock("cloudflare:workers", () => ({ env: {}, DurableObject: class {} }));
vi.mock("../directory", () => ({
	findAddress: async () => ({ mailboxId: "mailbox-1", workspaceId: "ws-1" }),
	domainHolders: async (_db: unknown, names: string[]) =>
		new Map(
			names.map((name) => [
				name,
				{ workspaceId: "ws-1", proof: "proof", receivesWith: "cloudflare" },
			]),
		),
	mailRoute: () => "cloudflare",
}));

import { goesDirectly } from "./direct";

afterEach(() => vi.restoreAllMocks());

const records: DomainRecords = { proof: ["proof"], mailHosts: ["route1.mx.cloudflare.net"] };

/** Whether a message inside one domain goes straight there. */
const asked = (domain: string, lookUp: () => Promise<DomainRecords>, now: Date) =>
	goesDirectly(
		{} as Database,
		lookUp,
		{ address: `support@${domain}`, mailboxId: "mailbox-1", workspaceId: "ws-1" },
		[`sales@${domain}`],
		now,
	);

it("asks DNS again when the first message's look never finished", async () => {
	const now = new Date();
	const lookUp = vi.fn(async () => records);
	// A cancelled request's promise never settles.
	lookUp.mockReturnValueOnce(new Promise<never>(() => {}));
	void asked("cancelled.test", lookUp, now);
	await vi.waitFor(() => expect(lookUp).toHaveBeenCalledTimes(1));

	expect(await asked("cancelled.test", lookUp, now)).toBe(true);
	expect(lookUp).toHaveBeenCalledTimes(2);
});

it("uses an answer for a minute, and never keeps a failed look", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const now = new Date();
	const lookUp = vi.fn(async () => records);
	lookUp.mockRejectedValueOnce(new Error("no answer"));
	expect(await asked("kept.test", lookUp, now)).toBe(false);
	expect(await asked("kept.test", lookUp, now)).toBe(true);
	expect(await asked("kept.test", lookUp, new Date(now.getTime() + 59_000))).toBe(true);
	expect(lookUp).toHaveBeenCalledTimes(2);
	expect(await asked("kept.test", lookUp, new Date(now.getTime() + 60_000))).toBe(true);
	expect(lookUp).toHaveBeenCalledTimes(3);
});
