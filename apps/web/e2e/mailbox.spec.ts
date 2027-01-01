import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32 } from "node:zlib";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect, newBrowserContext, test } from "./fixtures";
import { newPerson, startWorkspace, unique, waitForHydration } from "./helpers";

// The app reads this resolver from `DNS_RESOLVER_URL`, which `server.mjs` sets to the same port,
// and Resend's API from `RESEND_API_URL`, the port after.
const dnsStandIn = `http://localhost:${(Number(process.env.MAIL_E2E_PORT) || 4752) + 20}`;
const resendStandIn = `http://localhost:${(Number(process.env.MAIL_E2E_PORT) || 4752) + 21}`;
/** A key the Resend stand-in takes, as one that may only send. */
const RESEND_STAND_IN_KEY = "re_e2eSendingOnly_0123456789";

/** A new workspace with a proved domain and a mailbox, "Support", that has an address there. */
async function supportMailbox(page: Page, request: APIRequestContext, baseURL: string | undefined) {
	const { slug, person } = await startWorkspace(page);
	// Unique even for tests that start in the same millisecond: a domain two workspaces prove is
	// the later one's, and the first test would find it gone.
	const domain = `${unique("inbox")}.example.com`;

	// The directory is set up through its API, which `directory.spec.ts` covers through the page.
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
			mailboxes: { id: string }[];
		};
	await change({ action: "add-domain", name: domain });
	const [added] = (await read()).domains;
	const set = await request.post(`${dnsStandIn}/records`, {
		data: { domain, txt: [added?.proof?.value], mx: ["route1.mx.cloudflare.net"] },
	});
	expect(set.ok()).toBe(true);
	await change({ action: "check-domain", id: added?.id });
	await change({ action: "add-mailbox", name: "Support" });
	const [box] = (await read()).mailboxes;
	await change({
		action: "add-address",
		domainId: added?.id,
		mailboxId: box?.id,
		localPart: "help",
		expiresInDays: null,
	});

	// Delivered as Email Routing would, through the local runtime's stand-in for it.
	const to = `help@${domain}`;
	const deliver = async (from: string, lines: string[]) => {
		const answer = await request.post(
			`/cdn-cgi/local/email?from=${from}&to=${encodeURIComponent(to)}`,
			{ data: lines.join("\r\n") },
		);
		expect(answer.status()).toBe(200);
	};
	return { slug, person, mailboxId: box?.id ?? "", to, domain, deliver };
}

test("imported mail can be searched and opened from its separate history", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to } = await supportMailbox(page, request, baseURL);
	const organizations = (await (await page.request.get("/api/auth/organization/list")).json()) as {
		id: string;
		slug: string;
	}[];
	const workspaceId = organizations.find((organization) => organization.slug === slug)?.id;
	expect(workspaceId).toBeTruthy();
	const message = {
		id: "old-message",
		folder_id: "inbox",
		subject: "Archived booking",
		sender: "visitor@example.com",
		recipient: to,
		cc: null,
		bcc: null,
		date: "2026-01-01T10:00:00.000Z",
		read: true,
		starred: false,
		body: "<p>Recovered fixture itinerary</p>",
		in_reply_to: null,
		email_references: null,
		thread_id: null,
		message_id: null,
		raw_headers: null,
		attachments: [],
	};
	const uploaded = await page.request.post(`/api/mail/${slug}/${mailboxId}/history`, {
		headers: { origin: baseURL ?? "", "x-mail-history-expected": "none" },
		data: {
			version: 1,
			target: { workspaceId, mailboxId },
			source: { system: "cloudflare-agentic-inbox", address: to },
			folders: [{ id: "inbox", name: "Inbox" }],
			messages: [message, { ...message, id: "another", subject: "Another fixture", body: "Other" }],
		},
	});
	expect(uploaded.status()).toBe(200);
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: "Imported history" }).click();
	await page.getByRole("searchbox", { name: "Search imported mail" }).fill("itinerary");
	await page.getByRole("button", { name: "Search", exact: true }).click();
	await expect(page.getByRole("link", { name: /Archived booking/ })).toBeVisible();
	await expect(page.getByRole("link", { name: /Another fixture/ })).toHaveCount(0);
	await page.getByRole("link", { name: /Archived booking/ }).click();
	await expect(page.getByText("Recovered fixture itinerary", { exact: true })).toBeVisible();
	await page.getByRole("link", { name: "Back to mailbox" }).click();
	await expect(page.getByRole("link", { name: "Imported history" })).toBeVisible();
	await expect(page.getByText("Archived booking")).toHaveCount(0);
});

