import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { accessible } from "./accessible";
import { expect, test } from "./fixtures";
import { createWorkspace, startWorkspace, waitForHydration } from "./helpers";

const callback = "http://127.0.0.1:47199/callback";

async function mailbox(page: Page, slug: string, name: string) {
	const result = await page.request.post(`/api/directory/${slug}`, {
		headers: { origin: new URL(page.url()).origin },
		data: { action: "add-mailbox", name },
	});
	expect(result.ok(), `create mailbox: ${result.status()}`).toBe(true);
}

// An actual signed authorization request, stopped at the local callback. No token exchange.
async function connect(page: Page) {
	const origin = new URL(page.url()).origin;
	const registration = await page.request.post("/api/auth/oauth2/register", {
		headers: { origin },
		data: {
			client_name: "Codex",
			redirect_uris: [callback],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		},
	});
	expect(registration.status()).toBe(201);
	const client = (await registration.json()) as { client_id: string };
	const query = new URLSearchParams({
		client_id: client.client_id,
		redirect_uri: callback,
		response_type: "code",
		resource: `${origin}/mcp`,
		scope: "mail offline_access",
		state: randomBytes(16).toString("hex"),
		code_challenge: randomBytes(32).toString("base64url"),
		code_challenge_method: "S256",
	});
	await page.route(`${callback}**`, (route) =>
		route.fulfill({ contentType: "text/plain", body: "Returned to the client" }),
	);
	await page.goto(`/api/auth/oauth2/authorize?${query}`);
	await expect(page.getByRole("heading", { name: "Connect Codex" })).toBeVisible();
}

