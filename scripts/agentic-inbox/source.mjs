import { createHash } from "node:crypto";

export class ExportError extends Error {
	constructor(code) {
		super(code);
		this.name = "ExportError";
		this.code = code;
	}
}

const fail = (code) => {
	throw new ExportError(code);
};
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value) => typeof value === "string" && value.length > 0;
const nullableText = (value) => value === null || typeof value === "string";
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const id = (value) => string(value) && value.length <= 512 && value !== "." && value !== "..";
const enc = (value) => encodeURIComponent(value);
export const MAX_SOURCE_RESPONSE_BYTES = 25 * 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_MESSAGES = 100_000;
const MAX_PAGES = 10_000;
const jsonSize = (value) => Buffer.byteLength(JSON.stringify(value));
const draft = (folder) =>
	folder.id.trim().toLowerCase() === "draft" || folder.name.trim().toLowerCase() === "drafts";
const listFields = ["date", "subject", "sender", "recipient", "cc", "bcc", "thread_id"];
const flags = ["read", "starred"];
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const upstream = "cloudflare/agentic-inbox@48039bb6785af34e592c2966f87cde2b255c4c80";

export function validateManifest(value) {
	if (!object(value) || !Array.isArray(value.mailboxes) || value.mailboxes.length === 0)
		fail("MANIFEST_INVALID");
	const ids = new Set();
	const addresses = new Set();
	for (const row of value.mailboxes) {
		if (
			!object(row) ||
			!id(row.id) ||
			!string(row.email) ||
			ids.has(row.id) ||
			addresses.has(row.email.toLowerCase())
		)
			fail("MANIFEST_INVALID");
		ids.add(row.id);
		addresses.add(row.email.toLowerCase());
	}
	return value.mailboxes.map(({ id, email }) => ({ id, email }));
}

function validateMailboxList(value, expected) {
	if (!Array.isArray(value) || value.length !== expected.length) fail("SOURCE_MISMATCH");
	const found = new Map();
	for (const row of value) {
		if (!object(row) || !id(row.id) || !string(row.email) || found.has(row.id))
			fail("SOURCE_MISMATCH");
		found.set(row.id, row.email);
	}
	for (const row of expected) if (found.get(row.id) !== row.email) fail("SOURCE_MISMATCH");
}

function validateFolders(value) {
	if (!Array.isArray(value)) fail("FOLDERS_INVALID");
	const ids = new Set();
	for (const row of value) {
		if (
			!object(row) ||
			!id(row.id) ||
			!string(row.name) ||
			!integer(row.unreadCount) ||
			ids.has(row.id)
		)
			fail("FOLDERS_INVALID");
		ids.add(row.id);
	}
	return value;
}

function checkListRow(row, folderId) {
	if (
		!object(row) ||
		!id(row.id) ||
		!id(row.folder_id) ||
		row.folder_id !== folderId ||
		!listFields.every((field) => nullableText(row[field])) ||
		!flags.every((field) => typeof row[field] === "boolean") ||
		!nullableText(row.snippet)
	)
		fail("PAGE_INVALID");
	if (row.folder_id.toLowerCase() === "draft") fail("DRAFT_ROUTE");
}

function checkDetail(row, listRow) {
	if (
		!object(row) ||
		row.id !== listRow.id ||
		row.folder_id !== listRow.folder_id ||
		!listFields.every((field) => row[field] === listRow[field]) ||
		!flags.every((field) => row[field] === listRow[field]) ||
		!Array.isArray(row.attachments)
	)
		fail("DETAIL_INVALID");
	for (const key of [
		"body",
		"in_reply_to",
		"email_references",
		"thread_id",
		"message_id",
		"raw_headers",
	])
		if (!(row[key] === null || typeof row[key] === "string")) fail("DETAIL_INVALID");
	const ids = new Set();
	for (const attachment of row.attachments) {
		if (
			!object(attachment) ||
			!id(attachment.id) ||
			attachment.email_id !== row.id ||
			typeof attachment.filename !== "string" ||
			typeof attachment.mimetype !== "string" ||
			!integer(attachment.size) ||
			!(attachment.content_id === null || typeof attachment.content_id === "string") ||
			!(attachment.disposition === null || typeof attachment.disposition === "string") ||
			ids.has(attachment.id)
		)
			fail("ATTACHMENT_INVALID");
		ids.add(attachment.id);
	}
}