test("mail that arrives at an address shows in its mailbox, and opens as text", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	const firstId = `<${Date.now()}@example.org>`;
	const raw = [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: My order hasn't come",
		"Date: Sun, 08 Nov 2026 09:00:00 +0000",
		`Message-ID: ${firstId}`,
		"Content-Type: text/plain; charset=utf-8",
		"",
		"It was due on Friday.",
		"",
	].join("\r\n");
	const delivered = await request.post(
		`/cdn-cgi/local/email?from=customer@example.org&to=${encodeURIComponent(to)}`,
		{ data: raw },
	);
	expect(delivered.status()).toBe(200);

	// One whose sender Cloudflare proved, with the headers Email Routing puts above it.
	const proved = [
		"Received: from mail.example.org (mail.example.org [192.0.2.1]) by cloudflare-email.net (unknown) id A for <x@example.com>",
		"Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.org; dmarc=pass header.from=example.org; spf=pass",
		"From: Shop <orders@example.org>",
		`To: ${to}`,
		"Subject: Your order has shipped",
		"Date: Sun, 08 Nov 2026 10:00:00 +0000",
		`Message-ID: <${Date.now()}.shop@example.org>`,
		"",
		"It's on its way.",
		"",
	].join("\r\n");
	const second = await request.post(
		`/cdn-cgi/local/email?from=orders@example.org&to=${encodeURIComponent(to)}`,
		{ data: proved },
	);
	expect(second.status()).toBe(200);

	// A reply to the first, which joins its thread.
	await deliver("desk@example.org", [
		"From: Help Desk <desk@example.org>",
		`To: ${to}`,
		"Subject: Re: My order hasn't come",
		"Date: Sun, 08 Nov 2026 11:00:00 +0000",
		`Message-ID: <${Date.now()}.desk@example.org>`,
		`In-Reply-To: ${firstId}`,
		`References: ${firstId}`,
		"",
		"We're looking into it.",
		"",
	]);

	await page.goto(`/${slug}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: "Support" }).click();
	await expect(page).toHaveURL(`/${slug}/mailboxes/${mailboxId}`);
	await expect(page.getByRole("heading", { level: 1, name: "Support" })).toBeVisible();
	const threads = page.getByRole("list", { name: "Threads in Support" });
	await expect(threads).toBeVisible();
	// The proved domain shows beside the mark, as the name in front of an address proves nothing.
	await expect(
		threads.getByRole("link", { name: /Your order has shipped.*Sent from example\.org/ }),
	).toBeVisible();
	await threads
		.getByRole("link", { name: /A Customer, Help Desk \(2 messages\) My order hasn't come/ })
		.click();

	// The thread, oldest first, with the newest message open.
	await expect(page).toHaveURL(new RegExp(`/${slug}/mailboxes/${mailboxId}/threads/`));
	await expect(page.getByRole("heading", { level: 1, name: "My order hasn't come" })).toBeVisible();
	const thread = page.getByRole("list", { name: "Messages in this thread" });
	const first = thread.getByRole("article", { name: /A Customer/ });
	const reply = thread.getByRole("article", { name: /Help Desk/ });
	await expect(reply.getByText("We're looking into it.")).toBeVisible();
	await expect(first.getByText("It was due on Friday.")).toHaveCount(0);

	await first.getByRole("button", { name: /A Customer/ }).click();
	await expect(first.getByText("It was due on Friday.")).toBeVisible();
	await expect(first.getByText("A Customer <customer@example.org>")).toBeVisible();
	await expect(first.getByText(/Nothing proves who sent this message/)).toBeVisible();

	const download = page.waitForEvent("download");
	await first.getByRole("link", { name: /Download the original/ }).click();
	expect((await download).suggestedFilename()).toBe("message.eml");
	await first.getByRole("button", { name: /A Customer/ }).click();
	await expect(first.getByText("It was due on Friday.")).toHaveCount(0);

	// A message goes to the Trash at once, as it can come back, and the thread keeps the rest. The
	// message that is newest now opens, and the focus goes to the thread's heading.
	await reply.getByRole("button", { name: "Move to Trash" }).click();
	await expect(reply).toHaveCount(0);
	await expect(page.getByText("1 message", { exact: true })).toBeVisible();
	await expect(first.getByText("It was due on Friday.")).toBeVisible();
	await expect(page.getByRole("heading", { level: 1, name: "My order hasn't come" })).toBeFocused();

	// Trashing its last message takes the thread with it, back to the mailbox.
	await first.getByRole("button", { name: "Move to Trash" }).click();
	await expect(page).toHaveURL(`/${slug}/mailboxes/${mailboxId}`);
	await expect(threads.getByRole("link", { name: /Your order has shipped/ })).toBeVisible();
	await expect(threads.getByRole("link", { name: /My order hasn't come/ })).toHaveCount(0);

	// The Trash says how long it keeps mail, gives it back, and lets the owner delete it for good.
	await page.getByRole("link", { name: "Trash", exact: true }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Trash" })).toBeVisible();
	await expect(page.getByText(/Deleted for good after 30 days/)).toBeVisible();
	const trashed = page.getByRole("list", { name: "In the Trash" }).getByRole("listitem");
	await expect(trashed).toHaveCount(2);
	const customers = trashed.filter({ hasText: "A Customer" });
	await customers.getByRole("button", { name: "Restore" }).click();
	await expect(trashed).toHaveCount(1);
	await trashed.getByRole("button", { name: "Delete forever" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Delete for good" }).click();
	await expect(page.getByText("The Trash is empty.")).toBeVisible();
	await page.getByRole("link", { name: "Back to Support" }).click();
	await expect(threads.getByRole("link", { name: /My order hasn't come/ })).toBeVisible();
});

test("a picture put or pasted into the text shows there, in the preview and in the copy", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Write" }).click();
	const dialog = page.getByRole("dialog", { name: "New message" });
	await dialog.getByLabel("To", { exact: true }).fill("someone@example.net");
	await dialog.getByLabel("Subject").fill("Two pictures");
	const text = dialog.getByLabel("Message");
	await text.fill("Before");

	// As large as a phone's photo, so it is made smaller first.
	const photo = await page.evaluate(() => {
		const canvas = document.createElement("canvas");
		canvas.width = 3200;
		canvas.height = 2400;
		canvas.getContext("2d")?.fillRect(0, 0, 3200, 1200);
		return canvas.toDataURL("image/jpeg").split(",")[1] ?? "";
	});
	const chooser = page.waitForEvent("filechooser");
	await dialog.getByRole("button", { name: "Picture" }).click();
	await (await chooser).setFiles({
		name: "photo.jpg",
		mimeType: "image/jpeg",
		buffer: Buffer.from(photo, "base64"),
	});
	await expect(text).toHaveValue("Before\n![photo.jpg]\n");
	await expect(text).toBeFocused();

	// Two pictures pasted, both called image.png as a browser calls them. One is taken out again.
	const paste = () =>
		text.evaluate(async (field) => {
			const canvas = document.createElement("canvas");
			canvas.width = 30;
			canvas.height = 20;
			const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
			const clipboardData = new DataTransfer();
			clipboardData.items.add(new File([blob ?? ""], "image.png", { type: "image/png" }));
			field.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
			);
		});
	await paste();
	await expect(text).toHaveValue("Before\n![photo.jpg]\n![image.png]\n");
	await paste();
	await expect(text).toHaveValue("Before\n![photo.jpg]\n![image.png]\n![image (2).png]\n");
	const list = dialog.getByRole("list", { name: "Files" });
	await expect(list.getByRole("listitem").filter({ hasText: "in the text" })).toHaveCount(3);
	await list.getByRole("button", { name: "Remove image.png" }).click();
	await expect(text).toHaveValue("Before\n![photo.jpg]\n![image (2).png]\n");

	const widthOf = (picture: Locator) =>
		picture.evaluate((image) => (image as HTMLImageElement).naturalWidth);
	await dialog.getByRole("button", { name: "Preview" }).click();
	const preview = dialog.getByRole("region", { name: "Preview" });
	await expect.poll(() => widthOf(preview.getByAltText("photo.jpg"))).toBe(1600);
	await expect.poll(() => widthOf(preview.getByAltText("image (2).png"))).toBe(30);

	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Two pictures" })).toBeVisible();
	const copy = page
		.getByRole("list", { name: "Messages in this thread" })
		.getByRole("article", { name: /Support/ })
		.frameLocator('iframe[title="The message, as its sender formatted it"]');
	await expect.poll(() => widthOf(copy.getByAltText("photo.jpg"))).toBe(1600);
	await expect(copy.getByAltText("photo.jpg")).toHaveAttribute("width", "600");
	await expect.poll(() => widthOf(copy.getByAltText("image (2).png"))).toBe(30);
});

/** A latitude as a camera writes it: 41 degrees and 7.6543 minutes. */
const LATITUDE = Buffer.from(
	[41, 1, 76543, 10000, 0, 1].flatMap((n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, 0]),
);

/** A camera's data: the picture lies on its side, and the latitude it was taken at. */
function cameraData() {
	const entry = (tag: number, type: number, count: number, value: number) => {
		const bytes = Buffer.alloc(12);
		bytes.writeUInt16LE(tag, 0);
		bytes.writeUInt16LE(type, 2);
		bytes.writeUInt32LE(count, 4);
		bytes.writeUInt32LE(value, 8);
		return bytes;
	};
	const list = (...entries: Buffer[]) =>
		Buffer.concat([Buffer.from([entries.length, 0]), ...entries, Buffer.alloc(4)]);
	const north = "N".charCodeAt(0);
	return Buffer.concat([
		Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]),
		list(entry(0x0112, 3, 1, 6), entry(0x8825, 4, 1, 38)),
		list(entry(1, 2, 2, north), entry(2, 5, 3, 68)),
		LATITUDE,
	]);
}

/** The picture with a camera's data in it, where its type keeps that. */
function taken(picture: Buffer, type: string) {
	const camera = cameraData();
	const length = (bytes: number, value: number, little = false) => {
		const size = Buffer.alloc(bytes);
		if (little) size.writeUIntLE(value, 0, bytes);
		else size.writeUIntBE(value, 0, bytes);
		return size;
	};
	if (type === "image/jpeg") {
		const body = Buffer.concat([Buffer.from("Exif\0\0"), camera]);
		const segment = [Buffer.from([0xff, 0xe1]), length(2, body.length + 2), body];
		return Buffer.concat([picture.subarray(0, 2), ...segment, picture.subarray(2)]);
	}
	if (type === "image/png") {
		// After the header, which is always the first 33 bytes.
		const named = Buffer.concat([Buffer.from("eXIf"), camera]);
		const chunk = [length(4, camera.length), named, length(4, crc32(named))];
		return Buffer.concat([picture.subarray(0, 33), ...chunk, picture.subarray(33)]);
	}
	// The browser writes the header that has a flag for it, and the data goes last.
	expect(picture.subarray(12, 16).toString()).toBe("VP8X");
	const chunk = [Buffer.from("EXIF"), length(4, camera.length, true), camera];
	const body = Buffer.concat([picture.subarray(8), ...chunk]);
	body[12] = (body[12] ?? 0) | 0b1000;
	return Buffer.concat([Buffer.from("RIFF"), length(4, body.length, true), body]);
}

test("a picture in the text goes without the place it was taken, and an attached one as it is", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Write" }).click();
	const dialog = page.getByRole("dialog", { name: "New message" });
	await dialog.getByLabel("To", { exact: true }).fill("someone@example.net");
	await dialog.getByLabel("Subject").fill("Where I was");

	// Small ones, which need no other size.
	const files = await Promise.all(
		["jpeg", "png", "webp"].map(async (kind) => {
			const type = `image/${kind}`;
			const plain = await page.evaluate((wanted) => {
				const canvas = document.createElement("canvas");
				canvas.width = 40;
				canvas.height = 20;
				canvas.getContext("2d")?.fillRect(0, 0, 40, 10);
				return canvas.toDataURL(wanted);
			}, type);
			expect(plain).toContain(`data:${type};base64,`);
			const buffer = taken(Buffer.from(plain.split(",")[1] ?? "", "base64"), type);
			expect(buffer.includes(LATITUDE)).toBe(true);
			return { name: `place.${kind}`, mimeType: type, buffer };
		}),
	);
	const choose = async (button: string, chosen: typeof files) => {
		const chooser = page.waitForEvent("filechooser");
		await dialog.getByRole("button", { name: button }).click();
		await (await chooser).setFiles(chosen);
	};
	await choose("Picture", files);
	await expect(dialog.getByLabel("Message")).toHaveValue(
		/!\[place\.jpeg\]\n!\[place\.png\]\n!\[place\.webp\]\n/,
	);
	const [photo] = files;
	if (!photo) throw new Error("No photo was made");
	await choose("Attach files", [{ ...photo, name: "original.jpeg" }]);

	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Where I was" })).toBeVisible();
	const sent = page
		.getByRole("list", { name: "Messages in this thread" })
		.getByRole("article", { name: /Support/ });
	const copy = sent.frameLocator('iframe[title="The message, as its sender formatted it"]');
	for (const { name, mimeType } of files) {
		const picture = copy.getByAltText(name);
		const src = (await picture.getAttribute("src")) ?? "";
		expect(src).toContain(`data:${mimeType};base64,`);
		const bytes = Buffer.from(src.split(",")[1] ?? "", "base64");
		expect(bytes.length).toBeGreaterThan(20);
		expect(bytes.includes(LATITUDE), name).toBe(false);
		expect(bytes.toString("latin1"), name).not.toMatch(/exif/i);
	}
	// The photo lay on its side by the camera's data alone: it is upright without them.
	await expect
		.poll(() =>
			copy.getByAltText("place.jpeg").evaluate((image) => {
				const { naturalWidth, naturalHeight } = image as HTMLImageElement;
				return [naturalWidth, naturalHeight];
			}),
		)
		.toEqual([20, 40]);

	const saved = page.waitForEvent("download");
	await sent
		.getByRole("region", { name: "Attachments" })
		.getByRole("link", { name: "original.jpeg" })
		.click();
	expect(readFileSync(await (await saved).path())).toEqual(photo.buffer);
});

test("a picture leaves the message with its mark, and undoing brings both back", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Write" }).click();
	const dialog = page.getByRole("dialog", { name: "New message" });
	await dialog.getByLabel("To", { exact: true }).fill("someone@example.net");
	await dialog.getByLabel("Subject").fill("Not that one");
	const text = dialog.getByLabel("Message");
	const files = dialog.getByRole("list", { name: "Files" }).getByRole("listitem");
	const paste = () =>
		text.evaluate(async (field) => {
			const canvas = document.createElement("canvas");
			canvas.width = 30;
			canvas.height = 20;
			const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
			const clipboardData = new DataTransfer();
			clipboardData.items.add(new File([blob ?? ""], "image.png", { type: "image/png" }));
			field.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
			);
		});

	await text.pressSequentially("Hello ");
	await paste();
	await expect(text).toHaveValue("Hello \n![image.png]\n");
	await expect(files).toHaveText([/image\.png.*in the text/]);
	const chooser = page.waitForEvent("filechooser");
	await dialog.getByRole("button", { name: "Attach files" }).click();
	await (await chooser).setFiles({
		name: "plan.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("The plan"),
	});
	await expect(files).toHaveCount(2);

	// The end of the mark is enough, as nobody can see the picture then.
	await text.press("Control+End");
	await text.press("Backspace");
	await text.press("Backspace");
	await expect(text).toHaveValue("Hello \n![image.png");
	await expect(files).toHaveText([/plan\.txt/]);
	await expect(dialog.getByText("1 of 20 files")).toBeVisible();
	await text.press("ControlOrMeta+z");
	await expect(text).toHaveValue(/!\[image\.png\]/);
	await expect(files).toHaveText([/image\.png.*in the text/, /plan\.txt/]);

	// Another one pasted, and the first deleted: only what the text still shows goes.
	await text.press("Control+End");
	await paste();
	await expect(text).toHaveValue(/!\[image\.png\]\n!\[image \(2\)\.png\]\n$/);
	await text.evaluate((field) => {
		const { value } = field as HTMLTextAreaElement;
		const at = value.indexOf("![image.png]");
		(field as HTMLTextAreaElement).setSelectionRange(at, at + "![image.png]\n".length);
	});
	await text.press("Delete");
	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Not that one" })).toBeVisible();
	const sent = page
		.getByRole("list", { name: "Messages in this thread" })
		.getByRole("article", { name: /Support/ });
	await expect(sent.getByRole("region", { name: "Attachments" }).getByRole("listitem")).toHaveText([
		/^image \(2\)\.png/,
		/^plan\.txt/,
	]);
	const copy = sent.frameLocator('iframe[title="The message, as its sender formatted it"]');
	await expect(copy.getByRole("img")).toHaveCount(1);
	await expect(copy.getByAltText("image (2).png")).toBeVisible();
});

test("a reply to all keeps everyone on the message, apart from Reply on a phone too", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}, Bo <bo@example.net>`,
		`Cc: carol@example.com, ${to}`,
		"Subject: When do we meet?",
		`Message-ID: <${Date.now()}.meet@example.org>`,
		"",
		"Friday?",
		"",
	]);

	await page.setViewportSize({ width: 320, height: 700 });
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: /When do we meet\?/ }).click();
	const region = page.getByRole("region", { name: "Reply" });
	const one = region.getByRole("button", { name: "Reply", exact: true });
	const all = region.getByRole("button", { name: "Reply to all" });
	// Side by side with room between them, or one under the other: never touching, never cut off.
	const [left, right] = [await one.boundingBox(), await all.boundingBox()];
	if (!left || !right) throw new Error("expected both buttons");
	const gap = Math.max(right.x - (left.x + left.width), right.y - (left.y + left.height));
	expect(gap).toBeGreaterThanOrEqual(8);
	expect(right.x + right.width).toBeLessThanOrEqual(320);

	// Reply is to the writer alone.
	await one.click();
	await expect(region.getByLabel("To", { exact: true })).toHaveValue("customer@example.org");
	await expect(region.getByLabel("Cc")).toHaveValue("");
	await expect(region.getByText(/Reply to all:/)).toHaveCount(0);
	await region.getByRole("button", { name: "Cancel" }).click();
	await expect(one).toBeFocused();

	await all.click();
	await expect(region.getByText("Reply to all: 3 people")).toBeVisible();
	await expect(region.getByLabel("To", { exact: true })).toHaveValue(
		"customer@example.org, bo@example.net",
	);
	await expect(region.getByLabel("Cc")).toHaveValue("carol@example.com");
	const text = region.getByLabel("Message");
	await text.press("Control+Home");
	await text.pressSequentially("Friday is fine.");
	await region.getByRole("button", { name: "Send" }).click();
	await expect(region.getByRole("status")).toHaveText("Your reply is sent.");
	await expect(all).toBeFocused();
});

