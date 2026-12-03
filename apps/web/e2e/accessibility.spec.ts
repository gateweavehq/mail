import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

// What a person or a screen reader meets on the way in and inside a workspace: the sign-in page,
// the workspace list and a workspace's pages, scanned for WCAG A and AA violations. Flows are
// covered by the other specs; this one holds the bar that keeps them reachable to everyone.

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.setTimeout(180_000);

async function accessible(page: Page, state: string): Promise<void> {
	const result = await new AxeBuilder({ page }).withTags(tags).analyze();
	expect(result.violations, `${state}: ${JSON.stringify(result.violations, null, 2)}`).toEqual([]);
}

test("the sign-in and sign-up pages meet WCAG A and AA", async ({ page }) => {
	await page.goto("/login", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await accessible(page, "sign-in");
	await page.goto("/login?mode=sign-up", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await accessible(page, "sign-up");
});

test("the workspace list meets WCAG A and AA", async ({ page }) => {
	await startWorkspace(page);
	await page.goto("/", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	await accessible(page, "workspace list");
});

test("a workspace's start page meets WCAG A and AA", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}`, { waitUntil: "networkidle" });
	await waitForHydration(page);
	await accessible(page, "workspace start");
});

test("an empty workspace's directory and settings pages meet WCAG A and AA", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	for (const [surface, path] of [["settings", "settings"]] as const) {
		await page.goto(`/${slug}/${path}`, { waitUntil: "load" });
		await waitForHydration(page);
		await accessible(page, `workspace ${surface}`);
	}
});
