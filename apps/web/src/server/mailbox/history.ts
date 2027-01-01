import * as v from "valibot";
import { ZOD_EMAIL, zodObject, zodStrictObject } from "../../lib/zod-words";
import type { RawMail, RawRef } from "./sealed";

export const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_RECORDS = 500;
const MAX_ATTACHMENTS = 1000;
const KEY_PART = /^[A-Za-z0-9_-]+$/;
const HASH = /^[0-9a-f]{64}$/;
const VERSION_NAME =
	/^v1-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/;
/** Exported for the parity test (mailbox-parity.test.ts), not for other modules. */
export const part = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(128), v.regex(KEY_PART));
const opaque = v.pipe(v.string(), v.maxCodePoints(MAX_HISTORY_BYTES));
const nullable = v.nullable(opaque);
/** A whole number, as zod's `.int().nonnegative()`, of at most `max`. */
const count = (max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(0), v.maxValue(max));
/**
 * The file's shape, built with `object`: strict for what is imported, loose for a snapshot read
 * back from storage (WEB-366). A stored snapshot is proven unchanged by its hash; a field a later
 * or earlier release wrote is dropped there, not a reason to call the whole history invalid.
 */
function shapeWith(object: typeof zodStrictObject) {
	const attachment = object({
		id: opaque,
		filename: opaque,
		mimetype: opaque,
		size: count(MAX_HISTORY_BYTES),
		sourceSize: v.optional(count(Number.MAX_SAFE_INTEGER)),
		content_id: nullable,
		disposition: nullable,
		sha256: v.pipe(v.string(), v.regex(HASH)),
		bytesBase64: v.pipe(v.string(), v.maxCodePoints(Math.ceil(MAX_HISTORY_BYTES / 3) * 4)),
	});
	const message = object({
		id: opaque,
		folder_id: opaque,
		subject: nullable,
		sender: nullable,
		recipient: nullable,
		cc: nullable,
		bcc: nullable,
		date: nullable,
		read: v.boolean(),
		starred: v.boolean(),
		body: nullable,
		in_reply_to: nullable,
		email_references: nullable,
		thread_id: nullable,
		message_id: nullable,
		raw_headers: nullable,
		attachments: v.pipe(v.array(attachment), v.maxLength(MAX_ATTACHMENTS)),
	});
	return object({
		version: v.literal(1),
		target: object({ workspaceId: part, mailboxId: part }),
		source: object({
			system: v.literal("cloudflare-agentic-inbox"),
			address: v.pipe(v.string(), v.regex(ZOD_EMAIL), v.maxCodePoints(320)),
		}),
		folders: v.pipe(v.array(object({ id: opaque, name: opaque })), v.maxLength(MAX_RECORDS)),
		messages: v.pipe(v.array(message), v.maxLength(MAX_RECORDS)),
	});
}
/** Exported for the parity test (mailbox-parity.test.ts), not for other modules. */
export const bundleSchema = shapeWith(zodStrictObject);
// The same output type: only fields outside the shape are treated differently.
const storedBundleSchema = shapeWith((<T extends v.ObjectEntries>(entries: T) =>
	zodObject(entries)) as unknown as typeof zodStrictObject);

export type HistoryBundle = v.InferOutput<typeof bundleSchema>;
export interface HistoryRef extends RawRef {
	seal: string;
	sha256: string;
}
type HistoryRaw = Pick<RawMail, "newSeal" | "put" | "bytes">;
type Place = { workspaceId: string; mailboxId: string };

function invalid(): never {
	throw new Error("Invalid history snapshot");
}

function prefix(place: Place): string {
	if (!v.is(part, place.workspaceId) || !v.is(part, place.mailboxId)) invalid();
	return `${place.workspaceId}/${place.mailboxId}/history/`;
}

function checkRef(place: Place, ref: HistoryRef): void {
	const base = prefix(place);
	if (
		!ref ||
		typeof ref.object !== "string" ||
		!ref.object.startsWith(base) ||
		!VERSION_NAME.test(ref.object.slice(base.length)) ||
		!Number.isSafeInteger(ref.size) ||
		ref.size < 1 ||
		ref.size > MAX_HISTORY_BYTES ||
		typeof ref.seal !== "string" ||
		ref.seal.trim().length === 0 ||
		typeof ref.sha256 !== "string" ||
		!HASH.test(ref.sha256)
	)
		invalid();
}

async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Bounds parser allocations even when invalid arrays contain very small values. */
function checkJsonShape(text: string): void {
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
		if (depth > 6 || depth < 0 || ++tokens > 60_000) invalid();
	}
}

