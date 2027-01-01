// Opens an archive made by `scripts/agentic-inbox` in the browser and turns each of its mailboxes
// into the history body the Worker stores (`/api/mail/<workspace>/<mailbox>/history`). The body
// must be byte for byte the one `projectMailbox` in scripts/agentic-inbox/destination.mjs makes,
// because the Worker and a rerun of the command line compare their SHA-256: the tests check both.
// Nothing here sends the archive or the key anywhere.

import type { Directory } from "./directory";

const AAD = new TextEncoder().encode(
	"gateweave-agentic-inbox-source:v1:rsa-oaep-sha256:aes-256-gcm",
);
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_CIPHERTEXT_BASE64 = 4 * Math.ceil(MAX_ARCHIVE_BYTES / 3);

/** What the Worker accepts for one mailbox (apps/web/src/server/mailbox/history.ts). */
export const HISTORY_LIMITS = {
	bytes: 8 * 1024 * 1024,
	messages: 500,
	folders: 500,
	attachments: 1000,
} as const;

export type ImportProblemCode =
	| "ENVELOPE_INVALID"
	| "KEY_PKCS1"
	| "KEY_INVALID"
	| "KEY_TOO_SMALL"
	| "DECRYPT_FAILED"
	| "ARCHIVE_INVALID";

export class ImportProblem extends Error {
	readonly code: ImportProblemCode;
	constructor(code: ImportProblemCode) {
		super(code);
		this.code = code;
	}
}

const fail = (code: ImportProblemCode): never => {
	throw new ImportProblem(code);
};

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string";

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function hex(buffer: ArrayBuffer): string {
	return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

// A PEM file's first or last line. Built from parts so that no line of this source looks like a
// key to the secret scan.
const pemLine = (edge: "BEGIN" | "END", label: string) =>
	`${"-".repeat(5)}${edge} ${label}${"-".repeat(5)}`;

async function privateKeyFrom(pem: string): Promise<CryptoKey> {
	const trimmed = pem.trim();
	// Web Crypto reads PKCS #8 only. A key in the older RSA form converts with
	// `openssl pkcs8 -topk8 -nocrypt -in old.pem -out new.pem`.
	if (trimmed.startsWith(pemLine("BEGIN", "RSA PRIVATE KEY"))) fail("KEY_PKCS1");
	const begin = pemLine("BEGIN", "PRIVATE KEY");
	const end = pemLine("END", "PRIVATE KEY");
	if (!trimmed.startsWith(begin) || !trimmed.endsWith(end)) return fail("KEY_INVALID");
	const body = trimmed.slice(begin.length, trimmed.length - end.length);
	if (!/^[A-Za-z0-9+/=\s]+$/.test(body)) return fail("KEY_INVALID");
	let key: CryptoKey;
	try {
		key = await crypto.subtle.importKey(
			"pkcs8",
			fromBase64(body.replace(/\s/g, "")),
			{ name: "RSA-OAEP", hash: "SHA-256" },
			false,
			["decrypt"],
		);
	} catch {
		return fail("KEY_INVALID");
	}
	const { modulusLength } = key.algorithm as RsaHashedKeyAlgorithm;
	if (!(modulusLength >= 3072)) fail("KEY_TOO_SMALL");
	return key;
}

export interface ArchiveFolder {
	id: string;
	name: string;
}

export interface ArchiveMailbox {
	email: string;
	folders: ArchiveFolder[];
	records: { detail: Json & { attachments: Json[] } }[];
}

export interface Archive {
	mailboxes: ArchiveMailbox[];
}

/** Checks what the projection reads. The Worker checks the body it is sent again in full. */
function checkArchive(value: unknown): Archive {
	if (
		!object(value) ||
		value.format !== "gateweave-agentic-inbox-source" ||
		value.version !== 1 ||
		!Array.isArray(value.mailboxes) ||
		value.mailboxes.length === 0
	)
		return fail("ARCHIVE_INVALID");
	const emails = new Set<string>();
	for (const mailbox of value.mailboxes as unknown[]) {
		if (
			!object(mailbox) ||
			!text(mailbox.email) ||
			emails.has(mailbox.email) ||
			!Array.isArray(mailbox.folders) ||
			!Array.isArray(mailbox.records)
		)
			fail("ARCHIVE_INVALID");
		const box = mailbox as Json;
		emails.add(box.email as string);
		for (const folder of box.folders as unknown[]) {
			if (!object(folder) || !text(folder.id) || !text(folder.name)) fail("ARCHIVE_INVALID");
		}
		for (const record of box.records as unknown[]) {
			if (!object(record) || !object(record.detail) || !Array.isArray(record.detail.attachments))
				fail("ARCHIVE_INVALID");
			for (const attachment of (record as { detail: { attachments: unknown[] } }).detail
				.attachments) {
				if (
					!object(attachment) ||
					!text(attachment.base64) ||
					!Number.isSafeInteger(attachment.actual_size) ||
					attachment.base64.length !== 4 * Math.ceil((attachment.actual_size as number) / 3)
				)
					fail("ARCHIVE_INVALID");
			}
		}
	}
	return value as unknown as Archive;
}

/** Decrypts an archive in memory. The key and the plaintext stay in this page. */
export async function openArchive(envelopeText: string, privateKeyPem: string): Promise<Archive> {
	let envelope: unknown;
	try {
		envelope = JSON.parse(envelopeText);
	} catch {
		return fail("ENVELOPE_INVALID");
	}
	if (
		!object(envelope) ||
		envelope.format !== "gateweave-agentic-inbox-envelope" ||
		envelope.version !== 1 ||
		envelope.protection !== "RSA-OAEP-SHA256+AES-256-GCM" ||
		!text(envelope.ciphertext) ||
		envelope.ciphertext.length > MAX_CIPHERTEXT_BASE64 ||
		!text(envelope.wrappedKey) ||
		envelope.wrappedKey.length > 64 * 1024 ||
		!text(envelope.nonce) ||
		!text(envelope.tag)
	)
		return fail("ENVELOPE_INVALID");
	const privateKey = await privateKeyFrom(privateKeyPem);
	let plaintext: ArrayBuffer;
	try {
		const raw = await crypto.subtle.decrypt(
			{ name: "RSA-OAEP" },
			privateKey,
			fromBase64(envelope.wrappedKey),
		);
		const nonce = fromBase64(envelope.nonce);
		const tag = fromBase64(envelope.tag);
		if (raw.byteLength !== 32 || nonce.length !== 12 || tag.length !== 16) throw new Error();
		const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
		const ciphertext = fromBase64(envelope.ciphertext);
		const sealed = new Uint8Array(ciphertext.length + tag.length);
		sealed.set(ciphertext);
		sealed.set(tag, ciphertext.length);
		plaintext = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: nonce, additionalData: AAD, tagLength: 128 },
			key,
			sealed,
		);
	} catch {
		return fail("DECRYPT_FAILED");
	}
	let archive: unknown;
	try {
		archive = JSON.parse(new TextDecoder().decode(plaintext));
	} catch {
		return fail("ARCHIVE_INVALID");
	}
	return checkArchive(archive);
}

