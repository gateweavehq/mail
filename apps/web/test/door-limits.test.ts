import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startMail } from "./mail-worker";

// What the doors anyone can reach take, and how often: each limit here stays in the Durable Object or
// the database.

const origin = "https://mail.test";

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	mail = await startMail(origin);
});

afterAll(async () => {
	await mail?.dispose();
});

let clients = 0;
/** A request to an auth path from an address nobody else has used. */
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
	mail.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin,
			"cf-connecting-ip": `198.51.100.${++clients}`,
			...headers,
		},
		body: JSON.stringify(body),
	});

const subjects = async (to: string) =>
	(await mail.emails()).filter((email) => email.to === to).map((email) => email.subject);

/** Waits for the emails of the requests before, which go out after their answers. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 1_000));

describe("what an auth request may hold", () => {
	it("refuses one over 16 KiB before anything is stored", async () => {
		const register = (name: string) =>
			post("/oauth2/register", {
				client_name: name,
				redirect_uris: ["http://127.0.0.1:1234/callback"],
				token_endpoint_auth_method: "none",
			});
		const clientsKept = () =>
			mail.db.prepare("SELECT count(*) AS n FROM oauth_client").first<number>("n");

		expect((await register("An ordinary client")).status).toBeLessThan(300);
		const before = await clientsKept();
		expect((await register("x".repeat(20_000))).status).toBe(413);
		expect(await clientsKept()).toBe(before);
	});
});

describe("mail to one address", () => {
	it("gives password resets an allowance of their own", async () => {
		const email = "nia@example.com";
		await signUp(mail, origin, "nia");
		for (let n = 0; n < 6; n++) await post("/request-password-reset", { email });
		await settle();
		const sent = await subjects(email);
		expect(sent.filter((subject) => subject.startsWith("Reset"))).toHaveLength(5);
		expect(sent.filter((subject) => subject.startsWith("Verify"))).toHaveLength(1);
	});

	it("counts the tagged spellings of an address together", async () => {
		for (let n = 1; n <= 7; n++) await signUp(mail, origin, `omar+${n}`);
		await settle();
		const sent = (await mail.emails()).filter((email) => String(email.to).startsWith("omar+"));
		expect(sent).toHaveLength(5);
	});
});

describe("workspaces", () => {
	it("lets one person own 20", async () => {
		const { headers } = await signUp(mail, origin, "pia");
		const create = (slug: string) =>
			post("/organization/create", { name: slug, slug }, { cookie: headers.cookie });
		for (let n = 1; n <= 20; n++) expect((await create(`pia-${n}`)).status).toBe(200);
		const refused = await create("pia-21");
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ code: "TOO_MANY_WORKSPACES" });
	});

	it("takes a short name and no logo or metadata", async () => {
		const { headers } = await signUp(mail, origin, "quin");
		const create = (slug: string, more: object) =>
			post("/organization/create", { name: slug, slug, ...more }, { cookie: headers.cookie });
		expect((await create("long-name", { name: "n".repeat(101) })).status).toBe(400);
		expect((await create("with-logo", { logo: "https://example.com/l.png" })).status).toBe(400);
		expect((await create("with-more", { metadata: { a: "b" } })).status).toBe(400);
		expect((await create("plain", { name: "n".repeat(100) })).status).toBe(200);
	});
});

describe("invitation emails", () => {
	it("are 10 in an account's first day", async () => {
		const { headers, userId } = await signUp(mail, origin, "rui");
		await mail.db.prepare("UPDATE user SET email_verified = 1 WHERE id = ?1").bind(userId).run();
		const organizationId = await createWorkspace(mail, origin, headers, "rui-team");
		for (let n = 1; n <= 12; n++) {
			const invited = await post(
				"/organization/invite-member",
				{ email: `guest-${n}@example.org`, role: "member", organizationId },
				{ cookie: headers.cookie },
			);
			expect(invited.status).toBe(200);
		}
		await settle();
		const sent = (await mail.emails()).filter((email) => String(email.to).startsWith("guest-"));
		expect(sent).toHaveLength(10);
	});
});

describe("template saves", () => {
	it("are 300 an hour for a workspace", async () => {
		const { headers } = await signUp(mail, origin, "sol");
		await createWorkspace(mail, origin, headers, "sol-team");
		let id: string | null = null;
		let names = 0;
		const save = () =>
			mail.fetch(`${origin}/api/templates/sol-team`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					action: "save",
					id,
					input: { name: `Hello ${names}`, subject: "Hello", body: "Hello there", variables: [] },
				}),
			});
		for (let n = 1; n <= 300; n++) {
			// A template keeps 100 versions, so every hundredth save starts another.
			if (n % 100 === 1) {
				id = null;
				names++;
			}
			const saved = await save();
			expect(saved.status).toBe(200);
			id = ((await saved.json()) as { template: { id: string } }).template.id;
		}
		id = null;
		names++;
		const refused = await save();
		expect(refused.status).toBe(429);
		expect(await refused.json()).toMatchObject({ error: expect.stringContaining("Try again in") });
	});
});
