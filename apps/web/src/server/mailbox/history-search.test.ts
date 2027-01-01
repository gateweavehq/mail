import { describe, expect, it } from "vitest";
import { matches } from "./history-search";

// Imported history is searched as the index is: "isik" finds "Işık", "strasse" "Straße".
describe("searching imported history", () => {
	const message = (body: string) => ({ subject: "Sipariş", sender: "Ayşe", recipient: null, body });

	it("folds the letters accents don't cover, and ignores accents and case", async () => {
		expect(await matches(message("Merhaba Işık Hanım"), "isik")).toBe(true);
		expect(await matches(message("Hauptstraße 5"), "hauptstrasse")).toBe(true);
		expect(await matches(message("Spotkanie w Łodzi"), "lodzi")).toBe(true);
		expect(await matches(message("İstanbul'a"), "istanbul")).toBe(true);
		expect(await matches(message("Café Ørsted"), "cafe orsted")).toBe(true);
		expect(await matches(message("Merhaba"), "isik")).toBe(false);
	});

	it("reads the text of an HTML body, not its markup", async () => {
		const html = message(
			'<div style="color:red">in<b>voi</b>ce &Ccedil;i&ccedil;ek, \u0e02\u0e2d<i>\u0e1a</i>\u0e04\u0e38\u0e13 &#37038;&#20214;</div>',
		);
		expect(await matches(html, "invoice")).toBe(true);
		expect(await matches(html, "cicek")).toBe(true);
		expect(await matches(html, "ขอบคุณ")).toBe(true);
		expect(await matches(html, "邮件")).toBe(true);
		expect(await matches(html, "div")).toBe(false);
		expect(await matches(html, "style")).toBe(false);
	});

	it("wants every word, in any order and any field", async () => {
		const found = {
			...message("Fatura ektedir. ขอบคุณ 邮件"),
			subject: "2024 Çiçek",
			cc: "muhasebe@example.com",
			bcc: "arsiv@example.org",
			attachments: [{ filename: "dekont-mart.pdf" }],
		};
		expect(await matches(found, "fatura 2024")).toBe(true);
		expect(await matches(found, "  邮件   ขอบคุณ cicek ")).toBe(true);
		expect(await matches(found, "muhasebe@example.com")).toBe(true);
		expect(await matches(found, "arsiv dekont")).toBe(true);
		expect(await matches(found, "fatura 2023")).toBe(false);
	});
});
