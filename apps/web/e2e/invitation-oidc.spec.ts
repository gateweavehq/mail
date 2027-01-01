import { randomUUID } from "node:crypto";
import type { BrowserContext, Request } from "@playwright/test";
import { OIDC, OIDC_VARS, standInProvider } from "../test/oidc-provider";
import { test as base, expect, newBrowserContext } from "./fixtures";
import { createWorkspace, newPerson, waitForHydration } from "./helpers";
import { type InvitationWorker, withInvitationWorker } from "./invitation-worker";

const authorizeEndpoint = `${OIDC.issuer}/authorize`;
const verificationPath = "/verify-email";
const acceptPath = "/api/auth/organization/accept-invitation";

const test = base.extend<{
	invitationWorker: InvitationWorker & {
		provider: Awaited<ReturnType<typeof standInProvider>>;
	};
	ownerContext: BrowserContext;
}>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright needs the pattern to see that no fixture is used
	invitationWorker: async ({}, use) => {
		const provider = await standInProvider();
		await withInvitationWorker(
			{
				settings: OIDC_VARS,
				hosts: {
					[new URL(OIDC.issuer).host]: async (request) =>
						(await provider.outbound(request, new URL(request.url))) ??
						new Response(null, { status: 502 }),
				},
			},
			(fixture) => use({ ...fixture, provider }),
		);
	},
	ownerContext: async ({ browser, invitationWorker: { origin } }, use) => {
		const context = await newBrowserContext(browser);
		try {
			await context.route("**/*", (route) =>
				new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
			);
			await use(context);
		} finally {
			await context.close();
		}
	},
});
test.use({
	trace: "off",
	serviceWorkers: "block",
	// Chromium bypasses the proxy for loopback. The closed proxy also blocks external redirects.
	launchOptions: { args: ["--proxy-server=http://127.0.0.1:1"] },
});

