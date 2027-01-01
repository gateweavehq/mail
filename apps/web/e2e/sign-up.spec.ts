import { expect, newBrowserContext, test } from "./fixtures";
import { newPerson, signUp, startWorkspace, waitForHydration } from "./helpers";

// What every page's policy could break without any other suite noticing: `nothingRefused` in
// fixtures.ts fails any of these if a page was refused something.

test("someone signs up, starts a workspace and sees that it has no mailboxes", async ({ page }) => {
	const { name } = await startWorkspace(page);
	await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No mailboxes yet" })).toBeVisible();
	await expect(page.getByText("answer it and write new mail.", { exact: false })).toBeVisible();
});

test("a changed invitation fragment replaces the invitation on the page", async ({
	page,
	browser,
}) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await expect(guestPage.getByRole("heading", { name: `Join ${name}` })).toBeVisible();

		await guestPage.evaluate(() => {
			window.location.hash = "missing-invitation";
		});
		await expect(
			guestPage.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toBeVisible();
		await expect(guestPage.getByRole("heading", { name: `Join ${name}` })).toHaveCount(0);
	} finally {
		await guestContext.close();
	}
});

test("the other pages of a workspace load", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const pages: [string, string][] = [
		["settings/members", "Members"],
		["settings/workspace", "Delete this workspace"],
	];
	for (const [path, heading] of pages) {
		await page.goto(`/${slug}/${path}`);
		await waitForHydration(page);
		await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
	}
});

test("someone signs out, and signs back in", async ({ page }) => {
	const person = await signUp(page);
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(/\/login/);

	await waitForHydration(page);
	await page.getByLabel("Email").fill(person.email);
	await page.getByLabel("Password").fill(person.password);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
});

test("a bare invitation page asks for the link again instead of calling it dead", async ({
	browser,
}) => {
	const context = await newBrowserContext(browser);
	try {
		const page = await context.newPage();
		await signUp(page);
		await page.goto("/invite");
		await waitForHydration(page);
		await expect(
			page.getByRole("heading", { name: "Open your invitation link again" }),
		).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toHaveCount(0);
	} finally {
		await context.close();
	}
});

test("a failed invitation preview retries with the id kept in memory", async ({
	page,
	browser,
}) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		await guestContext.addInitScript(() => {
			const getItem = Storage.prototype.getItem;
			const setItem = Storage.prototype.setItem;
			const removeItem = Storage.prototype.removeItem;
			Object.defineProperty(Storage.prototype, "getItem", {
				value(key: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					return getItem.call(this, key);
				},
			});
			Object.defineProperty(Storage.prototype, "setItem", {
				value(key: string, value: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					setItem.call(this, key, value);
				},
			});
			Object.defineProperty(Storage.prototype, "removeItem", {
				value(key: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					removeItem.call(this, key);
				},
			});
		});
		let abortedPreview = false;
		await guestContext.route("**/*", async (route) => {
			const request = route.request();
			if (!abortedPreview && request.method() === "POST") {
				abortedPreview = true;
				await route.abort();
				return;
			}
			await route.continue();
		});
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await expect(
			guestPage.getByRole("heading", { name: "The invitation could not be opened" }),
		).toBeVisible();

		await guestPage.getByRole("button", { name: "Try again" }).click();
		await expect(guestPage.getByRole("heading", { name: `Join ${name}` })).toBeVisible();
		await expect(guestPage.getByText("could not keep the invitation")).toBeVisible();
	} finally {
		await guestContext.close();
	}
});

