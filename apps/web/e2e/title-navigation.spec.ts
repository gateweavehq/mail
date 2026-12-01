import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

test("titles follow workspace settings and fall back for a missing page", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await expect(page).toHaveTitle("Members · Gateweave Mail");

	await page
		.getByRole("navigation", { name: "Settings" })
		.getByRole("link", { name: "Domains" })
		.click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/settings/domains$`));
	await expect(page).toHaveTitle("Domains · Gateweave Mail");

	const response = await page.goto(`/${slug}/settings/missing-title-test-page`);
	expect(response?.status()).toBe(404);
	await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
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
