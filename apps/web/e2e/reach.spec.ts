import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

// What can be done with the keyboard alone, and where the focus is after each step.

test("the page someone goes to takes the focus at its heading, and the sidebar can be skipped", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	// A full load is the browser's: nothing is moved.
	await expect(page.locator("body")).toBeFocused();
	await page.keyboard.press("Tab");
	const skip = page.getByRole("button", { name: "Skip to content" });
	await expect(skip).toBeFocused();
	await expect(skip).toBeInViewport({ ratio: 1 });
	await page.keyboard.press("Enter");
	await expect(page.getByRole("main")).toBeFocused();

	await page.getByRole("navigation", { name: "Settings" }).getByText("Webhooks").press("Enter");
	await expect(page).toHaveURL(/\/settings\/webhooks$/);
	await expect(page.getByRole("heading", { name: "Webhooks" })).toBeFocused();
});

test("on a phone the menu gives the focus back, or to the page it led to", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 700 });
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	const menu = page.getByRole("complementary");
	const open = page.getByRole("button", { name: "Open menu", includeHidden: true });
	await expect(open).toHaveAttribute("aria-expanded", "false");
	await open.focus();
	await page.keyboard.press("Enter");
	await expect(open).toHaveAttribute("aria-expanded", "true");
	await expect(menu.locator(":focus")).toHaveCount(1);
	await expect(page.locator("[inert] main")).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await expect(open).toBeFocused();

	await page.keyboard.press("Enter");
	await menu.locator(`a[href="/${slug}"]`).first().press("Enter");
	await expect(menu).toHaveCount(0);
	await expect(page.locator(":focus")).toHaveRole("heading");
});

test("a dialog gives the focus back to the menu it was opened from, and to a heading once its row is gone", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill("Sorter");
	await page.getByLabel("Agent name").press("Enter");
	const more = page.getByRole("button", { name: "More for Sorter" });
	await more.focus();
	await page.keyboard.press("Enter");
	await page.getByRole("menuitem", { name: "Delete agent" }).press("Enter");
	const dialog = page.getByRole("dialog");
	await expect(dialog).toBeVisible();
	// The menu is still closing for a moment, and gives the focus to its button as it goes.
	await expect(page.getByRole("menu")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(more).toBeFocused();

	await page.keyboard.press("Enter");
	await page.getByRole("menuitem", { name: "Delete agent" }).press("Enter");
	await dialog.getByRole("button", { name: /^Delete/ }).press("Enter");
	await expect(dialog).toHaveCount(0);
	await expect(more).toHaveCount(0);
	await expect(page.locator(":focus")).toHaveRole("heading");
});

test("what a form was refused for is said with its field", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/domains`);
	await waitForHydration(page);
	const name = page.getByLabel("Domain name");
	await expect(name).not.toHaveAttribute("aria-invalid");
	await name.fill("not a domain");
	await name.press("Enter");
	const alert = page.getByRole("alert");
	await expect(alert).toBeVisible();
	// The server can also refuse for a limit or not answer, so the field is not called wrong.
	await expect(name).not.toHaveAttribute("aria-invalid");
	await expect(name).toHaveAccessibleDescription(await alert.innerText());
});