test("a reply and a new message go from the mailbox, and their copies show in its threads", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, person, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: Where is my parcel?",
		`Message-ID: <${Date.now()}.parcel@example.org>`,
		"",
		"It hasn't come.",
		"",
	]);

	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: /Where is my parcel\?/ }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Where is my parcel?" })).toBeVisible();

	// A reply starts from the message it answers: to its sender, from the address it came to,
	// quoting it.
	await page.getByRole("button", { name: "Reply", exact: true }).click();
	const reply = page.getByRole("region", { name: "Reply" });
	await expect(reply.getByText(to, { exact: true })).toBeVisible();
	await expect(reply.getByLabel("To")).toHaveValue("customer@example.org");
	await expect(reply.getByLabel("Subject")).toHaveValue("Re: Where is my parcel?");
	const text = reply.getByLabel("Message");
	await expect(text).toHaveValue(/wrote:\n> It hasn't come\.$/);
	await text.focus();
	await text.press("Control+Home");
	await text.pressSequentially("It left on Monday.");
	await reply.getByRole("button", { name: "Send" }).click();

	// Its copy is the thread's newest message, open, and says who wrote it. The focus is back on
	// Reply.
	await expect(reply.getByRole("status")).toHaveText("Your reply is sent.");
	await expect(page.getByText("2 messages", { exact: true })).toBeVisible();
	const thread = page.getByRole("list", { name: "Messages in this thread" });
	const copy = thread.getByRole("article", { name: /Support/ });
	await expect(copy.getByText("Sent", { exact: true })).toBeVisible();
	// Its quote goes as one, in HTML beside the text as it was written.
	const replied = copy.frameLocator('iframe[title="The message, as its sender formatted it"]');
	await expect(replied.getByText(/^It left on Monday\./)).toBeVisible();
	await expect(replied.locator("blockquote")).toHaveText("It hasn't come.");
	await expect(copy.getByText(`Written in this mailbox by ${person.name}.`)).toBeVisible();
	await expect(reply.getByRole("button", { name: "Reply" })).toBeFocused();

	// A new message, written from the mailbox's page, opens its own thread once sent.
	await page.getByRole("link", { name: "Back to Support" }).click();
	await page.getByRole("button", { name: "Write" }).click();
	const dialog = page.getByRole("dialog", { name: "New message" });
	await dialog.getByLabel("To").fill("someone@example.net");
	await dialog.getByLabel("Subject").fill("A note from support");
	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(dialog.getByRole("alert")).toHaveText("Write something to send.");
	await dialog.getByLabel("Message").fill("Just saying hello.");
	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("heading", { level: 1, name: "A note from support" })).toBeVisible();
	await expect(
		thread.getByRole("article", { name: /Support/ }).getByText("Sent", { exact: true }),
	).toBeVisible();
	await expect(thread.getByText("Just saying hello.")).toBeVisible();
	// Without formatting it goes as text alone.
	await expect(thread.getByRole("button", { name: "Show as text" })).toHaveCount(0);
});

test("a message's formatting and files go with it, and its copy shows them", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Write" }).click();
	const dialog = page.getByRole("dialog", { name: "New message" });
	await dialog.getByLabel("To").fill("someone@example.net");
	await dialog.getByLabel("Subject").fill("The plan");

	// The toolbar marks what is selected, as something typed that can be undone; its keys do too.
	const text = dialog.getByLabel("Message");
	const select = (from: number, to: number) =>
		text.evaluate(
			(field: HTMLTextAreaElement, range) => field.setSelectionRange(range.from, range.to),
			{ from, to },
		);
	await text.fill("Read this first");
	await select(5, 9);
	await dialog.getByRole("button", { name: "Bold" }).click();
	await expect(text).toHaveValue("Read **this** first");
	await text.press("Control+z");
	await expect(text).toHaveValue("Read this first");
	await select(5, 9);
	await text.press("Control+b");
	await expect(text).toHaveValue("Read **this** first");
	await text.press("End");
	await text.pressSequentially(" and ");
	await text.press("Control+i");
	await text.pressSequentially("soon");
	// The caret is still inside the marks.
	await text.press("End");
	await text.press("Enter");
	await text.pressSequentially("one");
	await dialog.getByRole("button", { name: "Bulleted list" }).click();
	await expect(text).toHaveValue("Read **this** first and *soon*\n- one");
	// The caret stays where it was in its line, and a new line takes the mark before its words.
	await text.pressSequentially("!");
	await text.press("Enter");
	await dialog.getByRole("button", { name: "Bulleted list" }).click();
	await text.pressSequentially("two");
	await text.press("Enter");
	await text.pressSequentially(`[home](${baseURL}/)`);
	await expect(text).toHaveValue(
		`Read **this** first and *soon*\n- one!\n- two\n[home](${baseURL}/)`,
	);

	// The preview shows it formatted, and nothing changes it there.
	await dialog.getByRole("button", { name: "Preview" }).click();
	const preview = dialog.getByRole("region", { name: "Preview" });
	await expect(preview.locator("strong")).toHaveText("this");
	await expect(preview.locator("em")).toHaveText("soon");
	await expect(preview.getByRole("listitem")).toHaveText(["one!", "two"]);
	await expect(dialog.getByRole("button", { name: "Bold" })).toBeDisabled();
	// A link there opens in a tab of its own, and what is being written stays.
	const opened = page.context().waitForEvent("page");
	await preview.getByRole("link", { name: "home" }).click();
	await (await opened).close();
	await expect(preview).toBeVisible();
	await dialog.getByRole("button", { name: "Preview" }).click();
	await expect(text).toBeVisible();

	// A kind of file Mail doesn't send is refused as it is added.
	const files = dialog.locator('input[type="file"]:not([accept])');
	await files.setInputFiles({
		name: "setup.exe",
		mimeType: "application/x-msdownload",
		buffer: Buffer.from("MZ"),
	});
	await expect(dialog.getByRole("alert")).toHaveText(
		"Mail doesn't send .exe files, which many mail servers refuse.",
	);
	await files.setInputFiles([
		{ name: "plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") },
		{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Bring snacks.\n") },
	]);
	await expect(dialog.getByRole("alert")).toHaveCount(0);
	const list = dialog.getByRole("list", { name: "Files" });
	await expect(list.getByRole("listitem")).toHaveCount(2);
	await list.getByRole("button", { name: "Remove notes.txt" }).click();
	await expect(list.getByRole("listitem")).toHaveText([/plan\.pdf/]);
	await expect(dialog.getByRole("button", { name: "Attach files" })).toBeFocused();

	// Its copy shows the HTML that went, the file, and the text as it was written.
	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("heading", { level: 1, name: "The plan" })).toBeVisible();
	const copy = page
		.getByRole("list", { name: "Messages in this thread" })
		.getByRole("article", { name: /Support/ });
	await expect(copy.getByText("Sent", { exact: true })).toBeVisible();
	const message = copy.frameLocator('iframe[title="The message, as its sender formatted it"]');
	await expect(message.locator("strong")).toHaveText("this");
	await expect(message.locator("li")).toHaveText(["one!", "two"]);
	const attachments = copy.getByRole("region", { name: "Attachments" });
	await expect(attachments.getByRole("listitem")).toHaveText([/plan\.pdf/]);
	// The file downloads by itself, as it went, and the page stays where it was.
	const saved = page.waitForEvent("download");
	await attachments.getByRole("link", { name: "plan.pdf" }).click();
	const file = await saved;
	expect(file.suggestedFilename()).toBe("plan.pdf");
	const path = await file.path();
	expect(readFileSync(path, "utf8")).toBe("%PDF-1.4\n%%EOF\n");
	await expect(page.getByRole("heading", { level: 1, name: "The plan" })).toBeVisible();
	await copy.getByRole("button", { name: "Show as text" }).click();
	await expect(copy.getByText("Read **this** first and *soon*")).toBeVisible();
});

