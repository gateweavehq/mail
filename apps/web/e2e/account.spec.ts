import { expect, newBrowserContext, test } from "./fixtures";
import { signUp, startWorkspace, unique, waitForHydration } from "./helpers";

// Changing a name and a password on the account page. What the server refuses, and why, is in
// test/account-changes.test.ts; these show what people see of it.

test("someone changes their name", async ({ page }) => {
	const { person } = await startWorkspace(page);
	await page.goto("/settings/account");
	await waitForHydration(page);

	const save = page.getByRole("button", { name: "Save name" });
	const field = page.getByLabel("Your name");
	await expect(field).toHaveValue(person.name);
	await expect(save).toBeDisabled();

	const name = unique("Renamed");
	await field.fill(`  ${name}  `);
	await save.click();
	await expect(page.getByText("Your name is changed.")).toBeVisible();
	await expect(field).toHaveValue(name);
	await expect(save).toBeDisabled();

	await page.reload();
	await expect(page.getByLabel("Your name")).toHaveValue(name);
});

test("someone changes their password, and only this browser stays signed in", async ({
	page,
	browser,
}) => {
	const person = await signUp(page);

	const elsewhereContext = await newBrowserContext(browser);
	try {
		const elsewhere = await elsewhereContext.newPage();
		const signIn = async (password: string) => {
			await elsewhere.goto("/login");
			await waitForHydration(elsewhere);
			await elsewhere.getByLabel("Email").fill(person.email);
			await elsewhere.getByLabel("Password").fill(password);
			await elsewhere.getByRole("button", { name: "Sign in", exact: true }).click();
		};
		await signIn(person.password);
		await expect(elsewhere).not.toHaveURL(/\/login/);

		await page.goto("/settings/account");
		await waitForHydration(page);
		await page.getByRole("button", { name: "Change password" }).click();
		const newPassword = "a-new-correct-horse";
		const fill = async (current: string, again: string) => {
			await page.getByLabel("Current password").fill(current);
			await page.getByLabel("New password", { exact: true }).fill(newPassword);
			await page.getByLabel("New password again").fill(again);
			await page.getByRole("button", { name: "Save password" }).click();
		};

		// Neither of these changes anything.
		await fill(person.password, "something-else-again");
		await expect(page.getByRole("alert")).toHaveText("The new passwords do not match.");
		await fill("not-the-password", newPassword);
		await expect(page.getByRole("alert")).toHaveText("That password is not right.");
		await elsewhere.goto("/");
		await expect(elsewhere).not.toHaveURL(/\/login/);

		await fill(person.password, newPassword);
		await expect(
			page.getByText("Your password is changed, and your other devices are signed out."),
		).toBeVisible();
		await expect(page.getByLabel("Current password")).toHaveCount(0);

		await elsewhere.goto("/");
		await expect(elsewhere).toHaveURL(/\/login/);

		await page.reload();
		await expect(page).toHaveURL(/\/settings\/account/);

		// The old password opens nothing now.
		await signIn(person.password);
		await expect(elsewhere.getByRole("alert")).toBeVisible();
		await expect(elsewhere).toHaveURL(/\/login/);
		await signIn(newPassword);
		await expect(elsewhere).not.toHaveURL(/\/login/);
	} finally {
		await elsewhereContext.close();
	}
});

test("someone signs out everywhere with no password, and a copy of their cookie stops working", async ({
	page,
	context,
	browser,
}) => {
	const person = await signUp(page);

	const elsewhereContext = await newBrowserContext(browser);
	const copyContext = await newBrowserContext(browser);
	try {
		// Whoever stole this browser's cookie has the same session as this browser.
		await copyContext.addCookies(await context.cookies());
		const copy = await copyContext.newPage();
		await copy.goto("/");
		await expect(copy).not.toHaveURL(/\/login/);

		const elsewhere = await elsewhereContext.newPage();
		const signIn = async (where: typeof elsewhere) => {
			await where.goto("/login");
			await waitForHydration(where);
			await where.getByLabel("Email").fill(person.email);
			await where.getByLabel("Password").fill(person.password);
			await where.getByRole("button", { name: "Sign in", exact: true }).click();
			await expect(where).not.toHaveURL(/\/login/);
		};
		await signIn(elsewhere);

		await page.goto("/settings/account");
		await waitForHydration(page);
		await page.evaluate(() => {
			window.localStorage.setItem(
				"gateweave.mail.pendingInvitation",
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
		});
		await page.getByRole("button", { name: "Sign out everywhere" }).click();
		await expect(
			page.getByRole("heading", { name: "You are signed out everywhere" }),
		).toBeVisible();
		expect(
			await page.evaluate(() => window.localStorage.getItem("gateweave.mail.pendingInvitation")),
		).toBeNull();

		for (const device of [elsewhere, copy]) {
			await device.goto("/");
			await expect(device).toHaveURL(/\/login/);
		}

		await page.getByRole("link", { name: "Back to sign-in" }).click();
		await expect(page).toHaveURL(/\/login/);
		await signIn(page);
	} finally {
		await elsewhereContext.close();
		await copyContext.close();
	}
});

test("a reset link keeps its token in the fragment and opens the form", async ({ page }) => {
	const requests: string[] = [];
	page.on("request", (request) => requests.push(request.url()));

	await page.goto("/reset-password#e2e-reset-token");
	await waitForHydration(page);

	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Change password" })).toBeEnabled();
	expect(requests.join("\n")).not.toContain("e2e-reset-token");
});

test("the reset form submits the current fragment, not a query token", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password?token=query-token#first-fragment-token");
	await waitForHydration(page);
	await page.evaluate(() => {
		window.location.hash = "current-fragment-token";
	});
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]).toMatchObject({ token: "current-fragment-token" });
});