test("an unverified OIDC invitee verifies by email in a second tab and joins", async ({
	context,
	page,
	ownerContext,
	invitationWorker: { mail, origin, provider },
}) => {
	const invitee = newPerson("oidc-invitee");
	const owner = newPerson("oidc-owner");
	const ownerPage = await ownerContext.newPage();
	await ownerPage.goto(`${origin}/login?mode=sign-up`);
	await waitForHydration(ownerPage);
	await ownerPage.getByLabel("Name").fill(owner.name);
	await ownerPage.getByLabel("Email").fill(owner.email);
	await ownerPage.getByLabel("Password").fill(owner.password);
	await ownerPage.getByRole("button", { name: "Create account" }).click();
	await expect(ownerPage.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	const { name, slug } = await createWorkspace(ownerPage);
	const membersUrl = `${origin}/${slug}/settings/members`;
	await ownerPage.goto(membersUrl);
	await waitForHydration(ownerPage);
	await ownerPage.getByLabel("Email address").fill(invitee.email);
	await ownerPage.getByRole("button", { name: "Create invite link" }).click();
	const invitation = new URL(await ownerPage.getByLabel("Invite link").inputValue());
	const invitationId = decodeURIComponent(invitation.hash.slice(1));
	expect(Boolean(invitationId), "the copied link contains an invitation fragment").toBe(true);
	expect(invitation.origin + invitation.pathname + invitation.search).toBe(`${origin}/invite`);
	await expect(ownerPage.getByRole("heading", { name: "Pending invitations" })).toBeVisible();

	const requests: Request[] = [];
	context.on("request", (request) => requests.push(request));
	const subject = randomUUID();
	await context.route("**/*", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin === origin) {
			await route.continue();
			return;
		}
		if (url.origin + url.pathname !== authorizeEndpoint || request.method() !== "GET") {
			await route.abort();
			return;
		}
		const callback = url.searchParams.get("redirect_uri");
		const state = url.searchParams.get("state");
		if (callback !== `${origin}/api/auth/callback/oidc` || !state) {
			await route.abort();
			throw new Error("OIDC authorize request is missing state or the local callback");
		}
		const code = provider.grant(url, {
			sub: subject,
			email: invitee.email,
			name: invitee.name,
			email_verified: false,
		});
		const redirect = new URL(callback);
		redirect.search = new URLSearchParams({ code, state }).toString();
		await route.fulfill({ status: 302, headers: { location: redirect.href } });
	});

	const title = `Join ${name}`;
	await page.goto(invitation.href);
	await expect(page.getByRole("heading", { name: title })).toBeVisible();
	await expect(page).toHaveURL(`${origin}/invite`);
	const preview = requests.find(
		(request) =>
			request.method() === "POST" &&
			new URL(request.url()).pathname.startsWith("/_serverFn/") &&
			request.postData()?.includes(invitationId),
	);
	expect((await preview?.response())?.status(), "signed-out invitation preview POST").toBe(200);

	await page.getByRole("link", { name: "Sign in", exact: true }).click();
	await expect(page).toHaveURL((url) => url.pathname === "/login");
	const returnTo = new URL(page.url()).searchParams.get("redirect");
	if (!returnTo || !/^\/invite\?flow=[\w-]+$/.test(returnTo)) {
		throw new Error("The invitation did not give sign-in a flow-bound return");
	}
	const returnUrl = origin + returnTo;
	await page.getByRole("button", { name: `Continue with ${OIDC_VARS.OIDC_PROVIDER_NAME}` }).click();
	await expect(page, "OIDC callback returns to the same invitation flow").toHaveURL(returnUrl);
	expect(provider.requests).toEqual(expect.arrayContaining(["/token", "/jwks"]));
	await expect(page.getByRole("heading", { name: title })).toBeVisible();
	const send = page.getByRole("button", { name: "Email me a link" });
	await expect(send).toBeVisible();
	await expect(page.getByRole("button", { name: title })).toHaveCount(0);

	// Better Auth can also send verification on OIDC sign-up. Wait for a fresh capture after clicking.
	const verificationEmails = async () =>
		(await mail.emails()).filter(
			(email) =>
				email.to === invitee.email && email.subject === "Verify your email for Gateweave Mail",
		);
	const before = (await verificationEmails()).length;
	await send.click();
	await expect(page.getByText("Sent. Open the link in the email to")).toBeVisible();
	await expect
		.poll(async () => (await verificationEmails()).length, {
			message: "the invitee receives a fresh verification email from the Worker",
		})
		.toBeGreaterThan(before);
	const link = (await verificationEmails())
		.at(-1)
		?.text.match(/https?:\/\/\S+\/verify-email\?\S+/)?.[0];
	if (!link) throw new Error("The captured verification email has no verification link");
	const verify = new URL(link);
	expect(verify.origin + verify.pathname).toBe(origin + verificationPath);
	const token = verify.hash.slice(1);
	expect(Boolean(token), "the fragment of the link carries a signed token").toBe(true);
	const callback = verify.searchParams.get("callbackURL");
	expect(callback === returnTo, "email callback names the original invitation flow").toBe(true);
	expect(
		callback?.includes(invitationId),
		"verification callback carries no invitation bearer",
	).toBe(false);

	const verificationTab = await context.newPage();
	await verificationTab.goto(verify.href).catch(() => {
		throw new Error("Navigation through the emailed verification link failed");
	});
	await expect(
		verificationTab.getByText(`Press the button to confirm that ${invitee.email} is yours.`),
	).toBeVisible();
	const press = verificationTab.waitForRequest("**/api/auth/confirm-address");
	await verificationTab.getByRole("button", { name: "Confirm my address" }).click();
	// The page sends no referrer, and its press must still say where it comes from.
	expect((await (await press).allHeaders()).origin).toBe(origin);
	await expect(verificationTab, "confirming returns to the same flow in a new tab").toHaveURL(
		returnUrl,
	);
	expect(
		requests.every((request) => !request.url().includes(token)),
		"no request carries the token in its address",
	).toBe(true);
	const join = verificationTab.getByRole("button", { name: title });
	await expect(join).toBeVisible();
	const [accepted] = await Promise.all([
		verificationTab.waitForResponse((response) => new URL(response.url()).pathname === acceptPath),
		join.click(),
	]);
	expect(accepted.status()).toBe(200);
	expect(accepted.request().method()).toBe("POST");
	expect(
		accepted.request().postData()?.includes(invitationId),
		"Join posts the invitation ID",
	).toBe(true);
	await expect(verificationTab).toHaveURL(`${origin}/${slug}`);
	// A member nobody has shared a mailbox with yet is told so, in the workspace they joined.
	await expect(verificationTab.getByRole("button", { name: new RegExp(name) })).toBeVisible();
	await expect(
		verificationTab.getByRole("heading", { name: "No mailboxes you can read" }),
	).toBeVisible();
	await expect
		.poll(() =>
			verificationTab.evaluate(
				() => localStorage.getItem("gateweave.mail.pendingInvitation") === null,
			),
		)
		.toBe(true);
	await ownerPage.reload();
	await expect(ownerPage.getByRole("combobox", { name: `Role of ${invitee.name}` })).toHaveValue(
		"member",
	);
	await expect(ownerPage.getByRole("heading", { name: "Pending invitations" })).toHaveCount(0);

	expect(
		requests.some(
			(request) =>
				request.method() === "POST" &&
				new URL(request.url()).pathname === "/api/auth/sign-in/social",
		),
	).toBe(true);
	expect(
		requests.every((request) => {
			const url = new URL(request.url());
			return !decodeURIComponent(url.pathname + url.search).includes(invitationId);
		}),
		"neither tab sends the invitation ID in a request path or query",
	).toBe(true);
	expect(
		requests.every((request) => {
			const url = new URL(request.url());
			return url.origin === origin || url.origin + url.pathname === authorizeEndpoint;
		}),
		"both tabs use only the local app and the synthetic authorize endpoint",
	).toBe(true);
	expect(
		mail.outbound.map((url) => new URL(url).origin).every((host) => host === OIDC.issuer),
	).toBe(true);
});

