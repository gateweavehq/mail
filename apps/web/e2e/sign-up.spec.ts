import { expect, newBrowserContext, test } from "./fixtures";
import { newPerson, signUp, startWorkspace, waitForHydration } from "./helpers";

// What every page's policy could break without any other suite noticing: `nothingRefused` in
// fixtures.ts fails any of these if a page was refused something.

test("someone signs up, starts a workspace and sees that it has no mailboxes", async ({ page }) => {
	const { name } = await startWorkspace(page);
	await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No mailboxes yet" })).toBeVisible();
	await expect(page.getByText("write new mail in plain text", { exact: false })).toBeVisible();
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
