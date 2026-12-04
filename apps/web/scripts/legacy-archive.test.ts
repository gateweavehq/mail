import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, type TestContext } from "vitest";
import { type ArchiveBinding, LegacyArchive, type LegacySnapshot } from "./legacy-archive";

const EVER: ArchiveBinding = {
	source: { system: "ever-smile-tours", address: "bookings@ever.example" },
	target: { workspaceId: "workspace-ever", mailboxId: "mailbox-ever" },
};
const BEST: ArchiveBinding = {
	source: { system: "best-phuket-guide", address: "bookings@best.example" },
	target: { workspaceId: "workspace-best", mailboxId: "mailbox-best" },
};

const FOLDERS: LegacySnapshot["folders"] = [
	{ id: "inbox", name: "Inbox", is_deletable: 0 },
	{ id: "sent", name: "Sent", is_deletable: 0 },
	{ id: "draft", name: "Drafts", is_deletable: 0 },
	{ id: "trip-archive", name: "Trip archive", is_deletable: 1 },
];
const INCOMING: LegacySnapshot["emails"][number] = {
	id: "legacy-shared-id",
	folder_id: "inbox",
	subject: "Synthetic arrival",
	sender: "visitor@example.test",
	recipient: "bookings@ever.example",
	cc: "group@example.test",
	bcc: "copy@example.test",
	date: "2026-07-14T09:18:21.371Z",
	read: 1,
	starred: 0,
	body: "<p>Example itinerary</p>",
	in_reply_to: "earlier@example.test",
	email_references: '["origin@example.test","earlier@example.test"]',
	thread_id: "legacy-thread-id",
	message_id: "arrival@example.test",
	raw_headers: '[{"key":"date","value":"Tue, 14 Jul 2026 08:15:00 +0000"}]',
};
const FILE: LegacySnapshot["attachments"][number] = {
	id: "legacy-file-id",
	email_id: INCOMING.id,
	filename: "itinerary.txt",
	mimetype: "text/plain",
	size: 3,
	content_id: "itinerary@example.test",
	disposition: "inline",
	sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
	bytes: new Uint8Array([97, 98, 99]),
};

function snapshot(source = EVER.source): LegacySnapshot {
	const incoming = { ...INCOMING, recipient: source.address };
	return {
		version: 1,
		source,
		folders: FOLDERS,
		emails: [
			incoming,
			{ ...incoming, id: "dated-outbound", folder_id: "sent", date: "2026-07-15T10:00:00Z" },
			{
				...incoming,
				id: "legacy-draft",
				folder_id: "draft",
				body: "A draft to keep",
				raw_headers: null,
				message_id: null,
				read: null,
				starred: 1,
			},
			{ ...incoming, id: "moved-mail", folder_id: "trip-archive" },
		],
		attachments: [FILE],
	};
}

function archiveFile({ onTestFinished }: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "mail-legacy-archive-"));
	const path = join(root, "mail.sqlite");
	onTestFinished(() => {
		rmSync(path, { force: true });
		rmdirSync(root);
	});
	return path;
}

it("preserves source history, original draft fields and attachment bytes across reopening", (context) => {
	const path = archiveFile(context);
	const imported = snapshot();
	const archive = new LegacyArchive(path, EVER);
	try {
		expect(archive.importSnapshot(EVER.target, imported)).toEqual({ added: 4, unchanged: 0 });
	} finally {
		archive.close();
	}

	const reopened = new LegacyArchive(path, EVER);
	try {
		expect(
			reopened.importSnapshot(EVER.target, {
				...imported,
				emails: [...imported.emails].reverse(),
				folders: [...imported.folders].reverse(),
			}),
		).toEqual({ added: 0, unchanged: 4 });
		expect(reopened.readEmail(EVER.target, INCOMING.id)).toEqual({
			source: EVER.source,
			email: INCOMING,
			direction: "incoming",
			folder: FOLDERS[0],
			attachments: [FILE],
			rawMime: "unavailable",
		});
		expect(reopened.readEmail(EVER.target, "dated-outbound")).toMatchObject({
			direction: "outgoing",
			email: { date: "2026-07-15T10:00:00Z" },
		});
		expect(reopened.readEmail(EVER.target, "legacy-draft")).toMatchObject({
			direction: "draft",
			email: { body: "A draft to keep", message_id: null, read: null, starred: 1 },
		});
		expect(reopened.readEmail(EVER.target, "moved-mail")).toMatchObject({
			direction: "unknown",
			folder: { name: "Trip archive" },
		});
	} finally {
		reopened.close();
	}

	// The artifact has its own tables, with no Mail outbox, send jobs or receive notifications.
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		expect(
			db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all(),
		).toEqual([
			{ name: "archive_attachment" },
			{ name: "archive_binding" },
			{ name: "archive_email" },
			{ name: "archive_folder" },
		]);
		expect(db.prepare("SELECT count(*) AS total FROM archive_email").get()).toEqual({ total: 4 });
		expect(db.prepare("SELECT count(*) AS total FROM archive_attachment").get()).toEqual({
			total: 1,
		});
	} finally {
		db.close();
	}
});