test("someone signed out confirms an address with the account's password, then signs in", async ({
	page,
	ownerContext,
	invitationWorker: { mail, origin },
}) => {
	const person = newPerson("confirms");
	const first = await ownerContext.newPage();
	await first.goto(`${origin}/login?mode=sign-up`);
	await waitForHydration(first);
	await first.getByLabel("Name").fill(person.name);
	await first.getByLabel("Email").fill(person.email);
	await first.getByLabel("Password").fill(person.password);
	await first.getByRole("button", { name: "Create account" }).click();
	await expect(first.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	const linkOf = async () =>
		(await mail.emails())
			.find(({ to }) => to === person.email)
			?.text.match(/https?:\/\/\S+\/verify-email\S*/)?.[0];
	await expect.poll(linkOf).toBeTruthy();
	const link = (await linkOf()) ?? "";

	await page.goto(link);
	await expect(page.getByRole("link", { name: "reset its password" })).toBeVisible();
	await page.getByLabel("Password").fill("not-that-password");
	await page.getByRole("button", { name: "Confirm my address" }).click();
	await expect(page.getByRole("alert")).toHaveText("That password is not right.");
	await page.getByLabel("Password").fill(person.password);
	await page.getByRole("button", { name: "Confirm my address" }).click();
	await expect(page).toHaveURL((url) => url.pathname === "/login");
	await expect(page.getByLabel("Email")).toHaveValue(person.email);

	await page.goto(link);
	await expect(page.getByRole("heading", { name: "Address confirmed" })).toBeVisible();
});

test("a link that no longer works offers signing in and a new link", async ({
	page,
	invitationWorker: { origin },
}) => {
	const person = newPerson("late");
	await page.goto(`${origin}/verify-email#not-a-token`);
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
	await page.getByRole("link", { name: "Sign in" }).click();
	await expect(page).toHaveURL((url) => url.pathname === "/login");
	await waitForHydration(page);
	await page.getByRole("button", { name: "Create an account" }).click();
	await page.getByLabel("Name").fill(person.name);
	await page.getByLabel("Email").fill(person.email);
	await page.getByLabel("Password").fill(person.password);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL(`${origin}/verify-email`);
	await page.getByRole("button", { name: "Email me a link" }).click();
	await expect(page.getByText("Sent. Open the link in the email to")).toBeVisible();
});
