import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const identity = z.string().min(1);
const targetSchema = z.strictObject({ workspaceId: identity, mailboxId: identity });
const sourceSchema = z.strictObject({
	system: z.enum(["ever-smile-tours", "best-phuket-guide"]),
	address: z.email(),
});
const bindingSchema = z.strictObject({ source: sourceSchema, target: targetSchema });
export type ArchiveBinding = z.infer<typeof bindingSchema>;
type Target = ArchiveBinding["target"];

const flag = z.union([z.literal(0), z.literal(1)]);
const nullableText = z.string().nullable();
const folderSchema = z.strictObject({ id: identity, name: z.string(), is_deletable: flag });
const emailSchema = z.strictObject({
	id: identity,
	folder_id: identity,
	subject: nullableText,
	sender: nullableText,
	recipient: nullableText,
	cc: nullableText,
	bcc: nullableText,
	date: nullableText,
	read: flag.nullable(),
	starred: flag.nullable(),
	body: nullableText,
	in_reply_to: nullableText,
	email_references: nullableText,
	thread_id: nullableText,
	message_id: nullableText,
	raw_headers: nullableText,
});
const attachmentMetadata = z.strictObject({
	id: identity,
	email_id: identity,
	filename: z.string(),
	mimetype: z.string(),
	size: z.int().nonnegative(),
	content_id: nullableText,
	disposition: nullableText,
	sha256: z.hash("sha256"),
});
const snapshotSchema = z.strictObject({
	version: z.literal(1),
	source: sourceSchema,
	folders: z.array(folderSchema).max(500),
	emails: z.array(emailSchema).max(500),
	attachments: z.array(attachmentMetadata.extend({ bytes: z.instanceof(Uint8Array) })).max(1_000),
});
export type LegacySnapshot = z.infer<typeof snapshotSchema>;
const APPLICATION_ID = 0x47574d41;
const MAX_BATCH_FILE_BYTES = 64 * 1024 * 1024;

const directionSchema = z.enum(["incoming", "outgoing", "draft", "unknown"]);
const storedEmailSchema = z.strictObject({ email: emailSchema, direction: directionSchema });

function direction(folder: string): z.infer<typeof directionSchema> {
	switch (folder) {
		case "inbox":
			return "incoming";
		case "sent":
			return "outgoing";
		case "draft":
			return "draft";
		default:
			return "unknown";
	}
}

function digest(value: string | Uint8Array): string {
	return createHash("sha256").update(value).digest("hex");
}

class ArchiveScopeError extends Error {
	constructor() {
		super("Archive scope does not match");
	}
}

class ArchiveConflictError extends Error {
	constructor() {
		super("Legacy archive source identity conflicts");
	}
}

/** Local, one-mailbox rehearsal artifact. Its binding comes from the operator's reviewed manifest. */
export class LegacyArchive {
	readonly #db: DatabaseSync;
	readonly #binding: ArchiveBinding;