test("a message forwards with its subject marked, its text quoted and its files", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: My invoice",
		`Message-ID: <${Date.now()}.invoice@example.org>`,
		"MIME-Version: 1.0",
		'Content-Type: multipart/mixed; boundary="part"',
		"",
		"--part",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"The invoice is attached.",
		"--part",
		'Content-Type: application/pdf; name="invoice.pdf"',
		'Content-Disposition: attachment; filename="invoice.pdf"',
		"Content-Transfer-Encoding: base64",
		"",
		Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
		"--part--",
		"",
	]);

	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: /My invoice/ }).click();
	await expect(page.getByRole("heading", { level: 1, name: "My invoice" })).toBeVisible();

	// A forward starts to nobody, from the address the message came to, with the message quoted
	// below who wrote it and its file already attached.
	await page.getByRole("button", { name: "Forward" }).click();
	const forward = page.getByRole("region", { name: "Forward" });
	await expect(forward.getByLabel("To")).toHaveValue("");
	await expect(forward.getByLabel("To")).toBeFocused();
	await expect(forward.getByText(to, { exact: true })).toBeVisible();
	await expect(forward.getByLabel("Subject")).toHaveValue("Fwd: My invoice");
	const text = forward.getByLabel("Message");
	await expect(text).toHaveValue(/---------- Forwarded message ----------\nFrom: A Customer/);
	await expect(text).toHaveValue(/\nSubject: My invoice\nTo: /);
	await expect(text).toHaveValue(/\n> The invoice is attached\.$/);
	await expect(forward.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveText([
		/invoice\.pdf/,
	]);
	await forward.getByLabel("To").fill("accounts@example.net");
	await forward.getByRole("button", { name: "Send" }).click();

	// Its copy opens in a thread of its own, whose heading leaves "Fwd:" out as it does "Re:", with
	// the file as it came.
	await expect(page.getByText("1 message", { exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { level: 1, name: "My invoice" })).toBeVisible();
	const copy = page
		.getByRole("list", { name: "Messages in this thread" })
		.getByRole("article", { name: /Support/ });
	await expect(copy.getByText("Sent", { exact: true })).toBeVisible();
	await expect(copy.getByText("accounts@example.net", { exact: true })).toBeVisible();
	const attachments = copy.getByRole("region", { name: "Attachments" });
	await expect(attachments.getByRole("listitem")).toHaveText([/invoice\.pdf/]);
	const saved = page.waitForEvent("download");
	await attachments.getByRole("link", { name: "invoice.pdf" }).click();
	expect(readFileSync(await (await saved).path(), "utf8")).toBe("%PDF-1.4\n%%EOF\n");
});

test("a long thread pages from its newest messages", async ({ page, request, baseURL }) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	const rootId = `<${Date.now()}.root@example.org>`;
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: Long one",
		`Message-ID: ${rootId}`,
		"",
		"Where it began.",
		"",
	]);
	for (let n = 1; n <= 50; n++) {
		await deliver("desk@example.org", [
			"From: Help Desk <desk@example.org>",
			`To: ${to}`,
			"Subject: Re: Long one",
			`Message-ID: <${Date.now()}.${n}.desk@example.org>`,
			`In-Reply-To: ${rootId}`,
			"",
			`Update ${n}.`,
			"",
		]);
	}

	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: /Long one/ }).click();
	const heading = page.getByRole("heading", { level: 1, name: "Long one" });
	await expect(heading).toBeVisible();
	await expect(page.getByText("51 messages", { exact: true })).toBeVisible();
	const thread = page.getByRole("list", { name: "Messages in this thread" });
	await expect(thread.getByRole("article")).toHaveCount(50);
	await expect(thread.getByText("Update 50.")).toBeVisible();

	await page.getByRole("link", { name: "Older messages" }).click();
	await expect(page.getByRole("link", { name: "Newest messages" })).toBeVisible();
	await expect(thread.getByRole("article")).toHaveCount(1);
	await expect(thread.getByText("Where it began.")).toBeVisible();

	// Trashing the only message of an older page goes back to the newest, not to an empty page.
	await thread.getByRole("button", { name: "Move to Trash" }).click();
	await expect(page.getByText("50 messages", { exact: true })).toBeVisible();
	await expect(page).not.toHaveURL(/beforeId/);
	await expect(thread.getByRole("article")).toHaveCount(50);
	await expect(page.getByRole("link", { name: "Newest messages" })).toHaveCount(0);
	await expect(heading).toBeFocused();
});

test("searching a mailbox finds the threads with every word", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: Broken kettle",
		`Message-ID: <${Date.now()}.kettle@example.org>`,
		"",
		"It stopped heating after a week.",
		"",
	]);
	await deliver("orders@example.org", [
		"From: Shop <orders@example.org>",
		`To: ${to}`,
		"Subject: Your order has shipped",
		`Message-ID: <${Date.now()}.shop@example.org>`,
		"",
		"It's on its way.",
		"",
	]);
	// Mail is indexed a moment after it arrives.
	await expect
		.poll(async () => {
			const found = await page.request.get(
				`/api/mail/${slug}/${mailboxId}/threads?q=${encodeURIComponent("way")}`,
			);
			return ((await found.json()) as { threads: unknown[] }).threads.length;
		})
		.toBe(1);

	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	const box = page.getByRole("searchbox", { name: "Search Support" });
	await box.fill("heat");
	await box.press("Enter");
	await expect(page).toHaveURL(/q=heat/);
	const found = page.getByRole("list", { name: "Threads in Support that match" });
	await expect(found.getByRole("link", { name: /Broken kettle/ })).toBeVisible();
	await expect(found.getByRole("link")).toHaveCount(1);
	await expect(box).toHaveValue("heat");
	// Said to a screen reader, as the focus stays in the box.
	const said = page.getByRole("status").filter({ hasText: /match/ });
	await expect(said).toHaveText("1 thread matches “heat”.");

	await box.fill("kettle shipped");
	await page.getByRole("button", { name: "Search", exact: true }).click();
	await expect(page.getByText(/No thread has all of those words/)).toBeVisible();
	await expect(said).toHaveText("No thread matches “kettle shipped”.");

	await page.getByRole("link", { name: "Clear" }).click();
	await expect(page).not.toHaveURL(/q=/);
	const all = page.getByRole("list", { name: "Threads in Support" });
	await expect(all.getByRole("link")).toHaveCount(2);
	await expect(box).toHaveValue("");
});

test("a message's HTML shows in a frame that runs nothing and loads only what is asked for", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("news@example.org", [
		"From: Shop News <news@example.org>",
		`To: ${to}`,
		"Subject: This week's offers",
		`Message-ID: <${Date.now()}.news@example.org>`,
		"MIME-Version: 1.0",
		"Content-Type: text/html; charset=utf-8",
		"",
		'<h1 style="color: teal">Offers</h1><p>Half price kettles.</p>',
		'<img src="https://images.example/logo.png" alt="Shop logo">',
		'<a href="https://shop.example/offers">See the offers</a>',
		"",
	]);
	// Stands in for the sender's server, which would learn that the message was opened.
	const asked: string[] = [];
	await page.route("https://images.example/**", (route) => {
		asked.push(route.request().url());
		return route.fulfill({ contentType: "image/png", body: Buffer.from(PIXEL, "base64") });
	});

	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: /This week's offers/ }).click();
	const framed = page.getByTitle("The message, as its sender formatted it");
	await expect(framed).toHaveAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
	const message = page.frameLocator('iframe[title="The message, as its sender formatted it"]');
	await expect(message.getByRole("heading", { name: "Offers" })).toBeVisible();
	await expect(message.getByRole("link", { name: "See the offers" })).toHaveAttribute(
		"target",
		"_blank",
	);

	// An opaque origin, so none of the app's cookies, and no script runs, even one put there later.
	const frame = await (await framed.elementHandle())?.contentFrame();
	const inside = await frame?.evaluate(() => {
		const script = document.createElement("script");
		script.textContent = "document.body.dataset.ran = 'yes'";
		document.body.append(script);
		let cookies = "";
		try {
			cookies = document.cookie;
		} catch {
			cookies = "refused";
		}
		return { origin: window.origin, ran: document.body.dataset.ran ?? "no", cookies };
	});
	expect(inside).toEqual({ origin: "null", ran: "no", cookies: "refused" });

	expect(asked).toEqual([]);
	await page.getByRole("button", { name: "Show remote images" }).click();
	await expect.poll(() => asked).toEqual(["https://images.example/logo.png"]);
	// The button says what it would do now, and keeps the focus.
	await expect(page.getByRole("button", { name: "Hide remote images" })).toBeFocused();

	// The text made from it is a click away.
	await page.getByRole("button", { name: "Show as text" }).click();
	await expect(page.getByText(/Half price kettles\./)).toBeVisible();
	await expect(framed).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Show formatted" })).toBeFocused();
	await page.getByRole("button", { name: "Show formatted" }).click();
	await expect(message.getByRole("heading", { name: "Offers" })).toBeVisible();
});

test("a reader lets a proved sender's images show by themselves, and takes it back", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	const offer = (subject: string, proved: boolean) => [
		...(proved ? PROVED : []),
		"From: Shop News <news@example.org>",
		`To: ${to}`,
		`Subject: ${subject}`,
		`Message-ID: <${unique("offer")}@example.org>`,
		"MIME-Version: 1.0",
		"Content-Type: text/html; charset=utf-8",
		"",
		`<h1>${subject}</h1><img src="https://images.example/logo.png" alt="Shop logo">`,
		"",
	];
	await deliver("news@example.org", offer("Kettles", true));
	// Stands in for the sender's server, which learns each time the message is opened.
	let asked = 0;
	await page.route("https://images.example/**", (route) => {
		asked++;
		return route.fulfill({ contentType: "image/png", body: Buffer.from(PIXEL, "base64") });
	});
	const message = page.frameLocator('iframe[title="The message, as its sender formatted it"]');
	const openOffer = async (subject: string) => {
		await page.goto(`/${slug}/mailboxes/${mailboxId}`);
		await waitForHydration(page);
		await page.getByRole("link", { name: new RegExp(subject) }).click();
		await expect(message.getByRole("heading", { name: subject })).toBeVisible();
	};

	await openOffer("Kettles");
	expect(asked).toBe(0);
	await page.getByRole("button", { name: "Always show images from example.org" }).click();
	await expect.poll(() => asked).toBe(1);
	await expect(
		page.getByText(/Images show by themselves for any mail proved to come from example.org/),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Stop showing images from example.org" }),
	).toBeFocused();

	// The next one from the domain shows them without asking.
	await deliver("news@example.org", offer("Toasters", true));
	await openOffer("Toasters");
	await expect.poll(() => asked).toBe(2);

	// One that only says it is from there doesn't, and can't be the reason to allow it.
	await deliver("news@example.org", offer("Forged", false));
	await openOffer("Forged");
	await expect(page.getByRole("button", { name: "Show remote images" })).toBeVisible();
	await expect(page.getByRole("button", { name: /Always show images/ })).toHaveCount(0);
	expect(asked).toBe(2);

	// The settings list what was allowed, and take it back.
	await page.goto(`/${slug}/settings/images`);
	await waitForHydration(page);
	const list = page.getByRole("list", { name: "Domains whose images show" });
	await expect(list.getByText("example.org")).toBeVisible();
	await list.getByRole("button", { name: "Stop showing images from example.org" }).click();
	await expect(page.getByText(/None yet/)).toBeVisible();
	await expect(page.getByRole("status")).toHaveText(
		"Images from example.org no longer show by themselves.",
	);
	// Its button went with it, so the focus is on what stays.
	await expect(page.getByRole("heading", { name: "Images" })).toBeFocused();

	await openOffer("Toasters");
	await expect(
		page.getByRole("button", { name: "Always show images from example.org" }),
	).toBeVisible();
	expect(asked).toBe(2);
});

