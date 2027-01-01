import { signJWT } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMail } from "./mail-worker";

// The link in a verification email opens a page, and a press there confirms the address. Against the
// built Worker.

const origin = "https://mail.test";
const SUBJECT = "Verify your email for Gateweave Mail";
const PASSWORD = "a-long-test-password";

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	mail = await startMail(origin);
});

afterAll(async () => {
	await mail?.dispose();
});

let clients = 0;

/** A client address of its own, so that no limit counts one test's requests with another's. */
function newClient() {
	clients += 1;
	return `198.51.100.${clients}`;
}

interface Init {
	client?: string;
	cookie?: string | undefined;
	from?: string;
}

function post(
	path: string,
	body: object,
	{ client = newClient(), cookie, from = origin }: Init = {},
) {
	return mail.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin: from,
			"cf-connecting-ip": client,
			"content-type": "application/json",
			...(cookie && { cookie }),
		},
		body: JSON.stringify(body),
	});
}

function open(url: string, cookie?: string) {
	return mail.fetch(url, {
		headers: { "cf-connecting-ip": newClient(), ...(cookie && { cookie }) },
	});
}

const cookieOf = (response: Response) =>
	response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.join("; ");

/** Makes an account, and gives its session and the link its address was sent. */
async function signUp(email: string, callbackURL?: string) {
	const response = await post("/sign-up/email", {
		name: "Ada",
		email,
		password: PASSWORD,
		...(callbackURL && { callbackURL }),
	});
	expect(response.status).toBe(200);
	const { user } = (await response.json()) as { user: { id: string } };
	return { id: user.id, cookie: cookieOf(response), link: await linkTo(email) };
}

