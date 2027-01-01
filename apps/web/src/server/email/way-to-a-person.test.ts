import { describe, expect, it, vi } from "vitest";

// Whoever is told that something happened to their account, and was not them, learns where to turn.

const reach = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("./reach", () => ({ operatorReach: async () => reach.value }));

const NOTICE = "https://legal.test/notice";

describe("account mail that says to tell whoever runs the server", () => {
	it("names where to reach them when the deployment has a legal notice", async () => {
		const { accountDeletedEmail, passwordChangedEmail, passwordTriesSpentEmail } = await import(
			"./templates"
		);
		for (const mail of [
			passwordChangedEmail({ email: "ada@example.org", reach: NOTICE }),
			passwordTriesSpentEmail({ email: "ada@example.org", reach: NOTICE }),
			accountDeletedEmail({ email: "ada@example.org", reach: NOTICE }),
		]) {
			expect(mail.text).toContain(`Whoever runs this server can be reached through ${NOTICE}`);
			expect(mail.html).toContain(NOTICE);
		}
	});

	it("reads as before where there is none", async () => {
		const { passwordChangedEmail } = await import("./templates");
		expect(passwordChangedEmail({ email: "ada@example.org" }).text).not.toContain(
			"reached through",
		);
	});

	it("is sent with the address when a password changes", async () => {
		reach.value = NOTICE;
		const { tellOfChangedPassword } = await import("../auth/account-changes");
		const sent: { text: string }[] = [];
		await tellOfChangedPassword({ user: { email: "ada@example.org" } }, {
			send: async (mail: { text: string }) => void sent.push(mail),
		} as never);
		expect(sent[0]?.text).toContain(NOTICE);
		reach.value = undefined;
	});
});

describe("/health/jobs", () => {
	it("lists account mail refused for its recipient, by name only", async () => {
		const { ACCOUNT_MAIL_REFUSED, jobsHealth } = await import("../jobs");
		const now = new Date();
		const health = jobsHealth({ rows: [], named: [{ name: ACCOUNT_MAIL_REFUSED, at: now }] }, now);
		expect(health.jobs).toContainEqual({
			name: "account-mail-refused",
			ageMinutes: 0,
			state: "failed",
		});
		expect(JSON.stringify(health)).not.toContain("@");
	});
});

describe("a send the domain is not set up for", () => {
	it("says whoever runs this server turns it on, where the deployment names them", async () => {
		const { refusalReason } = await import("#/lib/outbox");
		expect(refusalReason("E_SENDER_NOT_VERIFIED", null, true)).toContain(
			"Whoever runs this server turns on Email Sending",
		);
		expect(refusalReason("E_SENDER_NOT_VERIFIED")).toContain("An admin can turn on Email Sending");
	});
});