test("a choice about a sender's images reaches a thread's older messages at once", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	const firstId = `<${unique("deal")}@example.org>`;
	const deal = (subject: string, heading: string, more: string[]) => [
		...PROVED,
		"From: Shop News <news@example.org>",
		`To: ${to}`,
		`Subject: ${subject}`,
		...more,
		"MIME-Version: 1.0",
		"Content-Type: text/html; charset=utf-8",
		"",
		`<h1>${heading}</h1><img src="https://images.example/logo.png" alt="Shop logo">`,
		"",
	];
	await deliver(
		"news@example.org",
		deal("Kettle deal", "First deal", [
			"Date: Sun, 08 Nov 2026 09:00:00 +0000",
			`Message-ID: ${firstId}`,
		]),
	);
	await deliver(
		"news@example.org",
		deal("Re: Kettle deal", "Second deal", [
			"Date: Sun, 08 Nov 2026 10:00:00 +0000",
			`Message-ID: <${unique("deal")}@example.org>`,
			`In-Reply-To: ${firstId}`,
			`References: ${firstId}`,
		]),
	);
	let asked = 0;
	await page.route("https://images.example/**", (route) => {
		asked++;
		return route.fulfill({ contentType: "image/png", body: Buffer.from(PIXEL, "base64") });
	});

	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("link", { name: /\(2 messages\).*Kettle deal/ }).click();
	const thread = page.getByRole("list", { name: "Messages in this thread" });
	const [older, newest] = [
		thread.locator(":scope > li").first(),
		thread.locator(":scope > li").last(),
	];
	const frame = '[title="The message, as its sender formatted it"]';
	await expect(
		newest.frameLocator(frame).getByRole("heading", { name: "Second deal" }),
	).toBeVisible();
	expect(asked).toBe(0);

	// Allowed from the newest, the older one shows them when opened.
	await newest.getByRole("button", { name: "Always show images from example.org" }).click();
	await expect.poll(() => asked).toBe(1);
	await older.getByRole("button", { name: /Shop News/ }).click();
	await expect(
		older.frameLocator(frame).getByRole("heading", { name: "First deal" }),
	).toBeVisible();
	await expect.poll(() => asked).toBe(2);

	// Taken back from the newest, the older one, loaded before, follows at once.
	await newest.getByRole("button", { name: "Stop showing images from example.org" }).click();
	await expect(
		older.getByRole("button", { name: "Always show images from example.org" }),
	).toBeVisible();
	await expect(older.getByRole("button", { name: "Show remote images" })).toBeVisible();
	await expect(
		newest.getByText("Remote images are off, so the sender can't tell you opened this."),
	).toBeVisible();
	// Closed and opened again, it stays as it was told.
	await older.getByRole("button", { name: /Shop News/ }).click();
	await older.getByRole("button", { name: /Shop News/ }).click();
	await expect(
		older.frameLocator(frame).getByRole("heading", { name: "First deal" }),
	).toBeVisible();
	await expect(
		older.getByRole("button", { name: "Always show images from example.org" }),
	).toBeVisible();
	expect(asked).toBe(2);
});

test("an owner chooses who reads a mailbox, and only they find it", async ({
	page,
	browser,
	request,
	baseURL,
}) => {
	const { slug, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: Where is my parcel",
		"Date: Sun, 08 Nov 2026 09:00:00 +0000",
		`Message-ID: <${Date.now()}.access@example.org>`,
		"",
		"Still waiting.",
		"",
	]);

	// Someone joins as a member, through an invite link.
	const reader = newPerson("reader");
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(reader.email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();
	expect(link).toContain("/invite#");
	const invitationId = decodeURIComponent(new URL(link).hash.slice(1));

	const context = await newBrowserContext(browser);
	const theirs = await context.newPage();
	const requestUrls: string[] = [];
	theirs.on("request", (request) => requestUrls.push(request.url()));
	await theirs.goto(link);
	await waitForHydration(theirs);
	expect(new URL(theirs.url()).hash).toBe("");
	await theirs.getByRole("link", { name: "Create an account" }).click();
	await waitForHydration(theirs);
	await theirs.getByLabel("Name").fill(reader.name);
	await theirs.getByLabel("Password").fill(reader.password);
	await theirs.getByRole("button", { name: "Create account" }).click();
	const join = theirs.getByRole("button", { name: /^Join / });
	await expect(join).toBeEnabled();
	expect(new URL(theirs.url()).hash).toBe("");
	expect(requestUrls.some((url) => url.includes(invitationId))).toBe(false);
	await join.click();
	await expect(theirs).toHaveURL(new RegExp(`/${slug}$`));
	expect(
		await theirs.evaluate(() => localStorage.getItem("gateweave.mail.pendingInvitation")),
	).toBeNull();
	await expect(theirs.getByRole("heading", { name: "No mailboxes you can read" })).toBeVisible();
	await expect(theirs.getByRole("link", { name: "Support" })).toHaveCount(0);

	// A new mailbox is for owners and admins until someone says otherwise.
	await page.goto(`/${slug}/settings/mailboxes`);
	await waitForHydration(page);
	const card = page
		.getByRole("listitem")
		.filter({ has: page.getByRole("heading", { name: "Support" }) });
	await expect(card.getByText("Only owners and admins can read it.")).toBeVisible();
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	const dialog = page.getByRole("dialog", { name: "Who can read Support" });
	await dialog.getByLabel(reader.name).check();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toBeHidden();
	await expect(card.getByText("Owners, admins and 1 other person can read it.")).toBeVisible();

	await theirs.reload();
	await theirs.getByRole("link", { name: "Support" }).click();
	await expect(theirs.getByText("Where is my parcel")).toBeVisible();

	// Opened to everyone, nobody needs a grant of their own, so closing it again leaves none.
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	await dialog.getByLabel("Everyone in the workspace").check();
	await expect(dialog.getByLabel(reader.name)).toBeDisabled();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(card.getByText("Everyone in the workspace can read it.")).toBeVisible();
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	await dialog.getByLabel("Everyone in the workspace").uncheck();
	await expect(dialog.getByLabel(reader.name)).not.toBeChecked();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(card.getByText("Only owners and admins can read it.")).toBeVisible();
	await theirs.reload();
	await expect(theirs.getByText("Where is my parcel")).toHaveCount(0);
	await context.close();
});

test("an admin makes an agent, gives it a mailbox, and its key reads the mail until revoked", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	await deliver("customer@example.org", [
		"From: A Customer <customer@example.org>",
		`To: ${to}`,
		"Subject: Sort me",
		"Date: Sun, 08 Nov 2026 09:00:00 +0000",
		`Message-ID: <${Date.now()}.agent@example.org>`,
		"",
		"Which queue am I in?",
		"",
	]);

	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill("Sorter");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	expect(key).toMatch(/^gwm_/);
	// The MCP server the page names takes the key, and the plugin's command is for this Mail, with
	// no key in it.
	const mcpUrl = new URL("/mcp", page.url()).href;
	await expect(page.getByText(mcpUrl, { exact: true })).toBeVisible();
	await expect(
		page.getByText(
			`claude plugin install gateweave-mail --marketplace gateweavehq/mail --config mcp_url=${mcpUrl}`,
		),
	).toBeVisible();
	const started = await request.post(mcpUrl, {
		headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream" },
		data: {
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "e2e", version: "1.0.0" },
			},
		},
	});
	expect(started.status()).toBe(200);
	// So does the API the page names, whose document it links.
	const restUrl = new URL("/api/v1", page.url()).href;
	await expect(
		page.getByText(`curl -H "Authorization: Bearer ${key}" ${restUrl}/mailboxes`),
	).toBeVisible();
	const mailboxes = await request.get(`${restUrl}/mailboxes`, {
		headers: { authorization: `Bearer ${key}` },
	});
	expect(mailboxes.status()).toBe(200);
	const document = page.getByRole("link", { name: "OpenAPI document" });
	expect((await request.get((await document.getAttribute("href")) ?? "")).status()).toBe(200);
	await page.getByRole("button", { name: "Done" }).click();
	// The API, as the agent calls it: its key and nothing else, no cookie.
	const api = () =>
		request.get(`/api/mail/${slug}/${mailboxId}`, { headers: { authorization: `Bearer ${key}` } });
	expect((await api()).status()).toBe(404);

	// It has a page of its own, not a place among the people.
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await expect(page.getByText("Sorter")).toHaveCount(0);

	// Opening the mailbox to everyone doesn't open it to the agent; ticking the agent does.
	await page.goto(`/${slug}/settings/mailboxes`);
	await waitForHydration(page);
	const card = page
		.getByRole("listitem")
		.filter({ has: page.getByRole("heading", { name: "Support" }) });
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	const dialog = page.getByRole("dialog", { name: "Who can read Support" });
	await dialog.getByLabel("Everyone in the workspace").check();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(card.getByText("Everyone in the workspace can read it.")).toBeVisible();
	expect((await api()).status()).toBe(404);

	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	await expect(dialog.getByLabel("Sorter", { exact: true })).toBeEnabled();
	await dialog.getByLabel("Sorter", { exact: true }).check();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(card.getByText("Everyone in the workspace can read it, and 1 agent.")).toBeVisible();
	const listed = await api();
	expect(listed.status()).toBe(200);
	const page1 = (await listed.json()) as { messages: { subject: string }[] };
	expect(page1.messages.map((message) => message.subject)).toEqual(["Sort me"]);

	// Paused, its key reads nothing, and its page says who paused it; resumed, it reads again.
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Pause" }).click();
	await expect(page.getByText(/^Paused by .+ just now\.$/)).toBeVisible();
	const paused = await request.get(`${restUrl}/mailboxes`, {
		headers: { authorization: `Bearer ${key}` },
	});
	expect(paused.status()).toBe(403);
	expect(((await paused.json()) as { error: string }).error).toMatch(/^This agent is paused\./);
	await page.getByRole("button", { name: "Resume" }).click();
	await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
	await expect(page.getByText(/^Paused by /)).toHaveCount(0);
	expect((await api()).status()).toBe(200);

	// Revoked, its key reads nothing.
	await page.getByRole("button", { name: /^Revoke key / }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
	await expect(page.getByText("No keys or connected MCP clients.")).toBeVisible();
	// The row with the button is gone, so the heading of its list has the focus.
	await expect(page.locator(":focus")).toHaveRole("heading");
	expect((await api()).status()).toBe(404);
});

