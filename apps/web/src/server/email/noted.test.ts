import { describe, expect, it, vi } from "vitest";
import { noted } from "./noted";

const notes: string[] = [];
vi.mock("../jobs", () => ({
	MAIL_SEND: "mail-send",
	ACCOUNT_MAIL_REFUSED: "account-mail-refused",
	noteTrouble: async (_db: unknown, object: string) =>
		void notes.push(object === "mail-send" ? "noted" : object),
	clearTrouble: async () => void notes.push("cleared"),
}));

const email = { to: "ada@example.org", subject: "s", text: "t", html: "h" };

/** What one send notes when Email Service refuses it with `code`. */
async function refused(code: string): Promise<string[]> {
	notes.length = 0;
	const error = Object.assign(new Error("refused"), { code });
	const mailer = noted({ send: () => Promise.reject(error) }, () => ({}) as never);
	await expect(mailer?.send(email)).rejects.toBe(error);
	return [...notes];
}

describe("noted", () => {
	it("notes a refusal of the server's mail, not one of a single address", async () => {
		expect(await refused("E_SENDER_NOT_VERIFIED")).toEqual(["noted"]);
	});

	it("notes account mail refused for its recipient under a name of its own", async () => {
		expect(await refused("E_RECIPIENT_SUPPRESSED")).toEqual(["account-mail-refused"]);
		expect(await refused("E_RECIPIENT_NOT_ALLOWED")).toEqual(["account-mail-refused"]);
	});
});
