import { describe, expect, it, vi } from "vitest";
import { importHistory } from "./history-import";

const server = vi.hoisted(() => ({ canSeal: false }));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../auth", () => ({ db: {} }));
vi.mock("../origin", () => ({ appOrigin: () => "https://mail.test" }));
vi.mock("./sealed", () => ({ rawMail: () => ({ canSeal: () => server.canSeal }) }));
vi.mock("./history-view", () => ({
	openHistory: async () => ({
		box: { member: { membership: { role: "owner" } }, stub: {} },
		place: { workspaceId: "w", mailboxId: "m" },
	}),
}));

const send = () =>
	importHistory(
		new Request("https://mail.test/api/mail/team/m/history", {
			method: "POST",
			headers: {
				origin: "https://mail.test",
				"content-type": "application/json",
				"x-mail-history-expected": "none",
			},
			body: "{}",
		}),
		"team",
		"m",
	);

describe("importing history", () => {
	it("names SECRETS_KEY where the server has none to seal with", async () => {
		const response = await send();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: expect.stringContaining("SECRETS_KEY") });
	});

	it("goes on to read the bundle where it has one", async () => {
		server.canSeal = true;
		const response = await send();
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "Invalid history bundle" });
	});
});
