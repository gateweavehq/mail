import { createHash } from "node:crypto";
import { browserSession, cdpEndpoint, sourceOrigin } from "./browser.mjs";
import { decryptArchive } from "./envelope.mjs";
import { ExportError, validateArchive } from "./source.mjs";

const fail = (code) => {
	throw new ExportError(code);
};
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const targetId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const epochMillis = (value) => Number.isSafeInteger(value) && value >= 0;
const fields = (value, expected) =>
	object(value) &&
	Object.keys(value).length === expected.length &&
	expected.every((key) => Object.hasOwn(value, key));
const sha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
// Match the Worker's z.email().max(320) without a CLI dependency on Zod.
const SOURCE_ADDRESS =
	/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const counts = (body) => ({
	messages: body.messages.length,
	folders: body.folders.length,
	attachments: body.messages.reduce((n, m) => n + m.attachments.length, 0),
});
const historyPath = (slug, id) =>
	`/api/mail/${encodeURIComponent(slug)}/${encodeURIComponent(id)}/history`;

// Keep the structure limits in sync with apps/web/src/server/mailbox/history.ts.
function checkJsonShape(text) {
	let depth = 0;
	let tokens = 0;
	let quoted = false;
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (quoted) {
			if (char === "\\") index += 1;
			else if (char === '"') quoted = false;
			continue;
		}
		if (char === '"') quoted = true;
		else if (char === "{" || char === "[") depth++;
		else if (char === "}" || char === "]") depth--;
		else if (char !== ":" && char !== ",") continue;
		if (depth > 6 || depth < 0 || ++tokens > 60_000) fail("TARGET_SIZE_LIMIT");
	}
}

export function validateTarget(manifest, archive) {
	if (
		!fields(manifest, ["slug", "workspaceId", "entries"]) ||
		!targetId(manifest.slug) ||
		!targetId(manifest.workspaceId) ||
		!Array.isArray(manifest.entries) ||
		manifest.entries.length !== archive.mailboxes.length ||
		manifest.entries.length === 0
	)
		fail("TARGET_INVALID");
	const source = new Set(archive.mailboxes.map((m) => m.email));
	const seen = new Set();
	const ids = new Set();
	for (const row of manifest.entries) {
		if (
			!fields(row, ["sourceAddress", "mailboxId", "expectedSha256"]) ||
			!source.has(row.sourceAddress) ||
			!targetId(row.mailboxId) ||
			!(row.expectedSha256 === null || sha(row.expectedSha256)) ||
			seen.has(row.sourceAddress) ||
			ids.has(row.mailboxId)
		)
			fail("TARGET_INVALID");
		seen.add(row.sourceAddress);
		ids.add(row.mailboxId);
	}
	return manifest;
}

export function projectMailbox(mailbox, workspaceId, mailboxId) {
	if (
		typeof mailbox.email !== "string" ||
		mailbox.email.length > 320 ||
		!SOURCE_ADDRESS.test(mailbox.email)
	)
		fail("TARGET_INVALID");
	const body = {
		version: 1,
		target: { workspaceId, mailboxId },
		source: { system: "cloudflare-agentic-inbox", address: mailbox.email },
		folders: mailbox.folders.map(({ id, name }) => ({ id, name })),
		messages: mailbox.records.map(({ detail: m }) => ({
			id: m.id,
			folder_id: m.folder_id,
			subject: m.subject,
			sender: m.sender,
			recipient: m.recipient,
			cc: m.cc,
			bcc: m.bcc,
			date: m.date,
			read: m.read,
			starred: m.starred,
			body: m.body,
			in_reply_to: m.in_reply_to,
			email_references: m.email_references,
			thread_id: m.thread_id,
			message_id: m.message_id,
			raw_headers: m.raw_headers,
			attachments: m.attachments.map((a) => ({
				id: a.id,
				filename: a.filename,
				mimetype: a.mimetype,
				size: a.actual_size,
				...(a.size !== a.actual_size ? { sourceSize: a.size } : {}),
				content_id: a.content_id,
				disposition: a.disposition,
				sha256: a.sha256,
				bytesBase64: a.base64,
			})),
		})),
	};
	const n = counts(body);
	if (n.folders > 500 || n.messages > 500 || n.attachments > 1000) fail("TARGET_SIZE_LIMIT");
	const text = JSON.stringify(body);
	if (Buffer.byteLength(text) > 8 * 1024 * 1024) fail("TARGET_SIZE_LIMIT");
	checkJsonShape(text);
	return { body, sha256: createHash("sha256").update(text).digest("hex"), counts: n };
}

