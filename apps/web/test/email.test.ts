import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMAIL_FROM, type SentEmail, startMail } from "./mail-worker";

// Password reset and invitations by email, against the built Worker with email configured.

const origin = "https://mail.test";

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	mail = await startMail(origin);
});

afterAll(async () => {
	await mail?.dispose();
});

/** Calls Better Auth as the app's own pages do, each test from its own client address. */
function authApi(path: string, init: { client: string; cookie?: string; body?: object }) {
	return mail.fetch(`${origin}/api/auth${path}`, {
		method: init.body ? "POST" : "GET",
		headers: {
			origin,
			"cf-connecting-ip": init.client,
			...(init.body && { "content-type": "application/json" }),
			...(init.cookie && { cookie: init.cookie }),
		},
		body: init.body && JSON.stringify(init.body),
	});
}

function cookieOf(response: Response) {
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.join("; ");
}

async function signUp(client: string, name: string, email: string, password: string) {
	const response = await authApi("/sign-up/email", { client, body: { name, email, password } });
	expect(response.status).toBe(200);
	return cookieOf(response);
}

/** Email is sent after the response, so wait for it to arrive. */
async function emailTo(address: string, subject: string): Promise<SentEmail> {
	for (let attempt = 0; attempt < 100; attempt++) {
		const email = (await mail.emails()).find(
			(sent) => sent.to === address && sent.subject === subject,
		);
		if (email) return email;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error(`No email to ${address} about "${subject}"`);
}

async function emailsTo(address: string) {
	return (await mail.emails()).filter((sent) => sent.to === address);
}

describe("password reset", () => {
	const client = "203.0.113.10";

	it("emails a link that sets a new password and signs out everywhere", async () => {
		const oldSession = await signUp(client, "Sam Ortiz", "sam@example.com", "the-old-password");

		// Someone without an account gets the same answer, and no email.
		for (const email of ["nobody@example.com", "sam@example.com"]) {
			const response = await authApi("/request-password-reset", {
				client,
				body: { email, redirectTo: "/reset-password" },
			});
			expect(response.status).toBe(200);
		}

		const email = await emailTo("sam@example.com", "Reset your Gateweave Mail password");
		expect(email.from).toEqual(EMAIL_FROM);
		expect(email.text).not.toContain("/api/auth/reset-password/");
		const link = /https:\/\/mail\.test\/reset-password#\S+/.exec(email.text)?.[0];
		if (!link) throw new Error(`No reset link in: ${email.text}`);
		expect(email.html).toContain(link.replaceAll("&", "&amp;"));
		expect(await emailsTo("nobody@example.com")).toEqual([]);

		// The token is in the fragment, which no request carries; the page hands it to the reset call.
		const page = new URL(link);
		expect(page.pathname).toBe("/reset-password");
		const token = page.hash.slice(1);
		if (!token) throw new Error(`No token in ${page.href}`);

		const reset = await authApi("/reset-password", {
			client,
			body: { token, newPassword: "the-new-password" },
		});
		expect(reset.status).toBe(200);

		const session = await authApi("/get-session", { client, cookie: oldSession });
		expect(await session.json()).toBeNull();
		const withNew = await authApi("/sign-in/email", {
			client: "203.0.113.11",
			body: { email: "sam@example.com", password: "the-new-password" },
		});
		expect(withNew.status).toBe(200);
		const withOld = await authApi("/sign-in/email", {
			client: "203.0.113.11",
			body: { email: "sam@example.com", password: "the-old-password" },
		});
		expect(withOld.status).toBe(401);

		// A link works once.
		const again = await authApi("/reset-password", {
			client,
			body: { token, newPassword: "another-password" },
		});
		expect(again.status).toBe(400);
		expect(mail.outbound).toEqual([]);
	});
});

describe("invitations", () => {
	const client = "203.0.113.20";

	it("make one pending invitation and one mail, also when sent twice at once (WEB-342)", async () => {
		const at = "203.0.113.24";
		const cookie = await signUp(at, "Noor Haddad", "noor@example.com", "a-long-test-password");
		await mail.db
			.prepare("UPDATE user SET email_verified = 1 WHERE email = ?")
			.bind("noor@example.com")
			.run();
		const created = await authApi("/organization/create", {
			client: at,
			cookie,
			body: { name: "Once", slug: "once-co" },
		});
		const { id: organizationId } = (await created.json()) as { id: string };
		const invite = (email: string, resend?: boolean) =>
			authApi("/organization/invite-member", {
				client: at,
				cookie,
				body: { email, role: "member", organizationId, ...(resend && { resend }) },
			});
		const pending = async (email: string) =>
			(
				await mail.db
					.prepare(
						"SELECT count(*) AS n FROM invitation WHERE organization_id = ? AND email = ? AND status = 'pending'",
					)
					.bind(organizationId, email)
					.first<{ n: number }>()
			)?.n;

		const both = await Promise.all([invite("ivy@example.com"), invite("ivy@example.com")]);
		expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
		expect(await pending("ivy@example.com")).toBe(1);
		await emailTo("ivy@example.com", "Noor Haddad invited you to Once on Gateweave Mail");
		expect(await emailsTo("ivy@example.com")).toHaveLength(1);

		// Inviting again after a lost answer finds the first and sends nothing.
		const again = await invite("ivy@example.com");
		expect(again.status).toBe(400);
		expect(((await again.json()) as { message: string }).message).toMatch(/already invited/i);
		expect(await pending("ivy@example.com")).toBe(1);

		// Send again stays possible, as a deliberate press.
		expect((await invite("ivy@example.com", true)).status).toBe(200);
		expect(await pending("ivy@example.com")).toBe(1);

		// Two requests at once both pass Better Auth's read; the database lets only one add its row,
		// whatever the case of the address.
		const inviter = await mail.db
			.prepare("SELECT id FROM user WHERE email = ?")
			.bind("noor@example.com")
			.first<{ id: string }>();
		const second = mail.db
			.prepare(
				"INSERT INTO invitation (id, organization_id, email, role, status, expires_at, inviter_id) VALUES (?, ?, ?, 'member', 'pending', ?, ?)",
			)
			.bind(
				crypto.randomUUID(),
				organizationId,
				"Ivy@Example.com",
				Date.now() + 86_400_000,
				inviter?.id,
			)
			.run();
		await expect(second).rejects.toThrow(/UNIQUE/);
		// One that was accepted or cancelled doesn't count.
		await mail.db
			.prepare("UPDATE invitation SET status = 'canceled' WHERE organization_id = ?")
			.bind(organizationId)
			.run();
		expect((await invite("ivy@example.com")).status).toBe(200);

		// One that ran out keeps the status "pending", and must not stand in the way of a new one.
		await mail.db
			.prepare(
				"UPDATE invitation SET expires_at = ? WHERE organization_id = ? AND status = 'pending'",
			)
			.bind(Date.now() - 1000, organizationId)
			.run();
		expect((await invite("ivy@example.com")).status).toBe(200);
	});

	it("keep one of two that were already open when the rule arrives (WEB-342)", async () => {
		const run = (statement: string) => mail.db.prepare(statement).run();
		const at = "203.0.113.25";
		const cookie = await signUp(at, "Omar Said", "omar@example.com", "a-long-test-password");
		const created = await authApi("/organization/create", {
			client: at,
			cookie,
			body: { name: "Twins", slug: "twins-co" },
		});
		const { id: organizationId } = (await created.json()) as { id: string };
		// Back to the schema before the migration, with a pair it could hold.
		await run("DROP INDEX invitation_one_pending");
		await run("DROP TRIGGER invitation_expired_makes_way");
		for (const [id, address, expires] of [
			["twin-soon", "twin@example.com", 4102444800000],
			["twin-late", "Twin@example.com", 4102444900000],
		] as const) {
			await run(
				`INSERT INTO invitation (id, organization_id, email, role, status, expires_at, inviter_id) SELECT '${id}', '${organizationId}', '${address}', 'member', 'pending', ${expires}, id FROM user WHERE email = 'omar@example.com'`,
			);
		}
		const sql = readFileSync(
			new URL("../migrations/0037_one-pending-invitation.sql", import.meta.url),
			"utf8",
		);
		for (const statement of sql.split("--> statement-breakpoint")) await run(statement);
		const { results } = await mail.db
			.prepare("SELECT id, status FROM invitation WHERE organization_id = ? ORDER BY id")
			.bind(organizationId)
			.all<{ id: string; status: string }>();
		expect(results).toEqual([
			{ id: "twin-late", status: "pending" },
			{ id: "twin-soon", status: "canceled" },
		]);
	});

	it("are emailed only by people who verified their own address", async () => {
		const cookie = await signUp(client, "Maya Chen", "maya@example.com", "a-long-test-password");
		const created = await authApi("/organization/create", {
			client,
			cookie,
			body: { name: "Acme & <Co>", slug: "acme" },
		});
		expect(created.status).toBe(200);
		const { id: organizationId } = (await created.json()) as { id: string };

		async function invite(email: string) {
			const response = await authApi("/organization/invite-member", {
				client,
				cookie,
				body: { email, role: "member", organizationId },
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { id: string }).id;
		}

		// Anyone can sign up with any address, so an unverified inviter shares the link instead.
		await invite("lena@example.com");

		await mail.db
			.prepare("UPDATE user SET email_verified = 1 WHERE email = ?")
			.bind("maya@example.com")
			.run();
		const invitationId = await invite("diego@example.com");

		const email = await emailTo(
			"diego@example.com",
			"Maya Chen invited you to Acme & <Co> on Gateweave Mail",
		);
		expect(email.from).toEqual(EMAIL_FROM);
		const link = `${origin}/invite#${invitationId}`;
		expect(email.text).toContain(link);
		expect(email.text).toContain("maya@example.com");
		expect(email.html).toContain(`href="${link}"`);
		expect(email.html).toContain("Acme &amp; &lt;Co&gt;");
		expect(email.html).not.toContain("<Co>");
		expect(await emailsTo("lena@example.com")).toEqual([]);
		expect(mail.outbound).toEqual([]);
	});
});

describe("email verification", () => {
	const client = "203.0.113.30";

	it("is required to accept an invitation, and the emailed link provides it", async () => {
		const owner = await signUp(client, "Ana Silva", "ana@example.com", "a-long-test-password");
		await mail.db
			.prepare("UPDATE user SET email_verified = 1 WHERE email = ?")
			.bind("ana@example.com")
			.run();
		const created = await authApi("/organization/create", {
			client,
			cookie: owner,
			body: { name: "Globex", slug: "globex" },
		});
		const { id: organizationId } = (await created.json()) as { id: string };
		const invited = await authApi("/organization/invite-member", {
			client,
			cookie: owner,
			body: { email: "ravi@example.com", role: "member", organizationId },
		});
		const { id: invitationId } = (await invited.json()) as { id: string };

		// Signing up under the invited address is not enough: anyone could type it.
		const signedUp = await authApi("/sign-up/email", {
			client,
			body: {
				name: "Ravi Patel",
				email: "ravi@example.com",
				password: "a-long-test-password",
				callbackURL: "/invite?flow=invitation-flow",
			},
		});
		const ravi = cookieOf(signedUp);
		const refused = await authApi("/organization/accept-invitation", {
			client,
			cookie: ravi,
			body: { invitationId },
		});
		expect(refused.status).toBe(403);

		const email = await emailTo("ravi@example.com", "Verify your email for Gateweave Mail");
		const link = /https:\/\/mail\.test\/verify-email\?\S+/.exec(email.text)?.[0];
		if (!link) throw new Error(`No verification link in: ${email.text}`);
		expect(link).not.toContain(invitationId);
		const page = new URL(link);
		expect(page.searchParams.get("callbackURL")).toBe("/invite?flow=invitation-flow");

		// Email often opens in another tab of the same browser, which carries the session cookie.
		const confirmed = await authApi("/confirm-address", {
			client,
			cookie: ravi,
			body: { token: page.hash.slice(1) },
		});
		expect(confirmed.status).toBe(200);

		const accepted = await authApi("/organization/accept-invitation", {
			client,
			cookie: ravi,
			body: { invitationId },
		});
		expect(accepted.status).toBe(200);
		expect(mail.outbound).toEqual([]);
	});
});

describe("limits", () => {
	it("caps the emails one address gets, however many clients ask for them", async () => {
		// Signing up sends the first one, to verify the address.
		await signUp("203.0.113.40", "Kai Novak", "kai@example.com", "a-long-test-password");
		// Each reset comes from another client, so no per-client limit gets in the way.
		for (let n = 1; n <= 6; n++) {
			const response = await authApi("/request-password-reset", {
				client: `203.0.113.${40 + n}`,
				body: { email: "kai@example.com", redirectTo: "/reset-password" },
			});
			expect(response.status).toBe(200);
		}

		// Five resets go out at once (RESETS_PER_RECIPIENT) beside the verification; the sixth is
		// dropped.
		for (let attempt = 0; attempt < 100; attempt++) {
			const dropped = mail.logs.some((log) => log.message.startsWith("email: not sent"));
			if (dropped && (await emailsTo("kai@example.com")).length === 6) break;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		expect(await emailsTo("kai@example.com")).toHaveLength(6);
		expect(mail.logs.filter((log) => log.message.startsWith("email: not sent"))).toHaveLength(1);
		expect(mail.logs.filter((log) => log.message.startsWith("rate limit:"))).toEqual([]);
	});

	it("keeps an account's own notices apart from what others can have sent to its address", async () => {
		const cookie = await signUp(
			"203.0.113.60",
			"Lia Moss",
			"lia@example.com",
			"a-long-test-password",
		);
		// Resets anyone can ask for use up what the address may be sent of those.
		for (let n = 1; n <= 6; n++) {
			await authApi("/request-password-reset", {
				client: `203.0.113.${60 + n}`,
				body: { email: "lia@example.com", redirectTo: "/reset-password" },
			});
		}
		for (let attempt = 0; attempt < 100; attempt++) {
			if ((await emailsTo("lia@example.com")).length >= 5) break;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		// Changing the password still tells its owner.
		const changed = await authApi("/change-password", {
			client: "203.0.113.70",
			cookie,
			body: { currentPassword: "a-long-test-password", newPassword: "another-long-password" },
		});
		expect(changed.status).toBe(200);
		expect((await emailTo("lia@example.com", "Your Gateweave Mail password was changed")).to).toBe(
			"lia@example.com",
		);
	});
});
