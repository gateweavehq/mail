import { beforeEach, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("cloudflare:workers", () => ({
	waitUntil: (work: Promise<unknown>) => void kept.push(work),
}));

import { finishAnswer } from "./finish-answer";

beforeEach(() => {
	kept.length = 0;
});

it("hands a pending answer to the runtime and returns it unchanged", async () => {
	const { promise, resolve } = Promise.withResolvers<Response>();
	const answer = finishAnswer(promise);
	expect(kept).toHaveLength(1);
	const response = new Response("page");
	resolve(response);
	expect(await answer).toBe(response);
	await expect(kept[0]).resolves.toBeUndefined();
});

it("leaves a failed answer to the caller alone", async () => {
	const answer = finishAnswer(Promise.reject(new Error("no page")));
	await expect(answer).rejects.toThrow("no page");
	await expect(kept[0]).resolves.toBeUndefined();
});
