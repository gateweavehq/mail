import { expect, test } from "./fixtures";
import { signUp, waitForHydration } from "./helpers";

// Deleting an account on the account page, and what it leaves behind in this browser.

test("a deleted account clears invitation handoffs, a failed delete keeps them", async ({
	page,
}) => {
	const person = await signUp(page);
	await page.goto("/settings/account");
	await waitForHydration(page);

	const key = "gateweave.mail.pendingInvitation";
	const seed = () =>
		page.evaluate((storageKey) => {
			window.localStorage.setItem(
				storageKey,
				JSON.stringify({
					invitations: {
						"pending-invitation": {
							expiresAt: Date.now() + 60_000,
							updatedAt: Date.now(),
							flow: "pending-flow",
						},
					},
				}),
			);
		}, key);
	const read = () => page.evaluate((storageKey) => window.localStorage.getItem(storageKey), key);

	// A wrong password leaves everything as it was, including the invitation handoff.
	await seed();
	await page.getByRole("button", { name: "Delete account" }).click();
	await page.getByLabel("Your password").fill("not-the-password");
	await page.getByRole("button", { name: "Delete my account" }).click();
	await expect(page.getByRole("alert")).toBeVisible();
	expect(await read()).toContain("pending-invitation");

	await page.getByLabel("Your password").fill(person.password);
	await page.getByRole("button", { name: "Delete my account" }).click();
	await expect(page.getByRole("heading", { name: "Your account is deleted" })).toBeVisible();
	expect(await read()).toBeNull();
});