test("an agent's mail to someone its settings don't name waits until a person approves it", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, person, mailboxId } = await supportMailbox(page, request, baseURL);

	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill("Sorter");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	await page.getByRole("button", { name: "Done" }).click();
	await expect(
		page.getByText("Writes up to 20 messages a day, each going on its own."),
	).toBeVisible();

	// An admin has it mail only a partner's domain on its own, and fewer a day.
	await page.getByRole("button", { name: "More for Sorter" }).click();
	await page.getByRole("menuitem", { name: "Sending" }).click();
	const policy = page.getByRole("dialog", { name: "What Sorter can send" });
	await policy.getByLabel("Messages a day").fill("5");
	await policy.getByLabel("It sends on its own to those listed, and the rest waits").check();
	await policy.getByLabel("Allowed addresses and domains").fill("@Partner.example");
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	await expect(
		page.getByText(
			"Writes up to 5 messages a day. To @partner.example, and to this workspace's own addresses alone, it goes on its own; anything else waits for approval.",
		),
	).toBeVisible();

	// The mailbox lets it send as well as read.
	await page.goto(`/${slug}/settings/mailboxes`);
	await waitForHydration(page);
	const card = page
		.getByRole("listitem")
		.filter({ has: page.getByRole("heading", { name: "Support" }) });
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	const access = page.getByRole("dialog", { name: "Who can read Support" });
	await expect(access.getByLabel("Sorter can send")).toBeDisabled();
	await access.getByLabel("Sorter", { exact: true }).check();
	await access.getByLabel("Sorter can send").check();
	await access.getByRole("button", { name: "Save" }).click();
	await expect(
		card.getByText("Owners, admins and 1 agent can read it. 1 agent can send from it too."),
	).toBeVisible();

	// It writes, with its key, to a customer, which waits.
	const written = await request.post(`/api/mail/${slug}/${mailboxId}/outbox`, {
		headers: { authorization: `Bearer ${key}` },
		data: {
			action: "send",
			draft: crypto.randomUUID(),
			to: ["customer@example.org"],
			subject: "Your parcel",
			text: "It left on Monday.",
			// What it is for, as the agent says: shown beside it, never sent.
			context: { url: "https://track.example.org/shop/issue/OPS-12", label: "Ticket OPS-12" },
		},
	});
	expect(written.status()).toBe(200);
	expect(await written.json()).toMatchObject({ state: "held" });

	// The agent's page, from its name, says where it reads and sends, what it wrote, and what waits.
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByRole("link", { name: "Sorter", exact: true }).click();
	await expect(page.getByRole("heading", { level: 2, name: "Sorter" })).toBeVisible();
	const granted = page.getByRole("region", { name: "Mailboxes" }).getByRole("listitem");
	await expect(granted).toHaveCount(1);
	await expect(granted.getByRole("link", { name: "Support", exact: true })).toBeVisible();
	await expect(granted.getByText("Reads and sends", { exact: true })).toBeVisible();
	const held = page.getByRole("region", { name: "Waiting for approval" });
	await expect(held.getByRole("link", { name: /^Your parcel/ })).toContainText(
		"To customer@example.org",
	);
	await expect(
		page.getByRole("region", { name: "What it wrote" }).getByRole("link", { name: /^Your parcel/ }),
	).toContainText("Waiting for approval");
	await expect(held.getByRole("link", { name: /^Your parcel/ })).toContainText(
		"for Ticket OPS-12 (track.example.org)",
	);

	// The mailbox's page says what waits, and a person approves it from its thread.
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	const waiting = page.getByRole("region", { name: "1 message waits for approval" });
	await expect(waiting.getByText("Sorter")).toBeVisible();
	await waiting.getByRole("link", { name: "Your parcel" }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Your parcel" })).toBeVisible();
	const thread = page.getByRole("list", { name: "Messages in this thread" });
	const copy = thread.getByRole("article", { name: /Support/ });
	await expect(copy.getByText("Waiting for approval", { exact: true })).toBeVisible();
	// Whoever approves it sees what the agent says it is for, as its words, with where it goes.
	await expect(
		copy.getByText(/^Its writer said it is for Ticket OPS-12 \(track\.example\.org\)\.$/),
	).toBeVisible();
	await expect(copy.getByRole("link", { name: "Ticket OPS-12" })).toHaveAttribute(
		"href",
		"https://track.example.org/shop/issue/OPS-12",
	);
	await copy.getByRole("button", { name: "Approve and send" }).click();
	await expect(copy.getByText("Sent", { exact: true }).first()).toBeVisible();
	// The button is gone, and what became of the message has the focus and is read out.
	await expect(copy.getByRole("status")).toBeFocused();
	await expect(
		copy.getByText(`Written in this mailbox by Sorter, approved by ${person.name}.`),
	).toBeVisible();

	// The page may first show what it had, waiting list and all, while it asks again; the thread's
	// row is there either way, and the waiting list goes once the new answer is in.
	await page.getByRole("link", { name: "Back to Support" }).click();
	await expect(page.getByRole("link", { name: /^Support Your parcel/ })).toBeVisible();
	await expect(
		page.getByRole("region", { name: /wait for approval|waits for approval/ }),
	).toHaveCount(0);

	// On the agent's page, it no longer waits, and it was sent.
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByRole("link", { name: "Sorter", exact: true }).click();
	await expect(
		page.getByRole("region", { name: "What it wrote" }).getByRole("link", { name: /^Your parcel/ }),
	).toContainText("Sent");
	await expect(page.getByRole("region", { name: "Waiting for approval" })).toHaveCount(0);

	// Its log says what it wrote and who approved it, and, of one kind, what people changed.
	const activity = page.getByRole("region", { name: "Activity" });
	await expect(activity.getByRole("listitem").first()).toContainText(
		`${person.name} approved its message`,
	);
	await expect(activity.getByText("Sorter wrote a message that waits for approval")).toBeVisible();
	await expect(activity.getByRole("link", { name: "Ticket OPS-12" })).toBeVisible();
	const byPeople = activity.getByRole("button", { name: "Changes by people" });
	await byPeople.click();
	await expect(byPeople).toHaveAttribute("aria-pressed", "true");
	await expect(activity.getByText(`${person.name} changed what it may send`)).toBeVisible();
	await expect(activity.getByText(/wrote a message/)).toHaveCount(0);
});

test("an agent sends on its own until an owner chooses, on its page, that its mail waits", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId } = await supportMailbox(page, request, baseURL);

	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill("Courier");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	await page.getByRole("button", { name: "Done" }).click();
	await expect(
		page.getByText("Writes up to 20 messages a day, each going on its own."),
	).toBeVisible();

	// The mailbox lets it send as well as read.
	await page.goto(`/${slug}/settings/mailboxes`);
	await waitForHydration(page);
	const card = page
		.getByRole("listitem")
		.filter({ has: page.getByRole("heading", { name: "Support" }) });
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	const access = page.getByRole("dialog", { name: "Who can read Support" });
	await access.getByLabel("Courier", { exact: true }).check();
	await access.getByLabel("Courier can send").check();
	await access.getByRole("button", { name: "Save" }).click();
	await expect(access).toBeHidden();

	const write = async (subject: string, recipient = "customer@example.org") => {
		const written = await request.post(`/api/mail/${slug}/${mailboxId}/outbox`, {
			headers: { authorization: `Bearer ${key}` },
			data: {
				action: "send",
				draft: crypto.randomUUID(),
				to: [recipient],
				subject,
				text: "It left on Monday.",
			},
		});
		if (written.status() === 403) return "refused";
		expect(written.status()).toBe(200);
		return ((await written.json()) as { state: string }).state;
	};

	expect(await write("Unknown recipient")).toBe("refused");

	// Its page says how its mail goes, and what bounds it with nobody reading it first.
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByRole("link", { name: "Courier", exact: true }).click();
	const sending = page.getByRole("region", { name: "Sending" });
	await expect(sending).toContainText("Writes up to 20 messages a day, each going on its own.");
	await expect(sending.getByRole("listitem")).toHaveText([
		/^Its 20 messages a day, counted as it writes them, waiting or not: all of them can go at once, and they refill evenly over 24 hours\. A new agent gets 20\.$/,
		/^The workspace's own limit of messages a day/,
		/^The workspace's suppression list/,
		/^Pause, above: its keys stop at once/,
		/^Activity, below, which records every message it sent on its own/,
	]);
	await expect(sending).toContainText(
		"A sender can still ask the agent to reply with sensitive information",
	);

	const policy = page.getByRole("dialog", { name: "What Courier can send" });
	const own = policy.getByLabel("It sends on its own", { exact: true });
	const toListed = policy.getByLabel("It sends on its own to those listed, and the rest waits");
	const allWaits = policy.getByLabel("Everything waits for approval");
	const list = policy.getByLabel("Allowed addresses and domains");
	const anyRecipient = policy.getByLabel("Allow any recipient and webhook host");
	const waitsAll =
		"Writes up to 20 messages a day, each waiting for approval unless it goes only to this workspace's own addresses.";

	// The list is a choice of its own, and needs someone on it. Typing in it chooses nothing.
	await sending.getByRole("button", { name: "Change" }).click();
	await expect(own).toBeChecked();
	await expect(anyRecipient).not.toBeChecked();
	await list.fill("customer@example.org");
	await expect(own).toBeChecked();
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	expect(await write("On its own")).toBe("sent");
	await sending.getByRole("button", { name: "Change" }).click();
	await list.fill("");
	await toListed.check();
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy.getByRole("alert")).toHaveText(
		"List at least one address or domain, or choose that everything waits.",
	);

	// An owner has everything wait.
	await allWaits.check();
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	await expect(sending).toContainText(waitsAll);
	expect(await write("Waits")).toBe("held");

	// Writing a list under "Everything waits" keeps the list and lets nothing through.
	await sending.getByRole("button", { name: "Change" }).click();
	await expect(allWaits).toBeChecked();
	await list.fill("customer@example.org");
	await expect(allWaits).toBeChecked();
	await expect(toListed).not.toBeChecked();
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	await expect(sending).toContainText(waitsAll);
	expect(await write("Still waits")).toBe("held");

	// Chosen, the list kept there counts. The page is read again first, as its words are the same
	// as before that save, so nothing on it says when the list has come back.
	await page.reload();
	await waitForHydration(page);
	await sending.getByRole("button", { name: "Change" }).click();
	await expect(list).toHaveValue("customer@example.org");
	await toListed.check();
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	await expect(sending).toContainText(
		"Writes up to 20 messages a day. To customer@example.org, and to this workspace's own addresses alone, it goes on its own; anything else waits for approval.",
	);
	expect(await write("Listed")).toBe("sent");

	// The owner can opt out of target restrictions independently of approval.
	await sending.getByRole("button", { name: "Change" }).click();
	await own.check();
	await anyRecipient.check();
	await expect(list).toHaveValue("customer@example.org");
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	await expect(sending).toContainText("each going on its own.");
	expect(await write("New recipient", "first-contact@example.net")).toBe("sent");

	// Its log has each message it sent on its own, with whom it went to.
	const activity = page.getByRole("region", { name: "Activity" });
	await expect(
		activity.getByText("Courier was refused a send to an unapproved recipient"),
	).toBeVisible();
	await expect(activity.getByText("Courier wrote a message that waits for approval")).toHaveCount(
		2,
	);
	const sentAlone = activity
		.getByRole("listitem")
		.filter({ hasText: /Courier sent a message.*On its own/ });
	await expect(sentAlone).toContainText("customer@example.org");
	// And what its owner chose, in words that are true of mail inside the workspace too.
	const byPeople = activity.getByRole("button", { name: "Changes by people" });
	await byPeople.click();
	await expect(activity.getByText(waitsAll).first()).toBeVisible();
});

