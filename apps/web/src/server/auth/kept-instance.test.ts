import { expect, it, vi } from "vitest";

const setups = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("cloudflare:workers", () => ({
	env: {},
	waitUntil: () => {},
	DurableObject: class {},
	WorkerEntrypoint: class {},
}));
vi.mock("./config", async (original) => ({
	...(await original<typeof import("./config")>()),
	createAuth: vi.fn(() => ({ $context: setups.shift() })),
}));

import { createAuth } from "./config";
import { getAuth } from "./index";

it("keeps an instance only once its setup has finished", async () => {
	// A cancelled request's promise never settles, and another request's setup fails.
	setups.push(new Promise(() => {}), Promise.reject(new Error("no setup")), Promise.resolve());
	const cancelled = getAuth();
	const failed = getAuth();
	await expect(failed.$context).rejects.toThrow("no setup");

	const auth = getAuth();
	expect(auth).not.toBe(cancelled);
	expect(auth).not.toBe(failed);
	await auth.$context;
	expect(getAuth()).toBe(auth);
	expect(createAuth).toHaveBeenCalledTimes(3);
});
