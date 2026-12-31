import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../db";
import { createAuth } from "./config";

// Invitation emails are counted as they are sent, for the person who sends them: resending one, or
// inviting from a new workspace after deleting the last, counts like any other.

let mf: Miniflare;
let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "auth-invitation-emails-test" },
		}),
	);
	d1 = await mf.getD1Database("DB");
	const migrations = resolve(import.meta.dirname, "../../../migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await d1.batch(statements.map((statement) => d1.prepare(statement)));
	}
});

afterAll(async () => {
	await mf?.dispose();
});

const baseURL = "https://mail.test";

describe("invitation emails", () => {
	it("each one sent is counted, and none goes out past the allowance", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const sent: string[] = [];
		const counted: string[] = [];
		const auth = createAuth({
			db: createDb(d1 as never),
			secret: "a-test-secret-that-is-long-enough-for-better-auth",
			baseURL,
			mailer: {
				async send(email) {
					if (email.subject.includes("invited you")) sent.push(email.to);
				},
			},
			allowInvitationEmail: async (userId) => counted.push(userId) <= 3,
		});
		const signedUp = await auth.api.signUpEmail({
			body: { name: "Rio", email: "rio@invites.test", password: "a-long-test-password" },
			returnHeaders: true,
		});
		await d1.prepare("UPDATE user SET email_verified = 1 WHERE email = 'rio@invites.test'").run();
		const headers = new Headers({
			origin: baseURL,
			cookie: signedUp.headers
				.getSetCookie()
				.map((line) => line.split(";")[0])
				.join("; "),
		});
		const workspace = async (slug: string) =>
			(await auth.api.createOrganization({ body: { name: slug, slug }, headers })).id;
		const invite = (organizationId: string, resend = false) =>
			auth.api.createInvitation({
				body: { email: "guest@invites.test", role: "member", organizationId, resend },
				headers,
			});

		const first = await workspace("first");
		await invite(first);
		await invite(first, true);
		await auth.api.deleteOrganization({ body: { organizationId: first }, headers });
		const second = await workspace("second");
		await invite(second);
		await invite(second, true);

		expect(counted).toEqual(Array(4).fill(signedUp.response.user.id));
		expect(sent).toHaveLength(3);
	});
});