function liveMatch(directory, sourceAddress, mailboxId) {
	if (
		!object(directory) ||
		!Array.isArray(directory.domains) ||
		!Array.isArray(directory.mailboxes)
	)
		fail("TARGET_SCOPE");
	const at = sourceAddress.lastIndexOf("@");
	if (at < 1) fail("TARGET_SCOPE");
	const addressKey = sourceAddress.toLowerCase();
	const local = addressKey.slice(0, at);
	const domain = addressKey.slice(at + 1);
	if (!directory.domains.some((d) => object(d) && d.name === domain && epochMillis(d.verifiedAt)))
		fail("TARGET_SCOPE");
	const matches = [];
	for (const mailbox of directory.mailboxes) {
		if (!object(mailbox) || !Array.isArray(mailbox.addresses)) continue;
		for (const address of mailbox.addresses) {
			if (!object(address) || address.address !== addressKey) continue;
			matches.push({ mailbox, address });
		}
	}
	if (matches.length) {
		const { mailbox, address } = matches[0];
		if (
			matches.length !== 1 ||
			mailbox.id !== mailboxId ||
			address.domainProved !== true ||
			address.madeBy !== null ||
			!(
				address.expiresAt === null ||
				(epochMillis(address.expiresAt) && address.expiresAt > Date.now())
			)
		)
			fail("TARGET_MAPPING");
		return;
	}
	const fallback = directory.mailboxes.filter((m) => object(m) && m.name === local);
	if (fallback.length !== 1 || fallback[0].id !== mailboxId) fail("TARGET_MAPPING");
}

// Runs only in the existing signed-in target tab. No browser state is returned to Node.
export async function destinationPage(origin, path, method, body, expected) {
	if (location.origin !== origin) return { ok: false };
	const target = new URL(path, origin);
	const history = /^\/api\/mail\/[^/]+\/[^/]+\/history$/;
	const allowedGet =
		target.pathname === "/api/auth/organization/list" ||
		/^\/api\/directory\/[^/]+$/.test(target.pathname) ||
		history.test(target.pathname);
	if (
		target.origin !== origin ||
		target.search ||
		target.hash ||
		(method === "GET"
			? !allowedGet
			: method !== "POST" ||
				!history.test(target.pathname) ||
				!body ||
				!["none", "hash"].includes(expected?.kind))
	)
		return { ok: false };
	try {
		const response = await fetch(target.href, {
			method,
			credentials: "same-origin",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.timeout(20000),
			...(method === "POST"
				? {
						headers: {
							"content-type": "application/json",
							"x-mail-history-expected": expected.kind === "none" ? "none" : expected.sha256,
						},
						body: JSON.stringify(body),
					}
				: {}),
		});
		if (
			new URL(response.url).origin !== origin ||
			response.url !== target.href ||
			!response.headers.get("content-type")?.includes("application/json")
		)
			return { ok: false };
		const content = await response.text();
		if (content.length > 1024 * 1024) return { ok: false };
		return { ok: true, status: response.status, value: JSON.parse(content) };
	} catch {
		return { ok: false };
	}
}

export function destinationAllowed(path, method, manifest) {
	if (method === "GET" && path === "/api/auth/organization/list") return true;
	if (!object(manifest) || !targetId(manifest.slug) || !Array.isArray(manifest.entries))
		return false;
	if (method === "GET" && path === `/api/directory/${encodeURIComponent(manifest.slug)}`)
		return true;
	return (
		(method === "GET" || method === "POST") &&
		manifest.entries.some(
			(row) =>
				object(row) &&
				targetId(row.mailboxId) &&
				path === historyPath(manifest.slug, row.mailboxId),
		)
	);
}

export async function browserDestination(originInput, cdpInput, manifest) {
	const origin = sourceOrigin(originInput);
	cdpEndpoint(cdpInput);
	const session = await browserSession(origin, cdpInput);
	return {
		async request(path, method = "GET", body = null, expected = null) {
			if (
				!destinationAllowed(path, method, manifest) ||
				(method === "POST" && (!body || !expected))
			)
				fail("TARGET_PATH");
			const args = [origin, path, method, body, expected].map((v) => JSON.stringify(v));
			const result = await session.evaluate(`(${destinationPage.toString()})(${args.join(",")})`);
			if (!result?.ok) fail("TARGET_REQUEST_FAILED");
			return result;
		},
		close: session.close,
	};
}

