import { expect, newBrowserContext, test } from "./fixtures";
import { newPerson, startWorkspace, waitForHydration } from "./helpers";

test("titles follow workspace settings and fall back for a missing page", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await expect(page).toHaveTitle("Members · Gateweave Mail");
	await page.evaluate(() => Object.defineProperty(window, "mailTitleProbe", { value: true }));

	await page
		.getByRole("navigation", { name: "Settings" })
		.getByRole("link", { name: "Domains" })
		.click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/settings/domains$`));
	await expect(page).toHaveTitle("Domains · Gateweave Mail");

	await page.evaluate((path) => {
		window.history.pushState(null, "", path);
	}, `/${slug}/settings/missing-title-test-page`);
	await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
	expect(await page.evaluate(() => Reflect.get(window, "mailTitleProbe"))).toBe(true);
	await expect(page).toHaveTitle("Gateweave Mail");
});

test("falls back to the product title after leaving an expired fragment invitation", async ({
	page,
}) => {
	await page.goto("/invite#synthetic-expired-invitation");
	await expect(
		page.getByRole("heading", { name: "This invitation is no longer valid" }),
	).toBeVisible();
	await expect(page).toHaveTitle("Invitation · Gateweave Mail");
	await page.evaluate(() => Object.defineProperty(window, "mailTitleProbe", { value: true }));
	await page.getByRole("link", { name: "Go to Gateweave Mail" }).click();
	await expect(page).toHaveURL(/\/login(?:\?|$)/);
	expect(await page.evaluate(() => Reflect.get(window, "mailTitleProbe"))).toBe(true);
	await expect(page).toHaveTitle("Gateweave Mail");
});

test("falls back to the invitation title when its fragment becomes malformed", async ({
	browser,
	page,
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
		await expect(guestPage.getByRole("heading", { name: `Join ${name}` })).toBeVisible();
		await expect(guestPage).toHaveTitle(`Join ${name} · Gateweave Mail`);

		await guestPage.evaluate(() => {
			window.location.hash = "malformed/invitation";
		});
		await expect(
			guestPage.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toBeVisible();
		await expect(guestPage).toHaveTitle("Invitation · Gateweave Mail");
	} finally {
		await guestContext.close();
	}
});
