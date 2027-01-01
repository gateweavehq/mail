import { describe, expect, it } from "vitest";
import { matches } from "./history-search";

// Imported history is searched as the index is: "isik" finds "Işık", "strasse" "Straße".
describe("searching imported history", () => {
	const message = (body: string) => ({ subject: "Sipariş", sender: "Ayşe", recipient: null, body });

	it("folds the letters accents don't cover, and ignores accents and case", () => {
		expect(matches(message("Merhaba Işık Hanım"), "isik")).toBe(true);
		expect(matches(message("Hauptstraße 5"), "hauptstrasse")).toBe(true);
		expect(matches(message("Spotkanie w Łodzi"), "lodzi")).toBe(true);
		expect(matches(message("İstanbul'a"), "istanbul")).toBe(true);
		expect(matches(message("Café Ørsted"), "cafe orsted")).toBe(true);
		expect(matches(message("Merhaba"), "isik")).toBe(false);
	});
});