export async function importArchive(request, envelope, privatePem, manifest, apply = false) {
	const archive = decryptArchive(envelope, privatePem);
	validateArchive(archive);
	validateTarget(manifest, archive);
	const receipt = { checked: 0, written: 0, exactlyExisting: 0 };
	try {
		const orgs = await request("/api/auth/organization/list");
		if (
			orgs.status !== 200 ||
			!Array.isArray(orgs.value) ||
			orgs.value.filter((o) => object(o) && o.slug === manifest.slug).length !== 1 ||
			orgs.value.find((o) => object(o) && o.slug === manifest.slug).id !== manifest.workspaceId
		)
			fail("TARGET_SCOPE");
		const directory = await request(`/api/directory/${encodeURIComponent(manifest.slug)}`);
		if (directory.status !== 200) fail("TARGET_SCOPE");
		const bySource = new Map(archive.mailboxes.map((m) => [m.email, m]));
		const prepared = [];
		for (const row of manifest.entries) {
			liveMatch(directory.value, row.sourceAddress, row.mailboxId);
			const projection = projectMailbox(
				bySource.get(row.sourceAddress),
				manifest.workspaceId,
				row.mailboxId,
			);
			const path = historyPath(manifest.slug, row.mailboxId);
			const status = await request(path);
			if (
				status.status !== 200 ||
				!object(status.value) ||
				!(
					status.value.history === null ||
					(object(status.value.history) &&
						sha(status.value.history.sha256) &&
						["messages", "folders", "attachments"].every(
							(k) => Number.isSafeInteger(status.value.history[k]) && status.value.history[k] >= 0,
						))
				)
			)
				fail("TARGET_HISTORY");
			const live = status.value.history;
			const expected = row.expectedSha256?.toLowerCase() ?? null;
			if (
				live?.sha256.toLowerCase() !== expected &&
				live?.sha256.toLowerCase() !== projection.sha256 &&
				!(live === null && expected === null)
			)
				fail("TARGET_CONFLICT");
			if (
				live &&
				live.sha256.toLowerCase() === projection.sha256 &&
				Object.entries(projection.counts).some(([k, v]) => live[k] !== v)
			)
				fail("TARGET_CONFLICT");
			prepared.push({ path, projection, live, expected });
			receipt.checked++;
		}
		if (!apply)
			return {
				state: "planned",
				...receipt,
				hashes: prepared.map((p) => p.projection.sha256),
				...prepared.reduce(
					(n, p) => ({
						folders: n.folders + p.projection.counts.folders,
						messages: n.messages + p.projection.counts.messages,
						attachments: n.attachments + p.projection.counts.attachments,
					}),
					{ folders: 0, messages: 0, attachments: 0 },
				),
			};
		for (const item of prepared) {
			if (item.live?.sha256.toLowerCase() === item.projection.sha256) {
				await verifyReadback(request, item);
				receipt.exactlyExisting++;
				continue;
			}
			const result = await request(
				item.path,
				"POST",
				item.projection.body,
				item.expected === null ? { kind: "none" } : { kind: "hash", sha256: item.expected },
			);
			if (
				result.status !== 200 ||
				!object(result.value) ||
				!["published", "unchanged"].includes(result.value.status) ||
				result.value.sha256 !== item.projection.sha256
			)
				fail("TARGET_WRITE_FAILED");
			const published = result.value.status === "published";
			try {
				await verifyReadback(request, item);
			} catch (error) {
				if (published) receipt.publishedUnverified = 1;
				throw error;
			}
			if (published) receipt.written++;
			else receipt.exactlyExisting++;
		}
		return { state: "applied", ...receipt };
	} catch (error) {
		const failure = new ExportError(error instanceof ExportError ? error.code : "TARGET_FAILED");
		failure.receipt = receipt;
		throw failure;
	}
}

async function verifyReadback(request, { path, projection }) {
	const readback = await request(path);
	const history = readback.value?.history;
	if (
		readback.status !== 200 ||
		!object(history) ||
		history.sha256 !== projection.sha256 ||
		Object.entries(projection.counts).some(([k, v]) => history[k] !== v)
	)
		fail("TARGET_READBACK_FAILED");
}