/** Email is sent after the response, so wait for it to arrive. */
async function linkTo(email: string) {
	for (let attempt = 0; attempt < 100; attempt++) {
		const sent = (await mail.emails()).find(
			({ to, subject }) => to === email && subject === SUBJECT,
		);
		const link = sent && /https:\/\/mail\.test\/\S*verify-email\S*/.exec(sent.text)?.[0];
		if (link) return new URL(link);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error(`No verification link to ${email}`);
}

const tokenOf = (link: URL) => link.hash.slice(1);

async function isConfirmed(id: string) {
	const row = await mail.db
		.prepare("SELECT email_verified AS confirmed FROM user WHERE id = ?")
		.bind(id)
		.first<{ confirmed: number }>();
	return row?.confirmed === 1;
}

async function codeOf(response: Response) {
	return ((await response.json()) as { code?: string }).code;
}

describe("opening the link", () => {
	it("leads to a page that changes nothing, signed in or not", async () => {
		const { id, cookie, link } = await signUp("opens@example.com", "/invite?flow=a-flow");
		expect(link.pathname).toBe("/verify-email");
		expect(link.searchParams.get("callbackURL")).toBe("/invite?flow=a-flow");
		expect(link.search).not.toContain(tokenOf(link));

		for (const session of [undefined, cookie]) {
			const page = await open(link.origin + link.pathname + link.search, session);
			expect(page.status).toBe(200);
			expect(page.headers.getSetCookie()).toEqual([]);
			expect(await page.text()).toContain('<meta name="referrer" content="no-referrer"');
		}
		expect(await isConfirmed(id)).toBe(false);
	});

	it("sends a link from before to that page, and confirms and signs in nobody", async () => {
		const { id, cookie, link } = await signUp("older@example.com");
		const older = `${origin}/api/auth/verify-email?token=${tokenOf(link)}&callbackURL=`;

		for (const session of [undefined, cookie]) {
			const opened = await open(`${older}%2Finvite%3Fflow%3Da-flow`, session);
			expect(opened.status).toBe(302);
			expect(opened.headers.get("location")).toBe(
				`/verify-email?callbackURL=%2Finvite%3Fflow%3Da-flow#${tokenOf(link)}`,
			);
			expect(opened.headers.getSetCookie()).toEqual([]);
		}
		const elsewhere = await open(`${older}https%3A%2F%2Felsewhere.example`);
		expect(elsewhere.headers.get("location")).toBe(`/verify-email#${tokenOf(link)}`);
		expect(await isConfirmed(id)).toBe(false);
	});

	it("does not change an address on a GET either", async () => {
		const { id } = await signUp("keeps@example.com");
		for (const requestType of [
			"change-email-verification",
			"change-email-confirmation",
			undefined,
		]) {
			const token = await signJWT(
				{ email: "keeps@example.com", updateTo: "other@example.com", userId: id, requestType },
				mail.secret,
			);
			const opened = await open(`${origin}/api/auth/verify-email?token=${token}&callbackURL=%2F`);
			expect(opened.headers.get("location")).toBe(`/verify-email#${token}`);
			// Changing addresses is off, so the page does not take such a link.
			expect(await codeOf(await post("/confirm-address/link", { token }))).toBe("INVALID_TOKEN");
		}
		const row = await mail.db.prepare("SELECT email FROM user WHERE id = ?").bind(id).first();
		expect(row).toEqual({ email: "keeps@example.com" });
	});
});

describe("reading the link", () => {
	it("says whose it is and what confirming takes, and changes nothing", async () => {
		const { id, cookie, link } = await signUp("reads@example.com");
		const token = tokenOf(link);
		const account = { email: "reads@example.com", confirmed: false, hasPassword: true };

		const signedOut = await post("/confirm-address/link", { token });
		expect(await signedOut.json()).toEqual({ ...account, signedIn: false });
		const signedIn = await post("/confirm-address/link", { token }, { cookie });
		expect(await signedIn.json()).toEqual({ ...account, signedIn: true });
		expect(await isConfirmed(id)).toBe(false);
	});
});

describe("pressing the button", () => {
	it("confirms for someone signed in to the account", async () => {
		const { id, cookie, link } = await signUp("presses@example.com");
		const pressed = await post("/confirm-address", { token: tokenOf(link) }, { cookie });
		expect(await pressed.json()).toEqual({ confirmed: true, signedIn: true });
		expect(await isConfirmed(id)).toBe(true);
	});

	it("does not confirm for someone signed out, or signed in to another account", async () => {
		const { id, link } = await signUp("owner@example.com");
		const other = await signUp("other-person@example.com");
		for (const cookie of [undefined, other.cookie]) {
			const pressed = await post("/confirm-address", { token: tokenOf(link) }, { cookie });
			expect(pressed.status).toBe(400);
			expect(await codeOf(pressed)).toBe("INVALID_PASSWORD");
		}
		expect(await isConfirmed(id)).toBe(false);
		expect(await isConfirmed(other.id)).toBe(false);
	});

	it("confirms with the account's password, without signing in", async () => {
		const { id, link } = await signUp("types@example.com");
		const token = tokenOf(link);

		const wrong = await post("/confirm-address", { token, password: "not-that-password" });
		expect(wrong.status).toBe(400);
		expect(await wrong.json()).toMatchObject({ message: "That password is not right." });
		expect(await isConfirmed(id)).toBe(false);

		const right = await post("/confirm-address", { token, password: PASSWORD });
		expect(await right.json()).toEqual({ confirmed: true, signedIn: false });
		expect(right.headers.getSetCookie()).toEqual([]);
		expect(await isConfirmed(id)).toBe(true);
	});

	it("limits the tries at a password as the sign-in form does", async () => {
		const { id, link } = await signUp("guesses@example.com");
		const client = newClient();
		const statuses = [];
		for (const password of ["guess-one", "guess-two", "guess-three", PASSWORD]) {
			const tried = await post("/confirm-address", { token: tokenOf(link), password }, { client });
			statuses.push(tried.status);
		}
		expect(statuses).toEqual([400, 400, 400, 429]);
		expect(await isConfirmed(id)).toBe(false);
	});

	it("takes no press from another site", async () => {
		const { id, cookie, link } = await signUp("elsewhere@example.com");
		// A browser says "null" for a page it will not name.
		for (const from of ["https://elsewhere.example", "null"]) {
			const pressed = await post("/confirm-address", { token: tokenOf(link) }, { cookie, from });
			expect(pressed.status).toBe(403);
		}
		expect(await isConfirmed(id)).toBe(false);
	});

	it("refuses a link that is too old or that this server did not sign", async () => {
		const email = "late@example.com";
		const { id, cookie } = await signUp(email);
		for (const token of [
			await signJWT({ email, userId: id }, mail.secret, -60),
			await signJWT({ email, userId: id }, "ab12".repeat(8)),
			await signJWT({ email: "another@example.com", userId: id }, mail.secret),
			"not-a-token",
		]) {
			for (const path of ["/confirm-address/link", "/confirm-address"]) {
				const refused = await post(path, { token, password: PASSWORD }, { cookie });
				expect(refused.status).toBe(400);
				expect(await codeOf(refused)).toBe("INVALID_TOKEN");
			}
		}
		expect(await isConfirmed(id)).toBe(false);
	});
});

describe("resetting the password by mail", () => {
	const NEW_PASSWORD = "another-long-test-password";

	/** Gives the account what outlives a session: a sign-in elsewhere and an app's approval. */
	async function addOtherWaysIn(id: string) {
		const now = Date.now();
		const later = now + 60 * 60 * 1000;
		const client = `client-${id}`;
		await mail.db.batch([
			mail.db
				.prepare(
					"INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES (?, ?, 'github', ?, ?)",
				)
				.bind(`github-${id}`, id, id, now),
			mail.db
				.prepare("INSERT INTO oauth_client (id, client_id, redirect_uris) VALUES (?, ?, '[]')")
				.bind(client, client),
			mail.db
				.prepare(
					"INSERT INTO oauth_consent (id, client_id, user_id, scopes, created_at, updated_at) VALUES (?, ?, ?, '[]', ?, ?)",
				)
				.bind(`consent-${id}`, client, id, now, now),
			mail.db
				.prepare(
					"INSERT INTO oauth_refresh_token (id, token, client_id, user_id, expires_at, created_at, scopes) VALUES (?, ?, ?, ?, ?, ?, '[\"offline_access\"]')",
				)
				.bind(`refresh-${id}`, `refresh-${id}`, client, id, later, now),
			mail.db
				.prepare(
					"INSERT INTO oauth_access_token (id, token, client_id, user_id, expires_at, created_at, scopes) VALUES (?, ?, ?, ?, ?, ?, '[]')",
				)
				.bind(`access-${id}`, `access-${id}`, client, id, later, now),
		]);
	}

	async function waysIn(id: string) {
		const counts: Record<string, number> = {};
		for (const table of [
			"session",
			"account",
			"oauth_consent",
			"oauth_refresh_token",
			"oauth_access_token",
		]) {
			const row = await mail.db
				.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`)
				.bind(id)
				.first<{ n: number }>();
			counts[table] = row?.n ?? 0;
		}
		return counts;
	}

	async function resetByMail(email: string) {
		await post("/request-password-reset", { email, redirectTo: "/reset-password" });
		for (let attempt = 0; attempt < 100; attempt++) {
			const sent = (await mail.emails()).find(
				({ to, subject }) => to === email && subject.startsWith("Reset your"),
			);
			const token = sent && /\/reset-password#(\S+)/.exec(sent.text)?.[1];
			if (token) {
				const reset = await post("/reset-password", { token, newPassword: NEW_PASSWORD });
				expect(reset.status).toBe(200);
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		throw new Error(`No reset link to ${email}`);
	}

	it("leaves no other way into an account whose address was never confirmed", async () => {
		const email = "unconfirmed@example.com";
		const { id, cookie, link } = await signUp(email);
		await addOtherWaysIn(id);
		await resetByMail(email);

		expect(await waysIn(id)).toEqual({
			session: 0,
			account: 1,
			oauth_consent: 0,
			oauth_refresh_token: 0,
			oauth_access_token: 0,
		});
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(401);
		const token = tokenOf(link);
		expect((await post("/confirm-address", { token }, { cookie })).status).toBe(400);
		expect((await post("/confirm-address", { token, password: PASSWORD })).status).toBe(400);
		expect(await isConfirmed(id)).toBe(false);

		// The link in the first email still works, for whoever knows the new password.
		const confirmed = await post("/confirm-address", { token, password: NEW_PASSWORD });
		expect(confirmed.status).toBe(200);
		expect(await isConfirmed(id)).toBe(true);
	});

	it("keeps them on a confirmed account, and ends its sessions", async () => {
		const email = "settled@example.com";
		const { id, cookie, link } = await signUp(email);
		await post("/confirm-address", { token: tokenOf(link) }, { cookie });
		await addOtherWaysIn(id);
		await resetByMail(email);

		expect(await waysIn(id)).toEqual({
			session: 0,
			account: 2,
			oauth_consent: 1,
			oauth_refresh_token: 1,
			oauth_access_token: 1,
		});
	});
});