test("sign-out clears invitation handoffs except for the invite page's account switch", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const key = "gateweave.mail.pendingInvitation";

	// An ordinary sign-out leaves no bearer handoff on a shared device.
	await page.evaluate((storageKey) => {
		localStorage.setItem(
			storageKey,
			JSON.stringify({
				invitations: {
					"stored-invitation": {
						expiresAt: Date.now() + 60_000,
						updatedAt: 1,
						flow: "stored-flow",
					},
				},
			}),
		);
	}, key);
	await page.goto("/");
	await waitForHydration(page);
	// One that does not arrive leaves the session open, so it says so and clears nothing.
	await page.route("**/api/auth/sign-out", (route) => route.abort(), { times: 1 });
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page.getByText("Could not sign out")).toBeVisible();
	expect(await page.evaluate((storageKey) => localStorage.getItem(storageKey), key)).not.toBeNull();
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(/\/login/);
	expect(await page.evaluate((storageKey) => localStorage.getItem(storageKey), key)).toBeNull();

	// Switching account from the invitation itself is not an ordinary sign-out: the handoff is
	// what brings the invited person back to the same invitation.
	const guest = newPerson("guest");
	// The owner signed out above, so sign the owner back in before making the invitation.
	await page.getByLabel("Email").fill(workspace.person.email);
	await page.getByLabel("Password").fill(workspace.person.password);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await signUp(guestPage, newPerson("wrong-account"));
		await page.goto(`/${workspace.slug}/settings/members`);
		await waitForHydration(page);
		await page.getByLabel("Email address").fill(guest.email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		const link = await page.getByLabel("Invite link").inputValue();
		const invitationId = decodeURIComponent(new URL(link).hash.slice(1));

		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await guestPage.getByRole("button", { name: "Switch account" }).click();
		await expect(guestPage).toHaveURL(/\/login/);
		const kept = await guestPage.evaluate((storageKey) => localStorage.getItem(storageKey), key);
		expect(kept).toContain(invitationId);
		expect(kept).toContain("flow");
	} finally {
		await guestContext.close();
	}
});

test("opening an invitation twice keeps the second sign-up on the first flow", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const guest = newPerson("reopened-guest");
	await page.goto(`/${workspace.slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(guest.email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		await guestPage.goto(link);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		const signUpLink = await guestPage
			.getByRole("link", { name: "Create an account" })
			.getAttribute("href");
		if (!signUpLink) throw new Error("The invitation has no sign-up link");

		await guestPage.goto(signUpLink);
		await waitForHydration(guestPage);
		await guestPage.getByLabel("Name").fill(guest.name);
		await guestPage.getByLabel("Password").fill(guest.password);
		await guestPage.getByRole("button", { name: "Create account" }).click();
		await expect(guestPage.getByRole("button", { name: `Join ${workspace.name}` })).toBeVisible();
	} finally {
		await guestContext.close();
	}
});

test("interleaved invitation sign-ups return to their own invitation", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const first = newPerson("first-guest");
	const second = newPerson("second-guest");

	async function createInvite(email: string) {
		await page.goto(`/${workspace.slug}/settings/members`);
		await waitForHydration(page);
		await page.getByLabel("Email address").fill(email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		return page.getByLabel("Invite link").inputValue();
	}

	const firstLink = await createInvite(first.email);
	const secondLink = await createInvite(second.email);
	const firstId = decodeURIComponent(new URL(firstLink).hash.slice(1));
	const secondId = decodeURIComponent(new URL(secondLink).hash.slice(1));

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(firstLink);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		const firstSignUp = await guestPage
			.getByRole("link", { name: "Create an account" })
			.getAttribute("href");
		if (!firstSignUp) throw new Error("The first invitation has no sign-up link");

		await guestPage.goto(secondLink);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		const secondSignUp = await guestPage
			.getByRole("link", { name: "Create an account" })
			.getAttribute("href");
		if (!secondSignUp) throw new Error("The second invitation has no sign-up link");

		expect(firstSignUp).not.toBe(secondSignUp);
		expect(decodeURIComponent(firstSignUp)).toContain("flow=");
		expect(firstSignUp).not.toContain(encodeURIComponent(firstId));
		expect(secondSignUp).not.toContain(encodeURIComponent(secondId));

		await guestPage.goto(firstSignUp);
		await waitForHydration(guestPage);
		await guestPage.getByLabel("Name").fill(first.name);
		await guestPage.getByLabel("Password").fill(first.password);
		await guestPage.getByRole("button", { name: "Create account" }).click();

		const join = guestPage.getByRole("button", { name: `Join ${workspace.name}` });
		await expect(join).toBeVisible();
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${workspace.slug}(/|$)`));

		const left = await guestPage.evaluate(() =>
			localStorage.getItem("gateweave.mail.pendingInvitation"),
		);
		expect(left).not.toContain(firstId);
		expect(left).toContain(secondId);
	} finally {
		await guestContext.close();
	}
});

test("an invitation warns when local storage itself is unavailable", async ({ page, browser }) => {
	const workspace = await startWorkspace(page);
	await page.goto(`/${workspace.slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		await guestContext.addInitScript(() => {
			Object.defineProperty(window, "localStorage", {
				configurable: true,
				get() {
					throw new Error("storage blocked");
				},
			});
		});
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		await expect(guestPage.getByText("could not keep the invitation")).toBeVisible();
	} finally {
		await guestContext.close();
	}
});
