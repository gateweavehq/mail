import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { startWorkspace, unique, waitForHydration } from "./helpers";

const dnsStandIn = `http://localhost:${(Number(process.env.MAIL_E2E_PORT) || 4752) + 20}`;

// The archive is sealed by the export's own code, as a person's would be.
const { encryptArchive } = (await import(
	/* @vite-ignore */ new URL("../../../scripts/agentic-inbox/envelope.mjs", import.meta.url).href
)) as { encryptArchive: (archive: unknown, publicPem: string) => unknown };

/** A workspace with a proved domain, "Support" holding help@ and "sales" holding no address. */
async function workspaceWithMailboxes(page: Page, baseURL: string | undefined) {
	const { slug } = await startWorkspace(page);
	const domain = `${unique("import")}.example.com`;
	const change = async (action: object) => {
		const response = await page.request.post(`/api/directory/${slug}`, {
			headers: { origin: baseURL ?? "" },
			data: action,
		});
		expect(response.ok(), `${JSON.stringify(action)}: ${await response.text()}`).toBe(true);
	};
	const read = async () =>
		(await (await page.request.get(`/api/directory/${slug}`)).json()) as {
			domains: { id: string; proof: { value: string } | null }[];
			mailboxes: { id: string; name: string }[];
		};
	await change({ action: "add-domain", name: domain });
	const [added] = (await read()).domains;
	const set = await page.request.post(`${dnsStandIn}/records`, {
		data: { domain, txt: [added?.proof?.value], mx: ["route1.mx.cloudflare.net"] },
	});
	expect(set.ok()).toBe(true);
	await change({ action: "check-domain", id: added?.id });
	await change({ action: "add-mailbox", name: "Support" });
	await change({ action: "add-mailbox", name: "sales" });
	const mailboxes = (await read()).mailboxes;
	const support = mailboxes.find((m) => m.name === "Support");
	const sales = mailboxes.find((m) => m.name === "sales");
	await change({
		action: "add-address",
		domainId: added?.id,
		mailboxId: support?.id,
		localPart: "help",
		expiresInDays: null,
	});
	return { slug, domain, support: support?.id ?? "", sales: sales?.id ?? "" };
}

function mailbox(email: string, subjects: string[]) {
	const bytes = Buffer.from("made-up itinerary");
	return {
		id: `old-${email}`,
		email,
		folders: [{ id: "inbox", name: "Inbox", messageCount: subjects.length }],
		records: subjects.map((subject, i) => {
			const list = {
				id: `m${i}`,
				folder_id: "inbox",
				subject,
				sender: "visitor@example.com",
				recipient: email,
				cc: null,
				bcc: null,
				// Agentic Inbox can leave out the zone. A reader far from the server must see the same moment.
				date: "2026-01-01T00:30:00",
				read: true,
				starred: false,
				thread_id: null,
				snippet: subject,
			};
			return {
				list,
				detail: {
					...list,
					body: `<p>${subject}, made up for this test</p>`,
					in_reply_to: null,
					email_references: null,
					message_id: null,
					raw_headers: null,
					attachments:
						i === 0
							? [
									{
										id: "file",
										email_id: list.id,
										filename: "itinerary.txt",
										mimetype: "text/plain",
										size: bytes.length,
										actual_size: bytes.length,
										content_id: null,
										disposition: "attachment",
										sha256: createHash("sha256").update(bytes).digest("hex"),
										base64: bytes.toString("base64"),
									},
								]
							: [],
				},
			};
		}),
	};
}

