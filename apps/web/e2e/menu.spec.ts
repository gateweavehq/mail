import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

test("on a phone the closed menu is out of reach of the keyboard", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 700 });
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	const menu = page.getByRole("complementary");
	await expect(menu).toHaveCount(0);
	await page.keyboard.press("Tab");
	await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();

	await page.keyboard.press("Enter");
	await expect(menu.getByRole("link").first()).toBeInViewport({ ratio: 1 });
	await page.getByRole("button", { name: "Close menu" }).click({ position: { x: 380, y: 300 } });
	await expect(menu).toHaveCount(0);

	await page.setViewportSize({ width: 1024, height: 700 });
	await expect(menu.getByRole("link").first()).toBeInViewport({ ratio: 1 });
});