	constructor(path: string, binding: ArchiveBinding) {
		this.#binding = bindingSchema.parse(binding);
		this.#db = new DatabaseSync(path);
		try {
			this.#transaction(() => {
				const app = this.#db.prepare("PRAGMA application_id").get()?.application_id;
				if (app === 0 && !this.#db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
					this.#db.exec(`
						PRAGMA application_id = ${APPLICATION_ID};
						PRAGMA user_version = 1;
						CREATE TABLE archive_binding (
							one INTEGER PRIMARY KEY CHECK (one = 1), payload TEXT NOT NULL
						) STRICT;
						CREATE TABLE archive_folder (
							id TEXT PRIMARY KEY, payload TEXT NOT NULL
						) STRICT;
						CREATE TABLE archive_email (
							id TEXT PRIMARY KEY, folder TEXT NOT NULL REFERENCES archive_folder(id),
							fingerprint TEXT NOT NULL, payload TEXT NOT NULL
						) STRICT;
						CREATE TABLE archive_attachment (
							id TEXT PRIMARY KEY, email TEXT NOT NULL REFERENCES archive_email(id),
							payload TEXT NOT NULL, bytes BLOB NOT NULL
						) STRICT;
						CREATE INDEX archive_attachment_by_email ON archive_attachment(email, id);
					`);
					this.#db
						.prepare("INSERT INTO archive_binding VALUES (1, ?)")
						.run(JSON.stringify(this.#binding));
				} else if (
					app !== APPLICATION_ID ||
					this.#db.prepare("PRAGMA user_version").get()?.user_version !== 1
				) {
					throw new Error("Unrecognized legacy archive database");
				}
				const stored = this.#db.prepare("SELECT payload FROM archive_binding WHERE one = 1").get();
				if (stored?.payload !== JSON.stringify(this.#binding)) throw new ArchiveScopeError();
			});
		} catch (error) {
			this.#db.close();
			throw error;
		}
	}

	close(): void {
		this.#db.close();
	}

	#importFiles(snapshot: LegacySnapshot, emailIds: Set<string>) {
		const files = new Map<string, LegacySnapshot["attachments"]>();
		const seen = new Set<string>();
		let bytesInBatch = 0;
		for (const file of snapshot.attachments) {
			if (file.size !== file.bytes.byteLength) throw new Error("Legacy attachment size mismatch");
			bytesInBatch += file.bytes.byteLength;
			if (bytesInBatch > MAX_BATCH_FILE_BYTES) throw new Error("Archive batch is too large");
			if (!emailIds.has(file.email_id) || seen.has(file.id)) throw new ArchiveConflictError();
			if (digest(file.bytes) !== file.sha256) throw new Error("Legacy attachment digest mismatch");
			seen.add(file.id);
			const owned = files.get(file.email_id) ?? [];
			owned.push(file);
			files.set(file.email_id, owned);
		}
		return files;
	}

	importSnapshot(target: Target, input: unknown): { added: number; unchanged: number } {
		if (!this.#canRead(target)) throw new ArchiveScopeError();
		const snapshot = snapshotSchema.parse(input);
		const { source } = this.#binding;
		if (snapshot.source.system !== source.system || snapshot.source.address !== source.address) {
			throw new ArchiveScopeError();
		}
		const emailIds = new Set(snapshot.emails.map(({ id }) => id));
		const folderIds = new Set(snapshot.folders.map(({ id }) => id));
		if (emailIds.size !== snapshot.emails.length || folderIds.size !== snapshot.folders.length) {
			throw new ArchiveConflictError();
		}
		const files = this.#importFiles(snapshot, emailIds);
		return this.#transaction(() => {
			for (const folder of snapshot.folders) this.#keepFolder(folder);
			let unchanged = 0;
			for (const email of snapshot.emails) {
				if (!folderIds.has(email.folder_id)) throw new ArchiveConflictError();
				const attached = (files.get(email.id) ?? []).sort((a, b) =>
					a.id === b.id ? 0 : a.id < b.id ? -1 : 1,
				);
				const entries = attached.map(({ bytes, ...metadata }) => ({ bytes, metadata }));
				const payload = JSON.stringify({ email, direction: direction(email.folder_id) });
				const fingerprint = digest(
					JSON.stringify([payload, entries.map(({ metadata }) => metadata)]),
				);
				const prior = this.#db
					.prepare("SELECT fingerprint FROM archive_email WHERE id = ?")
					.get(email.id);
				if (prior) {
					if (prior.fingerprint !== fingerprint) throw new ArchiveConflictError();
					unchanged++;
					continue;
				}
				this.#db
					.prepare("INSERT INTO archive_email VALUES (?, ?, ?, ?)")
					.run(email.id, email.folder_id, fingerprint, payload);
				for (const { metadata, bytes } of entries) {
					if (this.#db.prepare("SELECT 1 FROM archive_attachment WHERE id = ?").get(metadata.id)) {
						throw new ArchiveConflictError();
					}
					this.#db
						.prepare("INSERT INTO archive_attachment VALUES (?, ?, ?, ?)")
						.run(metadata.id, email.id, JSON.stringify(metadata), bytes);
				}
			}
			return { added: snapshot.emails.length - unchanged, unchanged };
		});
	}

	readEmail(target: Target, id: string) {
		if (!this.#canRead(target)) return null;
		const row = this.#db.prepare("SELECT payload FROM archive_email WHERE id = ?").get(id);
		if (!row) return null;
		const message = storedEmailSchema.parse(JSON.parse(String(row.payload)));
		const folder = this.#db
			.prepare("SELECT payload FROM archive_folder WHERE id = ?")
			.get(message.email.folder_id);
		const attachments = this.#db
			.prepare("SELECT payload, bytes FROM archive_attachment WHERE email = ? ORDER BY id")
			.all(id)
			.map(({ payload, bytes }) => ({
				...attachmentMetadata.parse(JSON.parse(String(payload))),
				bytes: z.instanceof(Uint8Array).parse(bytes),
			}));
		return {
			source: { ...this.#binding.source },
			...message,
			folder: folderSchema.parse(JSON.parse(String(folder?.payload))),
			attachments,
			rawMime: "unavailable" as const,
		};
	}

	#canRead(target: Target): boolean {
		return (
			target.workspaceId === this.#binding.target.workspaceId &&
			target.mailboxId === this.#binding.target.mailboxId
		);
	}

	#keepFolder(folder: z.infer<typeof folderSchema>): void {
		const payload = JSON.stringify(folder);
		const prior = this.#db
			.prepare("SELECT payload FROM archive_folder WHERE id = ?")
			.get(folder.id);
		if (!prior)
			this.#db.prepare("INSERT INTO archive_folder VALUES (?, ?)").run(folder.id, payload);
		else if (prior.payload !== payload) throw new ArchiveConflictError();
	}

	#transaction<T>(work: () => T): T {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = work();
			this.#db.exec("COMMIT");
			return result;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}
}
