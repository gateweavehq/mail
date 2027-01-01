import { describe, expect, it, vi } from "vitest";
import { mailboxLimit } from "../mailbox/durable-object";
import { allowSend } from "./index";

const env = vi.hoisted(() => ({ SEND_PER_DAY: "0" }));
vi.mock("cloudflare:workers", () => ({ env, DurableObject: class {} }));

describe("a limit set to 0", () => {
	it("sends nothing, with no time to wait", async () => {
		expect(await allowSend("workspace")).toEqual({ allowed: false, retryAfter: null });
	});

	it("holds nothing in a mailbox", () => {
		const limit = (value?: string) => mailboxLimit({ MAILBOX_BYTES: value } as Cloudflare.Env);
		expect(limit("0")).toBe(0);
		for (const unset of [undefined, "", " ", "-1", "lots"]) expect(limit(unset)).toBe(1024 ** 3);
	});
});
