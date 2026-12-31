import { afterEach, expect, it, vi } from "vitest";
import { secretsKeys } from "./secrets-key";

afterEach(() => vi.restoreAllMocks());

const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

it("gives the next request its keys when the one that first made them never finished", async () => {
	const settings = { SECRETS_KEY: newKey(), SECRETS_KEY_PREVIOUS: newKey() };
	const importKey = vi.spyOn(crypto.subtle, "importKey");
	// A cancelled request's promises never settle: one for each of the two keys.
	importKey.mockReturnValueOnce(new Promise<never>(() => {}));
	importKey.mockReturnValueOnce(new Promise<never>(() => {}));
	void secretsKeys(settings);

	const keys = await secretsKeys(settings);
	expect(keys.current?.id).toMatch(/^[\w-]{11}$/);
	expect(keys.previous?.id).toMatch(/^[\w-]{11}$/);

	// The finished keys are kept.
	const made = importKey.mock.calls.length;
	expect((await secretsKeys(settings)).current).toBe(keys.current);
	expect(importKey).toHaveBeenCalledTimes(made);
});

it("makes a key again after a failed try", async () => {
	const settings = { SECRETS_KEY: newKey() };
	vi.spyOn(crypto.subtle, "importKey").mockRejectedValueOnce(new Error("no key"));
	await expect(secretsKeys(settings)).rejects.toThrow("no key");
	expect((await secretsKeys(settings)).current).not.toBeNull();
});