function archiveFiles(domain: string) {
	const keys = generateKeyPairSync("rsa", {
		modulusLength: 3072,
		publicKeyEncoding: { type: "spki", format: "pem" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	});
	const other = generateKeyPairSync("rsa", {
		modulusLength: 3072,
		publicKeyEncoding: { type: "spki", format: "pem" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	});
	const archive = {
		format: "gateweave-agentic-inbox-source",
		version: 1,
		upstream: "cloudflare/agentic-inbox@48039bb6785af34e592c2966f87cde2b255c4c80",
		mailboxes: [
			mailbox(`help@${domain}`, ["Old booking question", "Old thank-you note"]),
			mailbox(`sales@${domain}`, ["Old group quote"]),
		],
	};
	const folder = mkdtempSync(join(tmpdir(), "mail-import-"));
	const files = {
		archive: join(folder, "source-archive.enc.json"),
		key: join(folder, "private.pem"),
		wrongKey: join(folder, "other.pem"),
	};
	writeFileSync(files.archive, JSON.stringify(encryptArchive(archive, keys.publicKey)));
	writeFileSync(files.key, keys.privateKey);
	writeFileSync(files.wrongKey, other.privateKey);
	return files;
}

async function openArchive(page: Page, slug: string, archive: string, key: string) {
	await page.goto(`/${slug}/settings/import`);
	await waitForHydration(page);
	await page.getByLabel("Archive").setInputFiles(archive);
	await page.getByLabel("Private key").setInputFiles(key);
	await page.getByRole("button", { name: "Open archive" }).click();
}

test.use({ timezoneId: "Asia/Tokyo" });

test("an Agentic Inbox archive is imported from Settings, and importing it again changes nothing", async ({
	page,
	baseURL,
}) => {
	const { slug, domain, support, sales } = await workspaceWithMailboxes(page, baseURL);
	const files = archiveFiles(domain);

	// A key the archive was not made for opens nothing, and says so.
	await openArchive(page, slug, files.archive, files.wrongKey);
	await expect(page.getByRole("alert")).toHaveText(
		"The key does not open this archive, or the archive was changed after export.",
	);

	await openArchive(page, slug, files.archive, files.key);
	const help = page.getByRole("listitem").filter({ hasText: `help@${domain}` });
	const salesRow = page.getByRole("listitem").filter({ hasText: `sales@${domain}` });
	// The mailbox holding the address, and the one named like it, are chosen already.
	await expect(help.getByLabel("Into")).toHaveValue(support);
	await expect(salesRow.getByLabel("Into")).toHaveValue(sales);
	await expect(help).toContainText("2 messages, 1 folders, 1 files");
	await expect(help).toContainText("holds no imported history yet");
	await expect(page.getByText("3 messages, 2 folders and 2 files in all")).toBeVisible();
	await expect(
		page.getByText(/at most 8 MiB, 500 messages, 500 folders and 1,000 files/),
	).toBeVisible();

	await page.getByRole("button", { name: "Import", exact: true }).click();
	await expect(
		page.getByText("Done: every mailbox you chose holds the archive's mail."),
	).toBeVisible();
	await expect(help).toContainText("Done: imported and read back.");
	await expect(salesRow).toContainText("Done: imported and read back.");

	// Again, from the start, as after a fault: nothing is written twice.
	let writes = 0;
	page.on("request", (request) => {
		if (request.method() === "POST" && request.url().endsWith("/history")) writes++;
	});
	await openArchive(page, slug, files.archive, files.key);
	await expect(help).toContainText("The mailbox already holds exactly this.");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await expect(
		page.getByText("Done: every mailbox you chose holds the archive's mail."),
	).toBeVisible();
	await expect(help).toContainText("Done: it already held exactly this, read back.");
	expect(writes).toBe(0);

	// The mail is where a person looks for it.
	await page.goto(`/${slug}/mailboxes/${support}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: "Imported history" }).click();
	await expect(page.getByRole("link", { name: /Old booking question/ })).toBeVisible();
	await expect(page.getByRole("link", { name: /Old group quote/ })).toHaveCount(0);
	await page.reload();
	await waitForHydration(page);
	const date = page.getByRole("link", { name: /Old booking question/ }).locator("time");
	await expect(date).toHaveAttribute("datetime", "2026-01-01T00:30:00.000Z");
});