/** Long enough that, on a phone, it has to give way to the rest of an address's row. */
const SORTER = "Sorter for the shop's sign-ups";

test("an owner creates a draft-replies key for a mailbox the agent can read", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId } = await supportMailbox(page, request, baseURL);
	const name = "Reply drafter";
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill(name);
	await page.getByRole("button", { name: "Create agent" }).click();
	await page.getByRole("button", { name: "Done" }).click();
	await page.getByRole("link", { name, exact: true }).click();
	await expect(page.getByRole("button", { name: "Draft-replies key" })).toHaveCount(0);

	await page.goto(`/${slug}/settings/mailboxes`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Choose who can read Support" }).click();
	const access = page.getByRole("dialog", { name: "Who can read Support" });
	await access.getByLabel(name, { exact: true }).check();
	await access.getByRole("button", { name: "Save" }).click();
	await expect(access).toBeHidden();

	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByRole("link", { name, exact: true }).click();
	await waitForHydration(page);
	await page.getByRole("button", { name: "Draft-replies key" }).click();
	const dialog = page.getByRole("dialog", { name: "Draft replies for Support" });
	await expect(dialog.getByText(mailboxId, { exact: true })).toBeVisible();
	const created = page.waitForRequest((call) => call.url().endsWith("/api/auth/agents/create-key"));
	await dialog.getByRole("button", { name: "Create key" }).click();
	expect((await created).postDataJSON()).toMatchObject({ scope: "draft-replies", mailboxId });
	const secret = await dialog.getByRole("textbox", { name: "Draft-replies key" }).inputValue();
	expect(secret.startsWith("gwm_")).toBe(true);
	const unrelated = await request.get("/api/v1/mailboxes", {
		headers: { authorization: `Bearer ${secret}` },
	});
	expect(unrelated.status()).toBe(403);
	await dialog.getByRole("button", { name: "Done" }).click();
	await page.reload();
	await waitForHydration(page);
	await page.getByRole("button", { name: "Draft-replies key" }).click();
	await expect(page.getByRole("textbox", { name: "Draft-replies key" })).toHaveCount(0);
});

test("an admin lets an agent make addresses, and the workspace's page says which it made", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, domain } = await supportMailbox(page, request, baseURL);

	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill(SORTER);
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	await page.getByRole("button", { name: "Done" }).click();
	await expect(page.getByText("Can't make addresses.")).toBeVisible();

	// An admin lets it hold a few, for two weeks each, on the workspace's domain.
	await page.getByRole("button", { name: `More for ${SORTER}` }).click();
	await page.getByRole("menuitem", { name: "Addresses" }).click();
	const limits = page.getByRole("dialog", { name: `Addresses ${SORTER} can make` });
	await limits.getByLabel("How many at once").fill("3");
	await limits.getByLabel("Each lasts at most, in days").fill("14");
	await limits.getByLabel(domain).check();
	await limits.getByRole("button", { name: "Save" }).click();
	await expect(limits).toBeHidden();
	await expect(
		page.getByText(`Makes up to 3 addresses at once on ${domain}, each lasting up to 14 days.`),
	).toBeVisible();

	// The mailbox lets it send, which an address of its own needs.
	await page.goto(`/${slug}/settings/mailboxes`);
	await waitForHydration(page);
	const card = page
		.getByRole("listitem")
		.filter({ has: page.getByRole("heading", { name: "Support" }) });
	await card.getByRole("button", { name: "Choose who can read Support" }).click();
	const access = page.getByRole("dialog", { name: "Who can read Support" });
	await access.getByLabel(SORTER, { exact: true }).check();
	await access.getByLabel(`${SORTER} can send`).check();
	await access.getByRole("button", { name: "Save" }).click();
	await expect(access).toBeHidden();
	// The home lists the agent first, for an admin, with what it holds and did.
	const glance = page
		.getByRole("list", { name: "Agents" })
		.getByRole("listitem")
		.filter({ hasText: SORTER });
	await expect(glance.getByText("No addresses of its own")).toBeVisible();
	await expect(glance.getByText("Hasn't used its key yet")).toBeVisible();

	// It makes one with its key, for a sign-up, and mail to it arrives.
	const made = await request.post(`/api/mail/${slug}/${mailboxId}/addresses`, {
		headers: { authorization: `Bearer ${key}` },
		data: { action: "make", domain, localPart: "signup-1" },
	});
	expect(made.status(), await made.text()).toBe(200);
	const address = `signup-1@${domain}`;
	expect(await made.json()).toMatchObject({ ok: true, address: { address } });
	const delivered = await request.post(
		`/cdn-cgi/local/email?from=shop@example.org&to=${encodeURIComponent(address)}`,
		{
			data: [
				"From: A Shop <shop@example.org>",
				`To: ${address}`,
				"Subject: Confirm your account",
				"Date: Mon, 09 Nov 2026 09:00:00 +0000",
				`Message-ID: <${Date.now()}.signup@example.org>`,
				"",
				"Click to confirm.",
				"",
			].join("\r\n"),
		},
	);
	expect(delivered.status()).toBe(200);

	// The home, still open, sees it within a look, with no reload: it asks every 15 seconds.
	await expect(glance.getByText("Holds 1 address")).toBeVisible({ timeout: 20_000 });
	await expect(glance.getByText(/^Last made an address, /)).toBeVisible();

	// The workspace's page lists it with who made it, and when it ends.
	await page.reload();
	await waitForHydration(page);
	const listed = card
		.getByRole("list", { name: "Addresses of Support" })
		.getByRole("listitem")
		.filter({
			hasText: address,
		});
	await expect(listed.getByText(`Made by ${SORTER}`)).toBeVisible();
	await expect(listed.getByRole("button", { name: `Remove ${address}` })).toBeVisible();
	// On a phone the agent's name gives way, and when it ends stays on one line.
	await page.setViewportSize({ width: 390, height: 844 });
	const ends = listed.getByText(/^Ends /);
	const lineHeight = await ends.evaluate((element) =>
		Number.parseFloat(getComputedStyle(element).lineHeight),
	);
	expect((await ends.boundingBox())?.height).toBeLessThan(lineHeight * 1.5);
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await expect(page.getByText("Holds 1 now.", { exact: false })).toBeVisible();
});

/** A one-pixel PNG. */
/** What Email Routing puts above a message whose sender Cloudflare proved to be example.org. */
const PROVED = [
	"Received: from mail.example.org (mail.example.org [192.0.2.1]) by cloudflare-email.net (unknown) id A for <x@example.com>",
	"Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.org; dmarc=pass header.from=example.org; spf=pass",
];

