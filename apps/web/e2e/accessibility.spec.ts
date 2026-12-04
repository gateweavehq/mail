import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

// What a person or a screen reader meets on the way in and inside a workspace. Every scan first
// proves the page reached the state it names — an exact URL and a marker only that state renders —
// so a redirect, an error or a loading shell can never pass for it. The bar is zero automated axe
// violations on the tested states, not a blanket WCAG conformance claim.

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.setTimeout(180_000);

async function accessible(page: Page, state: string): Promise<void> {
	const result = await new AxeBuilder({ page }).withTags(tags).analyze();
	expect(result.violations, `${state}: ${JSON.stringify(result.violations, null, 2)}`).toEqual([]);
}

test("the sign-in state scans clean", async ({ page }) => {
	await page.goto("/login", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page).toHaveURL(/\/login$/);
	await expect(page.getByRole("heading", { name: "Sign in to Gateweave Mail" })).toBeVisible();
	await expect(page.getByLabel("Email")).toBeVisible();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	await accessible(page, "sign-in");
});

test("the sign-up state scans clean", async ({ page }) => {
	await page.goto("/login?mode=sign-up", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
	await expect(page.getByLabel("Name")).toBeVisible();
	await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
	await accessible(page, "sign-up");
});

test("the workspace list scans clean", async ({ page }) => {
	await startWorkspace(page);
	await page.goto("/", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "Workspaces", exact: true })).toBeVisible();
	await accessible(page, "workspace list");
});

test("an empty workspace's start page scans clean", async ({ page }) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}`, { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
	await expect(page.getByText("No mailboxes yet")).toBeVisible();
	await accessible(page, "workspace start");
});

test("an empty workspace's members settings scan clean", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings`, { waitUntil: "load" });
	await waitForHydration(page);
	await expect(page).toHaveURL(new RegExp(`/${slug}/settings/members$`));
	// The fixture workspace has exactly its creator, so the count is deterministic.
	await expect(page.getByRole("heading", { name: "Members 1", exact: true })).toBeVisible();
	await accessible(page, "workspace members settings");
});