test("workspace choice, reversible mailbox presets and a scoped review on mobile", async ({
	page,
}) => {
	const first = await startWorkspace(page);
	await mailbox(page, first.slug, "Private");
	await page.goto("/");
	await waitForHydration(page);
	const second = await createWorkspace(page);
	const boxes = [
		"Bookings",
		"Support",
		"Social",
		"Marketing",
		"Orders",
		"Alerts",
		"Staff",
		"Privacy",
	];
	for (const name of boxes) await mailbox(page, second.slug, name);
	await page.setViewportSize({ width: 375, height: 812 });
	await connect(page);
	const picker = page.getByRole("group", { name: "Choose a workspace" });
	const review = page.getByRole("button", { name: "Review access" });
	await expect(picker).toBeVisible();
	await accessible(page, "choose a workspace");
	await expect(review).toHaveCount(0);
	await expect(page.getByRole("checkbox")).toHaveCount(0);
	await picker.getByRole("button", { name: first.name }).click();
	await page.getByRole("checkbox", { name: "Send from Private" }).check();
	await expect(page.getByRole("checkbox", { name: "Read Private" })).toBeChecked();
	await page.getByLabel("Messages per day").fill("1000");
	await page.getByLabel("Require approval").uncheck();
	await page.getByRole("button", { name: "Change workspace" }).click();
	await picker.getByRole("button", { name: second.name }).click();
	await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
	await expect(page.getByLabel("Send from Private")).toHaveCount(0);
	await page.getByLabel("Agent name").fill("Travel assistant");
	await page.getByRole("button", { name: "Read & send" }).click();
	await expect(page.getByLabel("Messages per day")).toHaveValue("0");
	await expect(page.getByLabel("Require approval")).toBeChecked();
	await expect(page.getByText("8 read · 8 send")).toBeVisible();
	await accessible(page, "mailbox access");
	await page.getByRole("button", { name: "Show all 8 mailboxes" }).click();
	await expect(page.getByRole("checkbox", { name: /^Send from /, checked: true })).toHaveCount(8);
	await page.getByRole("checkbox", { name: "Read Support" }).uncheck();
	await expect(page.getByRole("checkbox", { name: "Send from Support" })).not.toBeChecked();
	await page.getByRole("button", { name: "Clear all" }).click();
	await expect(page.getByText("0 read · 0 send")).toBeVisible();
	const undo = page.getByRole("button", { name: "Undo last bulk change" });
	await undo.click();
	await expect(page.getByText("7 read · 7 send")).toBeVisible();
	await expect(page.getByLabel("Read Support")).not.toBeChecked();
	await expect(undo).toHaveCount(0);
	await page.getByRole("button", { name: "Read only" }).click();
	const search = page.getByLabel("Filter mailboxes");
	await search.fill("SOC");
	await page.getByRole("button", { name: "Read & send" }).click();
	await expect(page.getByText("8 read · 1 send")).toBeVisible();
	await undo.click();
	await expect(page.getByText("8 read · 0 send")).toBeVisible();
	await page.getByRole("button", { name: "Read & send" }).click();
	await search.clear();
	await page.getByLabel("Messages per day").fill("1001");
	await review.click();
	const limit = page.getByLabel("Messages per day");
	await expect(page.getByRole("alert")).toContainText("Check the daily limit");
	await expect(limit).toBeFocused();
	await expect(limit).toHaveAttribute("aria-invalid", "true");
	await expect(limit).toHaveAccessibleDescription(/^Check the daily limit/);
	await limit.fill("20");
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await review.click();
	const edit = page.getByRole("button", { name: "Edit access" });
	await expect(edit).toBeVisible();
	await expect(page.getByRole("heading", { name: second.name })).toBeVisible();
	await expect(page.getByText("Travel assistant")).toBeVisible();
	await expect(page.getByRole("list", { name: "Read & send" }).getByRole("listitem")).toHaveText([
		"Social",
	]);
	await expect(page.getByRole("list", { name: "Read only" }).getByRole("listitem")).toHaveCount(7);
	await expect(page.getByText("Approval required.", { exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await edit.click();
	// The button pressed went with the step before.
	await expect(page.getByRole("heading", { name: /^Connect / })).toBeFocused();
	await expect(page.getByLabel("Messages per day")).toHaveValue("20");
	await page.getByRole("button", { name: "Show all 8 mailboxes" }).click();
	await expect(page.getByLabel("Send from Social")).toBeChecked();
	await page.getByRole("button", { name: "Read only" }).click();
	await review.click();
	await expect(page.getByText("This agent cannot send mail.")).toBeVisible();
	await expect(page.getByRole("list", { name: "Read only" }).getByRole("listitem")).toHaveCount(8);
	// An unavailable workspace must not trap someone in the editor or prevent denial.
	const options = "**/api/auth/oauth2/agent-setup-options";
	for (const response of [
		{ status: 503, json: { message: "Unavailable" } },
		{ status: 200, json: { workspaces: [] } },
	]) {
		await page.route(options, (route) => route.fulfill(response), { times: 1 });
		await edit.click();
		await expect(
			page.getByText(
				response.status === 503 ? /Couldn’t load your workspaces/ : /Only a workspace owner/,
			),
		).toBeVisible();
		await page.getByRole("button", { name: "Cancel changes" }).click();
		await expect(page.getByText("This agent cannot send mail.")).toBeVisible();
	}
	await page.getByRole("button", { name: "Deny" }).click();
	await expect(page).toHaveURL(/callback\?.*error=access_denied/);
});

test("one workspace is preselected and independent sending is explicit before approval", async ({
	page,
}) => {
	const workspace = await startWorkspace(page);
	await mailbox(page, workspace.slug, "Support");
	await connect(page);
	await page.getByRole("button", { name: "Read & send" }).click();
	await expect(page.getByText(/Sending is off at 0/)).toBeVisible();
	await page.getByLabel("Messages per day").fill("20");
	await page.getByLabel("Require approval").uncheck();
	await page.getByRole("button", { name: "Read only" }).click();
	await expect(page.getByLabel("Messages per day")).toHaveCount(0);
	await page.getByRole("button", { name: "Read & send" }).click();
	await expect(page.getByLabel("Messages per day")).toHaveValue("20");
	await expect(page.getByLabel("Require approval")).not.toBeChecked();
	await page.getByLabel("Send from Support").uncheck();
	await page.getByLabel("Send from Support").check();
	await expect(page.getByLabel("Messages per day")).toHaveValue("20");
	await expect(page.getByLabel("Require approval")).not.toBeChecked();
	await expect(page.getByText(/people who wrote to a mailbox it can read/)).toBeVisible();
	await page.getByRole("button", { name: "Review access" }).click();
	await expect(page.getByText("No approval required.", { exact: true })).toBeVisible();
	await expect(page.getByText(/up to 20 messages a day/)).toBeVisible();
	await expect(page.getByText(/Allowed addresses and domains/)).toBeVisible();
	await accessible(page, "review agent access");
	await expect(page.getByRole("heading", { name: workspace.name })).toBeVisible();
	await page.getByRole("button", { name: "Create agent and allow" }).click();
	await expect(page).toHaveURL(/callback\?.*code=/);
});

test("a removed mailbox blocks approval and can be dropped on a fresh review", async ({ page }) => {
	const workspace = await startWorkspace(page);
	await mailbox(page, workspace.slug, "Remaining");
	await mailbox(page, workspace.slug, "Temporary");
	await connect(page);
	await page.getByRole("button", { name: "Read only" }).click();
	await page.getByRole("button", { name: "Review access" }).click();
	const allow = page.getByRole("button", { name: "Create agent and allow" });
	await expect(allow).toBeEnabled();

	const url = `/api/directory/${workspace.slug}`;
	const response = await page.request.get(url);
	expect(response.ok()).toBe(true);
	const directory = (await response.json()) as { mailboxes: { id: string; name: string }[] };
	const removed = directory.mailboxes.find((box) => box.name === "Temporary");
	if (!removed) throw new Error("Missing test mailbox");
	const deletion = await page.request.post(url, {
		headers: { origin: new URL(page.url()).origin },
		data: { action: "remove-mailbox", id: removed.id },
	});
	expect(deletion.ok()).toBe(true);
	await page.reload();
	await expect(page.getByText("A selected mailbox is no longer available.")).toBeVisible();
	await expect(allow).toBeDisabled();
	await expect(page.getByRole("list", { name: "Read only" }).getByRole("listitem")).toHaveText([
		"Remaining",
	]);
	await page.getByRole("button", { name: "Edit access" }).click();
	await expect(page.getByLabel("Read Remaining")).toBeChecked();
	await expect(page.getByLabel("Read Temporary")).toHaveCount(0);
	await page.getByRole("button", { name: "Review access" }).click();
	await expect(allow).toBeEnabled();
	await expect(page.getByText("A selected mailbox is no longer available.")).toHaveCount(0);
	await page.getByRole("button", { name: "Deny" }).click();
	await expect(page).toHaveURL(/callback\?.*error=access_denied/);
});