export async function readSource(read, manifest, { includeContents = false } = {}) {
	const expected = validateManifest(manifest);
	let bytes = 0;
	let messageCount = 0;
	let attachmentCount = 0;
	let sizeDiscrepancies = 0;
	const bounded = async (path, mode = "json") => {
		const value = await read(path, mode);
		const size = mode === "bytes" ? (Buffer.isBuffer(value) ? value.length : -1) : jsonSize(value);
		bytes += size;
		if (size < 0 || size > MAX_SOURCE_RESPONSE_BYTES || bytes > MAX_ARCHIVE_BYTES)
			fail("SIZE_LIMIT");
		return value;
	};
	const checkManifest = async () =>
		validateMailboxList(await bounded("/api/v1/mailboxes"), expected);
	await checkManifest();
	const mailboxes = [];
	for (const mailbox of expected) {
		const prefix = `/api/v1/mailboxes/${enc(mailbox.id)}`;
		const eligibleFolders = async () =>
			validateFolders(await bounded(`${prefix}/folders`)).filter((folder) => !draft(folder));
		const folders = await eligibleFolders();
		const records = [];
		const seen = new Set();
		const folderPlans = [];
		const listChecks = [];
		for (const folder of folders) {
			let total;
			let collected = 0;
			for (let page = 1; page <= MAX_PAGES; page++) {
				const path = `${prefix}/emails?folder=${enc(folder.id)}&page=${page}&limit=100&threaded=false`;
				const result = await bounded(path);
				if (
					!object(result) ||
					!Array.isArray(result.emails) ||
					!integer(result.totalCount) ||
					result.totalCount > MAX_MESSAGES ||
					result.emails.length > 100 ||
					(total !== undefined && total !== result.totalCount)
				)
					fail("PAGE_INVALID");
				listChecks.push({ path, sha256: digest(result) });
				total = result.totalCount;
				if (result.emails.length !== Math.min(100, total - collected)) fail("PAGE_INVALID");
				for (const row of result.emails) {
					checkListRow(row, folder.id);
					if (seen.has(row.id)) fail("PAGE_INVALID");
					seen.add(row.id);
					if (++messageCount > MAX_MESSAGES) fail("SIZE_LIMIT");
					if (includeContents) {
						const detail = await bounded(`${prefix}/emails/${enc(row.id)}`);
						checkDetail(detail, row);
						const attachments = [];
						for (const item of detail.attachments) {
							const content = await bounded(
								`${prefix}/emails/${enc(row.id)}/attachments/${enc(item.id)}`,
								"bytes",
							);
							if (content.length !== item.size) sizeDiscrepancies++;
							attachmentCount++;
							attachments.push({
								...item,
								actual_size: content.length,
								sha256: createHash("sha256").update(content).digest("hex"),
								base64: content.toString("base64"),
							});
						}
						records.push({ list: row, detail: { ...detail, attachments } });
					}
				}
				collected += result.emails.length;
				if (collected === total) break;
				if (page === MAX_PAGES) fail("PAGE_INVALID");
			}
			folderPlans.push({ id: folder.id, name: folder.name, messageCount: collected });
		}
		if (digest(await eligibleFolders()) !== digest(folders)) fail("FOLDERS_CHANGED");
		for (const check of listChecks) {
			if (digest(await bounded(check.path)) !== check.sha256) fail("PAGE_INVALID");
		}
		mailboxes.push({ id: mailbox.id, email: mailbox.email, folders: folderPlans, records });
		await checkManifest();
	}
	const archive = {
		format: "gateweave-agentic-inbox-source",
		version: 1,
		upstream,
		mailboxes,
	};
	if (includeContents && jsonSize(archive) > MAX_ARCHIVE_BYTES) fail("SIZE_LIMIT");
	return {
		archive,
		counts: {
			mailboxes: mailboxes.length,
			folders: mailboxes.reduce((n, m) => n + m.folders.length, 0),
			messages: messageCount,
			attachments: attachmentCount,
			sizeDiscrepancies,
		},
	};
}

export function validateArchive(archive) {
	if (
		!object(archive) ||
		archive.format !== "gateweave-agentic-inbox-source" ||
		archive.version !== 1 ||
		archive.upstream !== upstream ||
		!Array.isArray(archive.mailboxes)
	)
		fail("ARCHIVE_INVALID");
	let messages = 0;
	let attachments = 0;
	let sizeDiscrepancies = 0;
	validateManifest(archive);
	for (const mailbox of archive.mailboxes) {
		if (
			!object(mailbox) ||
			!string(mailbox.id) ||
			!string(mailbox.email) ||
			!Array.isArray(mailbox.folders) ||
			!Array.isArray(mailbox.records)
		)
			fail("ARCHIVE_INVALID");
		const folderIds = new Set();
		for (const folder of mailbox.folders) {
			if (
				!object(folder) ||
				!string(folder.id) ||
				!string(folder.name) ||
				!integer(folder.messageCount) ||
				draft(folder) ||
				folderIds.has(folder.id)
			)
				fail("ARCHIVE_INVALID");
			folderIds.add(folder.id);
		}
		const recordIds = new Set();
		const countsByFolder = new Map();
		for (const record of mailbox.records) {
			if (!object(record) || !object(record.list)) fail("ARCHIVE_INVALID");
			checkListRow(record.list, record.list.folder_id);
			if (!folderIds.has(record.list.folder_id) || recordIds.has(record.list.id))
				fail("ARCHIVE_INVALID");
			recordIds.add(record.list.id);
			countsByFolder.set(
				record.list.folder_id,
				(countsByFolder.get(record.list.folder_id) ?? 0) + 1,
			);
			checkDetail(record.detail, record.list);
			messages++;
			for (const attachment of record.detail.attachments) {
				if (
					!integer(attachment.actual_size) ||
					!string(attachment.sha256) ||
					typeof attachment.base64 !== "string" ||
					attachment.actual_size > MAX_SOURCE_RESPONSE_BYTES ||
					attachment.base64.length !== 4 * Math.ceil(attachment.actual_size / 3)
				)
					fail("ARCHIVE_INVALID");
				const content = Buffer.from(attachment.base64, "base64");
				if (
					content.length !== attachment.actual_size ||
					content.toString("base64") !== attachment.base64 ||
					createHash("sha256").update(content).digest("hex") !== attachment.sha256
				)
					fail("ARCHIVE_INVALID");
				if (attachment.size !== attachment.actual_size) sizeDiscrepancies++;
				attachments++;
			}
		}
		for (const folder of mailbox.folders)
			if (
				countsByFolder.get(folder.id) !== folder.messageCount &&
				!(folder.messageCount === 0 && !countsByFolder.has(folder.id))
			)
				fail("ARCHIVE_INVALID");
	}
	return {
		mailboxes: archive.mailboxes.length,
		folders: archive.mailboxes.reduce((n, m) => n + m.folders.length, 0),
		messages,
		attachments,
		sizeDiscrepancies,
	};
}