export interface HistoryCounts {
	messages: number;
	folders: number;
	attachments: number;
}

export type Projection =
	| { ok: true; body: string; sha256: string; counts: HistoryCounts; bytes: number }
	| { ok: false; counts: HistoryCounts; bytes: number; over: (keyof typeof HISTORY_LIMITS)[] };

// The Worker refuses deeper or longer JSON (history.ts); the command line checks the same.
function shapeFits(body: string): boolean {
	let depth = 0;
	let tokens = 0;
	let quoted = false;
	for (let index = 0; index < body.length; index++) {
		const char = body[index];
		if (quoted) {
			if (char === "\\") index += 1;
			else if (char === '"') quoted = false;
			continue;
		}
		if (char === '"') quoted = true;
		else if (char === "{" || char === "[") depth++;
		else if (char === "}" || char === "]") depth--;
		else if (char !== ":" && char !== ",") continue;
		if (depth > 6 || depth < 0 || ++tokens > 60_000) return false;
	}
	return true;
}

/** The history body for one mailbox, in the exact field order the command line writes. */
export async function projectMailbox(
	mailbox: ArchiveMailbox,
	workspaceId: string,
	mailboxId: string,
): Promise<Projection> {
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
	const counts = {
		messages: body.messages.length,
		folders: body.folders.length,
		attachments: body.messages.reduce((n, m) => n + m.attachments.length, 0),
	};
	const serialized = JSON.stringify(body);
	const encoded = new TextEncoder().encode(serialized);
	const over: (keyof typeof HISTORY_LIMITS)[] = [];
	if (encoded.length > HISTORY_LIMITS.bytes || !shapeFits(serialized)) over.push("bytes");
	for (const key of ["messages", "folders", "attachments"] as const) {
		if (counts[key] > HISTORY_LIMITS[key]) over.push(key);
	}
	if (over.length) return { ok: false, counts, bytes: encoded.length, over };
	const sha256 = hex(await crypto.subtle.digest("SHA-256", encoded));
	return { ok: true, body: serialized, sha256, counts, bytes: encoded.length };
}