const PIXEL =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("an admin adds the workspace's Resend key, and a domain set to Resend sends through it", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, domain } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/settings/domains`);
	await waitForHydration(page);
	const row = page.getByRole("listitem").filter({ hasText: domain });
	const sendsWith = row.getByLabel("Sends with");
	await expect(sendsWith).toHaveValue("cloudflare");
	await expect(sendsWith.getByRole("option", { name: "Resend (add a key first)" })).toBeDisabled();

	await page.getByLabel("Resend key").fill("re_notOneResendKnows_1234");
	await page.getByRole("button", { name: "Add key" }).click();
	await expect(page.getByRole("alert")).toContainText("Resend doesn't take this key");
	await page.getByLabel("Resend key").fill(RESEND_STAND_IN_KEY);
	await page.getByRole("button", { name: "Add key" }).click();
	await expect(page.getByRole("status")).toContainText("It can only send");
	await expect(page.getByText(`re_…${RESEND_STAND_IN_KEY.slice(-4)}`)).toBeVisible();
	await expect(page.getByLabel("Resend key")).toHaveCount(0);

	await sendsWith.selectOption("resend");
	await expect(sendsWith).toHaveValue("resend");
	// It sends, but a key that can only send can't make the webhook that tells what became of it.
	await expect(row.getByRole("alert")).toContainText(
		"can't learn what became of mail sent through Resend",
	);
	await page.reload();
	await waitForHydration(page);
	await expect(row.getByLabel("Sends with")).toHaveValue("resend");

	const subject = `Through Resend ${unique("note")}`;
	await page.goto(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Write" }).click();
	const dialog = page.getByRole("dialog", { name: "New message" });
	await dialog.getByLabel("To").fill("someone@example.net");
	await dialog.getByLabel("Subject").fill(subject);
	await dialog.getByLabel("Message").fill("Sent by Resend.");
	await dialog.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("heading", { level: 1, name: subject })).toBeVisible();
	const thread = page.getByRole("list", { name: "Messages in this thread" });
	await expect(
		thread.getByRole("article", { name: /Support/ }).getByText("Sent", { exact: true }),
	).toBeVisible();

	const sent = (await (await request.get(`${resendStandIn}/sent`)).json()) as {
		from: string;
		to: string[];
		subject: string;
		text: string;
	}[];
	expect(sent.filter((one) => one.subject === subject)).toEqual([
		expect.objectContaining({
			from: `Support <help@${domain}>`,
			to: ["someone@example.net"],
			text: "Sent by Resend.",
		}),
	]);
});

test("an admin adds a webhook, which hears of mail as it arrives, signed, and can send a test", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	// The receiver, elsewhere: another host than the app's, as a webhook can't point at Mail.
	const received: { headers: IncomingHttpHeaders; body: string }[] = [];
	const receiver = createServer((incoming, answer) => {
		let body = "";
		incoming.on("data", (chunk) => {
			body += chunk;
		});
		incoming.on("end", () => {
			received.push({ headers: incoming.headers, body });
			answer.end("ok");
		});
	});
	await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
	const port = (receiver.address() as AddressInfo).port;
	const url = `http://127.0.0.1:${port}/mail`;
	try {
		await page.goto(`/${slug}/settings/webhooks`);
		await waitForHydration(page);
		await page.getByRole("button", { name: "Add webhook" }).click();
		const dialog = page.getByRole("dialog", { name: "Add webhook" });
		await dialog.getByLabel("URL").fill(url);
		await expect(dialog.getByLabel("Mail received")).toBeChecked();
		// What becomes of mail the workspace sends is heard only when chosen.
		await expect(dialog.getByLabel("Mail sent")).not.toBeChecked();
		await expect(dialog.getByLabel("Mail bounced")).not.toBeChecked();
		await expect(dialog.getByLabel("Every mailbox, those made later too")).toBeChecked();
		await dialog.getByRole("button", { name: "Add webhook" }).click();
		const secret = await page.getByLabel("Signing secret").inputValue();
		expect(secret).toMatch(/^whsec_/);
		await page.getByRole("button", { name: "Done" }).click();
		const row = page.getByRole("list", { name: "Webhooks" }).getByRole("listitem").first();
		await expect(row.getByText(url)).toBeVisible();
		await expect(row.getByText("Mail received · Every mailbox")).toBeVisible();

		await deliver("customer@example.org", [
			"From: A Customer <customer@example.org>",
			`To: ${to}`,
			"Subject: Tell the hook",
			"Date: Mon, 09 Nov 2026 09:00:00 +0000",
			`Message-ID: <${Date.now()}.hook@example.org>`,
			"",
			"Not in the webhook.",
			"",
		]);
		await expect.poll(() => received.length, { timeout: 15_000 }).toBe(1);
		const [delivery] = received;
		const id = delivery?.headers["webhook-id"];
		const timestamp = delivery?.headers["webhook-timestamp"];
		const mac = createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
			.update(`${id}.${timestamp}.${delivery?.body}`)
			.digest("base64");
		expect(delivery?.headers["webhook-signature"]).toBe(`v1,${mac}`);
		const payload = JSON.parse(delivery?.body ?? "{}");
		expect(payload).toMatchObject({
			type: "message.received",
			data: { mailbox: { id: mailboxId, name: "Support" }, message: { subject: "Tell the hook" } },
		});
		expect(delivery?.body).not.toContain("Not in the webhook.");

		// The page shows what was delivered, and sends a test.
		await page.reload();
		await waitForHydration(page);
		await row.getByText("Recent deliveries").click();
		await expect(row.getByRole("list", { name: "Recent deliveries" })).toContainText("Delivered");
		await row.getByRole("button", { name: "Send test" }).click();
		await expect(page.getByText("Test event queued")).toBeVisible();
		await expect.poll(() => received.length, { timeout: 15_000 }).toBe(2);
		expect(JSON.parse(received[1]?.body ?? "{}").type).toBe("webhook.test");
	} finally {
		await new Promise((resolve) => receiver.close(resolve));
	}
});

test("the sending dialog omits webhookHosts while old hosts are pending", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill("Listener");
	await page.getByRole("button", { name: "Create agent" }).click();
	await page.getByRole("button", { name: "Done" }).click();
	await page.route("**/api/auth/agents/policy?*", async (route) => {
		const response = await route.fetch();
		await route.fulfill({
			response,
			json: { ...(await response.json()), webhookHostsPending: true },
		});
	});
	await page.getByRole("button", { name: "More for Listener" }).click();
	await page.getByRole("menuitem", { name: "Sending" }).click();
	const dialog = page.getByRole("dialog", { name: "What Listener can send" });
	await expect(dialog.getByLabel("Allowed webhook hosts")).toBeDisabled();
	await dialog.getByLabel("Messages a day").fill("5");
	const saving = page.waitForRequest((request) =>
		request.url().endsWith("/api/auth/agents/set-policy"),
	);
	await dialog.getByRole("button", { name: "Save" }).click();
	const body = (await saving).postDataJSON();
	expect(body.sendPerDay).toBe(5);
	expect(body).not.toHaveProperty("webhookHosts");
	await expect(dialog).toBeHidden();
});

test("an agent makes a webhook of its own, which an admin sees as the agent's and can pause or delete", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug } = await supportMailbox(page, request, baseURL);
	await page.goto(`/${slug}/settings/agents`);
	await waitForHydration(page);
	await page.getByLabel("Agent name").fill("Listener");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	const headers = { authorization: `Bearer ${key}` };
	const url = "https://hooks.example.net/agent";
	await page.getByRole("button", { name: "Done" }).click();
	await page.getByRole("button", { name: "More for Listener" }).click();
	await page.getByRole("menuitem", { name: "Sending" }).click();
	const policy = page.getByRole("dialog", { name: "What Listener can send" });
	await policy.getByLabel("Allowed webhook hosts").fill("hooks.example.net");
	await policy.getByRole("button", { name: "Save" }).click();
	await expect(policy).toBeHidden();
	const refused = await request.post("/api/v1/webhooks", {
		headers,
		data: { url: "https://unlisted.example.org/receiver", events: ["message.received"] },
	});
	expect(refused.status()).toBe(403);
	await page.getByRole("link", { name: "Listener", exact: true }).click();
	await expect(page.getByText("Listener was refused a webhook host")).toBeVisible();
	await expect(page.getByText("unlisted.example.org", { exact: true })).toBeVisible();
	const made = await request.post("/api/v1/webhooks", {
		headers,
		data: { url, events: ["message.received"] },
	});
	expect(made.status()).toBe(200);

	await page.goto(`/${slug}/settings/webhooks`);
	await waitForHydration(page);
	const row = page.getByRole("list", { name: "Webhooks" }).getByRole("listitem").first();
	await expect(row.getByText(url)).toBeVisible();
	await expect(row.getByText("Mail received · Every mailbox it may read")).toBeVisible();
	await expect(row.getByText(/^Made by Listener, for itself/)).toBeVisible();
	// Where it goes and its secret are the agent's; pausing and deleting it are the admin's.
	await row.getByRole("button", { name: `More for ${url}` }).click();
	await expect(page.getByRole("menuitem", { name: "Edit" })).toHaveCount(0);
	await expect(page.getByRole("menuitem", { name: "New secret" })).toHaveCount(0);
	await page.getByRole("menuitem", { name: "Pause" }).click();
	await expect(row.getByText("Paused")).toBeVisible();
	const listed = await (await request.get("/api/v1/webhooks", { headers })).json();
	expect(listed.webhooks).toEqual([expect.objectContaining({ url, active: false })]);

	await row.getByRole("button", { name: `More for ${url}` }).click();
	await page.getByRole("menuitem", { name: "Delete webhook" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
	await expect(page.getByText("No webhooks yet.")).toBeVisible();
	expect((await (await request.get("/api/v1/webhooks", { headers })).json()).webhooks).toEqual([]);
});

test("new mail is bold, counted beside its mailbox, and read once opened", async ({
	page,
	request,
	baseURL,
}) => {
	const { slug, mailboxId, to, deliver } = await supportMailbox(page, request, baseURL);
	// The home is the mail now: it opens the only mailbox, which is the first look at it.
	await page.goto(`/${slug}`);
	await expect(page).toHaveURL(`/${slug}/mailboxes/${mailboxId}`);
	await waitForHydration(page);
	await deliver("guest@example.org", [
		"From: A Guest <guest@example.org>",
		`To: ${to}`,
		"Subject: Is lunch included?",
		"Date: Sun, 08 Nov 2026 12:00:00 +0000",
		`Message-ID: <${Date.now()}.guest@example.org>`,
		"",
		"We'd like to know before we book.",
		"",
	]);

	await page.reload();
	await waitForHydration(page);
	const mailboxes = page.getByRole("list", { name: "Mailboxes" });
	await expect(mailboxes.getByRole("link", { name: /Support.*unread: 1/ })).toBeVisible();
	const threads = page.getByRole("list", { name: "Threads in Support" });
	await threads.getByRole("link", { name: /^Unread: A Guest.*Is lunch included\?/ }).click();
	await expect(page.getByRole("heading", { level: 1, name: "Is lunch included?" })).toBeVisible();
	await expect(mailboxes.getByRole("link", { name: /unread/ })).toHaveCount(0);

	// On a phone the way back is on the page, not behind the menu.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("link", { name: "Back to Support" }).click();
	await expect(page).toHaveURL(`/${slug}/mailboxes/${mailboxId}`);
	await expect(threads.getByRole("link", { name: /^A Guest.*Is lunch included\?/ })).toBeVisible();
});

test.describe("in a browser far from the server, in another language", () => {
	test.use({
		locale: "de-DE",
		// Where it is another day than in UTC, which is what the server writes.
		timezoneId: new Date().getUTCHours() < 12 ? "Etc/GMT+12" : "Pacific/Kiritimati",
	});

	// Each page is loaded from the server; the fixture fails the test when React renders one again.
	test("pages keep the server's page and show the reader's times", async ({
		page,
		request,
		baseURL,
	}) => {
		const { slug, mailboxId, deliver, to } = await supportMailbox(page, request, baseURL);
		await deliver("visitor@example.com", [
			"From: Visitor <visitor@example.com>",
			`To: ${to}`,
			"Subject: Opening hours",
			`Message-ID: <${unique("hours")}@example.com>`,
			"",
			"When do you open?",
		]);
		await page.goto(`/${slug}/settings/members`);
		await waitForHydration(page);
		await page.getByLabel("Email address").fill(newPerson("guest").email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		const invitation = await page.getByLabel("Invite link").first().inputValue();

		// As when minutes pass between the server's page and the browser's first render of it.
		await page.clock.setSystemTime(Date.now() + 5 * 60_000);
		const times = page.getByRole("main").locator("time[title]");
		const reads = async (path: string, least: number) => {
			await page.goto(path);
			await waitForHydration(page);
			await expect(times.first(), path).not.toHaveAttribute("title", /UTC/);
			const titles = await times.evaluateAll((all) =>
				all.map((time) => time.getAttribute("title")),
			);
			expect(titles.length, path).toBeGreaterThanOrEqual(least);
			expect(titles.join("\n"), path).not.toContain("UTC");
		};
		// The invitation's end and the day its admin joined.
		await reads(`/${slug}/settings/members`, 2);
		await reads(`/${slug}/mailboxes/${mailboxId}`, 1);
		await page.getByRole("link", { name: /Opening hours/ }).click();
		await expect(page).toHaveURL(/\/threads\//);
		await reads(page.url(), 1);

		await page.goto(invitation);
		await waitForHydration(page);
		await expect(page.getByText(/The invitation expires in /)).toBeVisible();
	});
});
