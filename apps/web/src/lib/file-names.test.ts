import { describe, expect, it } from "vitest";
import { fileName } from "./file-names";

describe("a name over 200 characters", () => {
	it("is cut before its extension", () => {
		const name = `${"Yıllık gelir tablosu ".repeat(12)}2026.pdf`;
		const saved = fileName(name);
		expect(saved.endsWith(".pdf")).toBe(true);
		expect(Array.from(saved).length).toBeLessThanOrEqual(200);
		expect(saved.startsWith("Yıllık gelir tablosu")).toBe(true);
	});

	it("is cut at the end where it has none", () => {
		expect(fileName("a".repeat(250))).toBe("a".repeat(200));
		expect(fileName(`Notes. ${"b".repeat(250)}`)).toHaveLength(200);
	});
});