function record(input: unknown): input is Record<string, unknown> {
	return typeof input === "object" && input !== null && !Array.isArray(input);
}

/** Zod checks array length after parsing its entries. Enforce those limits first. */
function checkRecordCounts(input: unknown): void {
	if (
		!record(input) ||
		!Array.isArray(input.folders) ||
		!Array.isArray(input.messages) ||
		input.folders.length > MAX_RECORDS ||
		input.messages.length > MAX_RECORDS
	)
		invalid();
	let files = 0;
	for (const message of input.messages) {
		if (!record(message) || !Array.isArray(message.attachments)) invalid();
		files += message.attachments.length;
		if (files > MAX_ATTACHMENTS) invalid();
	}
}

function decode(
	bytes: Uint8Array<ArrayBuffer>,
	place: Place,
	schema: typeof bundleSchema = bundleSchema,
): { bundle: HistoryBundle; text: string } {
	if (
		!(bytes instanceof Uint8Array) ||
		bytes.byteLength < 1 ||
		bytes.byteLength > MAX_HISTORY_BYTES
	)
		invalid();
	let input: unknown;
	let text: string;
	try {
		// Preserve a leading BOM so JSON cannot accept bytes outside the format.
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
		checkJsonShape(text);
		input = JSON.parse(text);
	} catch {
		invalid();
	}
	checkRecordCounts(input);
	const parsed = v.safeParse(schema, input);
	if (!parsed.success) invalid();
	const bundle = parsed.output;
	if (
		bundle.target.workspaceId !== place.workspaceId ||
		bundle.target.mailboxId !== place.mailboxId
	)
		invalid();
	return { bundle, text };
}

/** Match the authorized target address before handing an import to the mailbox object. */
export function historySourceAddress(input: Uint8Array<ArrayBuffer>, place: Place): string {
	return decode(input, place).bundle.source.address;
}

async function validateRelations(bundle: HistoryBundle): Promise<void> {
	const folders = new Set<string>();
	for (const folder of bundle.folders) {
		if (
			!folder.id ||
			folders.has(folder.id) ||
			folder.id.trim().toLowerCase() === "draft" ||
			folder.name.trim().toLowerCase() === "drafts"
		)
			invalid();
		folders.add(folder.id);
	}
	const messages = new Set<string>();
	for (const mail of bundle.messages) {
		if (!mail.id || messages.has(mail.id) || !folders.has(mail.folder_id)) invalid();
		messages.add(mail.id);
		const attachments = new Set<string>();
		for (const file of mail.attachments) {
			if (!file.id || attachments.has(file.id)) invalid();
			attachments.add(file.id);
			let binary: string;
			try {
				binary = atob(file.bytesBase64);
			} catch {
				invalid();
			}
			if (btoa(binary) !== file.bytesBase64 || binary.length !== file.size) invalid();
			const bytes = new Uint8Array(binary.length);
			for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
			if ((await hash(bytes)) !== file.sha256) invalid();
		}
	}
}

/** A missing object is null; a damaged or out-of-scope ref is an error. */
export async function readHistory(
	raw: HistoryRaw,
	place: Place,
	ref: HistoryRef,
): Promise<HistoryBundle | null> {
	checkRef(place, ref);
	let bytes: Uint8Array<ArrayBuffer> | null;
	try {
		bytes = await raw.bytes(ref);
	} catch {
		invalid();
	}
	if (bytes === null) return null;
	if (bytes.length !== ref.size || (await hash(bytes)) !== ref.sha256) invalid();
	// The hash above is the proof that nothing was changed since it was written.
	const { bundle } = decode(bytes, place, storedBundleSchema);
	await validateRelations(bundle);
	return bundle;
}

/** Writes a sealed version after the caller records it for cleanup. The caller publishes the ref. */
export async function writeHistory(
	raw: HistoryRaw,
	place: Place,
	input: Uint8Array<ArrayBuffer>,
	reserve: (ref: HistoryRef) => void | Promise<void>,
): Promise<HistoryRef> {
	const base = prefix(place);
	const { bundle } = decode(input, place);
	const serialized = JSON.stringify(bundle);
	const bytes = new TextEncoder().encode(serialized);
	if (bytes.length < 1 || bytes.length > MAX_HISTORY_BYTES) invalid();
	await validateRelations(bundle);
	const seal = await raw.newSeal();
	if (!seal?.trim()) invalid();
	const ref: HistoryRef = {
		object: `${base}v1-${crypto.randomUUID()}.json`,
		size: bytes.length,
		seal,
		sha256: await hash(bytes),
	};
	await reserve(ref);
	await raw.put(ref, serialized);
	if (!(await readHistory(raw, place, ref))) invalid();
	return ref;
}
