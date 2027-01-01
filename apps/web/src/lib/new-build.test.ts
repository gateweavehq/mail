import { describe, expect, it, vi } from "vitest";
import { isMissingCode, reloadOncePerBuild } from "./new-build";

function memory() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
	};
}

describe("a page opened before a release", () => {
	it("knows a missing-code error in each browser's words", () => {
		expect(isMissingCode(new TypeError("Importing a module script failed."))).toBe(true);
		expect(
			isMissingCode(
				new TypeError("Failed to fetch dynamically imported module: https://x/assets/a.js"),
			),
		).toBe(true);
		expect(
			isMissingCode(
				new TypeError("error loading dynamically imported module: https://x/assets/a.js"),
			),
		).toBe(true);
		expect(isMissingCode(new Error("Mailbox not found"))).toBe(false);
	});

	it("loads itself new after the first release and again after the second, on Safari too", () => {
		const storage = memory();
		const reload = vi.fn();
		// First release: the page of build A reloads once.
		expect(reloadOncePerBuild("/assets/main-A.js", storage, reload)).toBe(true);
		// Build A again (the reload did not reach a new build): no loop.
		expect(reloadOncePerBuild("/assets/main-A.js", storage, reload)).toBe(false);
		// The tab now runs build B; the second release reloads it once more.
		expect(reloadOncePerBuild("/assets/main-B.js", storage, reload)).toBe(true);
		expect(reload).toHaveBeenCalledTimes(2);
	});

	it("does not reload when the tab's storage cannot be used", () => {
		const reload = vi.fn();
		const refusing = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {},
		};
		expect(reloadOncePerBuild("/assets/main-A.js", refusing, reload)).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});
});
