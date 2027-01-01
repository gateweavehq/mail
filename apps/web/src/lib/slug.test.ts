import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { slugProblem } from "./slug";

/** The first segment of each page's path, from its file's name, which is what names its route. */
function pagePaths(): string[] {
	return readdirSync(resolve(import.meta.dirname, "../routes"))
		.filter((file) => !/^(?:__root|index|\$)/.test(file))
		.map((file) => file.split(".")[0] ?? "");
}

describe("slugProblem", () => {
	it("keeps workspaces off every path the app answers itself", () => {
		const paths = pagePaths();
		expect(paths).toContain("login");
		expect(paths).toContain("settings");
		for (const path of paths) {
			expect(slugProblem(path), `a workspace at /${path}`).not.toBeNull();
		}
	});
});

describe("slugify and initials", () => {
	it("keeps the letters of Turkish, Vietnamese, German and Nordic names", async () => {
		const { slugify } = await import("./slug");
		expect(slugify("Işık Yazılım")).toBe("isik-yazilim");
		expect(slugify("Đặng Văn")).toBe("dang-van");
		expect(slugify("Straße")).toBe("strasse");
		expect(slugify("\u01fern")).toBe("orn");
		expect(slugify("Søren Łukasz Æther Œuvre Þór")).toBe("soren-lukasz-aether-oeuvre-thor");
		expect(slugify("東京")).toBe("");
	});

	it("takes a whole first character, not half an emoji", async () => {
		const { firstCharacter } = await import("./slug");
		expect(firstCharacter("🚀 Team")).toBe("🚀");
		expect(firstCharacter("")).toBe("");
	});
});