test("a fresh reset fragment replaces the last link's outcome", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "expired-fragment-token") {
			await route.fulfill({
				status: 400,
				contentType: "application/json",
				body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
			});
			return;
		}
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#expired-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();

	await page.evaluate(() => {
		window.location.hash = "fresh-fragment-token";
	});
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("another-new-password");
	await page.getByLabel("Repeat it").fill("another-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(2);
	expect(posts[1]).toMatchObject({ token: "fresh-fragment-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("a reset visit without a token becomes an invalid link", async ({ page }) => {
	await page.goto("/reset-password");
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
});

test("a reset response for a replaced token does not end the new link", async ({ page }) => {
	const posts: unknown[] = [];
	let releaseFirst!: () => void;
	const firstAnswered = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "replaced-fragment-token") await firstAnswered;
		await route.fulfill(
			body.token === "replaced-fragment-token"
				? {
						status: 400,
						contentType: "application/json",
						body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
					}
				: { status: 200, contentType: "application/json", body: "{}" },
		);
	});

	await page.goto("/reset-password#replaced-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect.poll(() => posts.length).toBe(1);

	await page.evaluate(() => {
		window.location.hash = "fresh-fragment-token";
	});
	const firstResponse = page.waitForResponse("**/api/auth/reset-password");
	releaseFirst();
	await firstResponse;

	// The held error belongs to the replaced link; the new link stays a form, with empty fields.
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
	await expect(page.getByLabel("Repeat it")).toHaveValue("");
	await page.getByLabel("New password", { exact: true }).fill("another-new-password");
	await page.getByLabel("Repeat it").fill("another-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(2);
	expect(posts[1]).toMatchObject({ token: "fresh-fragment-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("a reset success for a replaced token does not complete the new link", async ({ page }) => {
	const posts: unknown[] = [];
	let releaseFirst!: () => void;
	const firstAnswered = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "replaced-success-token") await firstAnswered;
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#replaced-success-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect.poll(() => posts.length).toBe(1);

	await page.evaluate(() => {
		window.location.hash = "fresh-fragment-token";
	});
	const firstResponse = page.waitForResponse("**/api/auth/reset-password");
	releaseFirst();
	await firstResponse;

	// The held success belongs to the replaced link; the new link must not inherit it.
	await expect(page.getByRole("heading", { name: "Password changed" })).not.toBeVisible();
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
});

test("the reset form submits the fragment the browser shows at submission time", async ({
	page,
}) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#older-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");

	// The fragment moves on and the form is sent in the same task: neither the hashchange
	// listener nor React has run yet, so only a live read can name the new link.
	await page.evaluate(() => {
		window.location.hash = "submitted-fragment-token";
		(document.querySelector("form") as HTMLFormElement | null)?.requestSubmit();
	});

	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]).toMatchObject({ token: "submitted-fragment-token" });
});

test("a reset submit with no token left keeps the form usable", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#dropped-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");

	// The fragment is dropped without a hashchange, so the page still shows the form, but
	// there is nothing left to submit: no fragment, no query token.
	await page.evaluate(() => {
		window.history.replaceState(null, "", window.location.pathname);
	});
	await page.getByRole("button", { name: "Change password" }).click();

	// Nothing was sent, and the early return left nothing locked.
	await expect(page.getByRole("button", { name: "Change password" })).toBeEnabled();
	await page.waitForTimeout(500);
	expect(posts).toHaveLength(0);
});

test("a legacy reset link still submits its query token", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password?token=legacy-query-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]).toMatchObject({ token: "legacy-query-token" });
});