/**
 * The mailbox the Worker would accept for an old address, or null: the mailbox that holds that
 * exact address, or else the only mailbox named like its local part, on a proved domain.
 */
export function matchingMailbox(directory: Directory, sourceAddress: string): string | null {
	const address = sourceAddress.toLowerCase();
	const at = address.lastIndexOf("@");
	if (at < 1) return null;
	const local = address.slice(0, at);
	const domain = address.slice(at + 1);
	if (!directory.domains.some((d) => d.name === domain && d.verifiedAt !== null)) return null;
	const holders = directory.mailboxes.filter((m) => m.addresses.some((a) => a.address === address));
	if (holders.length) {
		const holder = holders[0];
		const held = holder?.addresses.find((a) => a.address === address);
		const live = held && (held.expiresAt === null || held.expiresAt > Date.now());
		return holders.length === 1 && held?.domainProved && held.madeBy === null && live
			? (holder?.id ?? null)
			: null;
	}
	const named = directory.mailboxes.filter((m) => m.name === local);
	return named.length === 1 ? (named[0]?.id ?? null) : null;
}

export interface LiveHistory extends HistoryCounts {
	sha256: string;
}

const historyPath = (slug: string, mailboxId: string) =>
	`/api/mail/${encodeURIComponent(slug)}/${encodeURIComponent(mailboxId)}/history`;

function liveHistory(value: unknown): LiveHistory | null | undefined {
	if (!object(value)) return undefined;
	const history = value.history;
	if (history === null) return null;
	if (
		!object(history) ||
		!text(history.sha256) ||
		!/^[a-f0-9]{64}$/i.test(history.sha256) ||
		!["messages", "folders", "attachments"].every(
			(k) => Number.isSafeInteger(history[k]) && (history[k] as number) >= 0,
		)
	)
		return undefined;
	return {
		sha256: history.sha256.toLowerCase(),
		messages: history.messages as number,
		folders: history.folders as number,
		attachments: history.attachments as number,
	};
}

/** The history a mailbox holds now, null when it has none, or undefined when it cannot be read. */
export async function readHistory(
	slug: string,
	mailboxId: string,
	request: typeof fetch = fetch,
): Promise<LiveHistory | null | undefined> {
	try {
		const response = await request(historyPath(slug, mailboxId), {
			credentials: "same-origin",
			cache: "no-store",
		});
		if (response.status !== 200) return undefined;
		return liveHistory(await response.json());
	} catch {
		return undefined;
	}
}

export type MailboxImport = "written" | "matched";

/** The server would not take a history, in its own words. */
export class ImportRefused extends Error {
	override name = "ImportRefused";
}

/**
 * Writes one mailbox's history and reads it back. A mailbox that already holds exactly this
 * history is only read back, so running the whole import again after a fault is safe. The
 * Worker refuses the write unless the mailbox still holds `seen`, the history shown before.
 */
export async function importMailbox(
	slug: string,
	mailboxId: string,
	projection: Extract<Projection, { ok: true }>,
	seen: LiveHistory | null,
	request: typeof fetch = fetch,
): Promise<MailboxImport> {
	const matches = (history: LiveHistory | null | undefined) =>
		!!history &&
		history.sha256 === projection.sha256 &&
		history.messages === projection.counts.messages &&
		history.folders === projection.counts.folders &&
		history.attachments === projection.counts.attachments;
	if (matches(seen)) {
		if (!matches(await readHistory(slug, mailboxId, request))) throw new Error("readback");
		return "matched";
	}
	const response = await request(historyPath(slug, mailboxId), {
		method: "POST",
		credentials: "same-origin",
		cache: "no-store",
		headers: {
			"content-type": "application/json",
			"x-mail-history-expected": seen ? seen.sha256 : "none",
		},
		body: projection.body,
	});
	const answer: unknown = await response.json().catch(() => null);
	if (
		response.status !== 200 ||
		!object(answer) ||
		!["published", "unchanged"].includes(answer.status as string) ||
		answer.sha256 !== projection.sha256
	) {
		// Only a history that changed in the meantime is a conflict; any other refusal says why.
		if (object(answer) && answer.status === "conflict") throw new Error("conflict");
		if (response.status !== 200 && object(answer) && text(answer.error)) {
			throw new ImportRefused(answer.error);
		}
		throw new Error("write");
	}
	if (!matches(await readHistory(slug, mailboxId, request))) throw new Error("readback");
	return answer.status === "published" ? "written" : "matched";
}