it("isolates each workspace and mailbox and refuses to retarget an existing archive", (context) => {
	const everPath = archiveFile(context);
	const ever = new LegacyArchive(everPath, EVER);
	const best = new LegacyArchive(archiveFile(context), BEST);
	try {
		const bestSnapshot = snapshot(BEST.source);
		best.importSnapshot(BEST.target, bestSnapshot);
		ever.importSnapshot(EVER.target, snapshot());
		expect(best.readEmail(BEST.target, INCOMING.id)).toMatchObject({
			source: BEST.source,
			email: { recipient: BEST.source.address },
		});
		expect(ever.readEmail(EVER.target, INCOMING.id)?.source).toEqual(EVER.source);
		for (const target of [BEST.target, { ...EVER.target, mailboxId: BEST.target.mailboxId }]) {
			expect(ever.readEmail(target, INCOMING.id)).toBeNull();
			expect(() => ever.importSnapshot(target, snapshot())).toThrow("Archive scope does not match");
		}
		expect(best.readEmail(EVER.target, INCOMING.id)).toBeNull();
		expect(() => ever.importSnapshot(EVER.target, bestSnapshot)).toThrow(
			"Archive scope does not match",
		);
		expect(() => new LegacyArchive(everPath, BEST)).toThrow("Archive scope does not match");
	} finally {
		ever.close();
		best.close();
	}
});

it("rejects changes to an imported source identity and rolls back earlier rows in the batch", (context) => {
	const archive = new LegacyArchive(archiveFile(context), EVER);
	try {
		const imported = snapshot();
		archive.importSnapshot(EVER.target, imported);
		expect(() =>
			archive.importSnapshot(EVER.target, {
				...imported,
				emails: [
					{ ...INCOMING, id: "a-new-message" },
					{ ...INCOMING, body: "Changed after capture" },
				],
			}),
		).toThrow("Legacy archive source identity conflicts");
		expect(archive.readEmail(EVER.target, "a-new-message")).toBeNull();
		expect(archive.readEmail(EVER.target, INCOMING.id)?.email).toEqual(INCOMING);
		expect(() => archive.importSnapshot(EVER.target, { ...imported, attachments: [] })).toThrow(
			"Legacy archive source identity conflicts",
		);
		expect(() =>
			archive.importSnapshot(EVER.target, {
				...imported,
				attachments: [{ ...FILE, email_id: "legacy-draft" }],
			}),
		).toThrow("Legacy archive source identity conflicts");
	} finally {
		archive.close();
	}
});

it("verifies attachment digests before storing a batch", (context) => {
	const archive = new LegacyArchive(archiveFile(context), EVER);
	try {
		const imported = snapshot();
		expect(() =>
			archive.importSnapshot(EVER.target, {
				...imported,
				attachments: [{ ...FILE, bytes: new Uint8Array([97, 98, 100]) }],
			}),
		).toThrow("Legacy attachment digest mismatch");
		expect(archive.readEmail(EVER.target, INCOMING.id)).toBeNull();
		expect(archive.importSnapshot(EVER.target, imported)).toEqual({ added: 4, unchanged: 0 });
	} finally {
		archive.close();
	}
});

it("rejects an incorrect attachment size even when the digest matches", (context) => {
	const archive = new LegacyArchive(archiveFile(context), EVER);
	try {
		expect(() =>
			archive.importSnapshot(EVER.target, {
				...snapshot(),
				attachments: [{ ...FILE, size: 3_000 }],
			}),
		).toThrow("Legacy attachment size mismatch");
		expect(archive.readEmail(EVER.target, INCOMING.id)).toBeNull();
	} finally {
		archive.close();
	}
});

it("refuses a SQLite file belonging to a different application", (context) => {
	const path = archiveFile(context);
	const db = new DatabaseSync(path);
	try {
		db.exec("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)");
		expect(() => new LegacyArchive(path, EVER)).toThrow("Unrecognized legacy archive database");
		expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([{ name: "unrelated" }]);
	} finally {
		db.close();
	}
});
