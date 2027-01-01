import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

// Migration 0038 against a database as a self-hoster's may be: with the same person in a
// workspace twice, and rows naming the row that goes. Run in Node's SQLite, as the migrations
// are plain SQL; the worker tests run them in D1 as deployed.

const migrations = resolve(import.meta.dirname, "../../../migrations");

function applyUntil(db: DatabaseSync, last: string) {
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql") && name <= last)
		.sort()) {
		for (const statement of readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((part) => part.trim())
			.filter(Boolean)) {
			db.exec(statement);
		}
	}
}

function seed(db: DatabaseSync) {
	db.exec("PRAGMA foreign_keys = ON");
	const user = (id: string) =>
		db
			.prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0)")
			.run(id, id, `${id}@example.com`);
	user("u-admin-member");
	user("u-agent");
	user("u-member-agent");
	db.prepare("INSERT INTO organization (id, name, slug, created_at) VALUES ('org', 'Org', 'org', 0)").run();
	// The same person twice in one workspace, as accepting two old invitations wrote them.
	const member = (id: string, userId: string, role: string, createdAt: number) =>
		db
			.prepare("INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, 'org', ?, ?, ?)")
			.run(id, userId, role, createdAt);
	member("m-admin", "u-admin-member", "admin", 1000);
	member("m-member", "u-admin-member", "member", 2000);
	member("m-agent-old", "u-agent", "agent", 1000);
	member("m-agent-new", "u-agent", "agent", 2000);
	member("m-plain", "u-member-agent", "member", 1000);
	member("m-agent-loses", "u-member-agent", "agent", 2000);
	db.prepare(
		"INSERT INTO mail_domain (id, organization_id, name, verification_token, created_at) VALUES ('dom', 'org', 'example.com', 'token', 0)",
	).run();
	const mailbox = (id: string) =>
		db.prepare("INSERT INTO mailbox (id, organization_id, name, created_at) VALUES (?, 'org', ?, 0)").run(id, id);
	mailbox("mb-one");
	mailbox("mb-both");
	return db;
}

function seeded(): DatabaseSync {
	const db = new DatabaseSync(":memory:");
	applyUntil(db, "0037");
	return seed(db);
}

function migrate0038(db: DatabaseSync) {
	for (const statement of readFileSync(join(migrations, "0038_one-member-per-user.sql"), "utf8")
		.split("--> statement-breakpoint")
		.map((part) => part.trim())
		.filter(Boolean)) {
		db.exec(statement);
	}
}

describe("migration 0038, one member row per person", () => {
	it("folds twins into the row with the most rights, pointing what named the loser at it", () => {
		const db = seeded();
		// The loser holds a grant the winner does not, and both hold one mailbox.
		db.prepare("INSERT INTO mailbox_access (mailbox_id, member_id, send, created_at) VALUES ('mb-one', 'm-member', 1, 0)").run();
		db.prepare("INSERT INTO mailbox_access (mailbox_id, member_id, send, created_at) VALUES ('mb-both', 'm-member', 1, 0)").run();
		db.prepare("INSERT INTO mailbox_access (mailbox_id, member_id, send, created_at) VALUES ('mb-both', 'm-admin', 0, 0)").run();
		// A policy only the loser has survives; where both have one, the winner's is kept.
		db.prepare(
			"INSERT INTO agent_policy (member_id, send_per_day, allowed, any_recipient, webhook_hosts, updated_at) VALUES ('m-member', 5, '[]', 0, '[]', 0)",
		).run();
		db.prepare(
			"INSERT INTO agent_address_policy (member_id, max_live, max_days, domains, updated_at) VALUES ('m-member', 3, 7, '[]', 0)",
		).run();
		db.prepare(
			"INSERT INTO agent_address_policy (member_id, max_live, max_days, domains, updated_at) VALUES ('m-admin', 9, 7, '[]', 0)",
		).run();
		db.prepare("INSERT INTO agent_pause (member_id, paused_at) VALUES ('m-member', 0)").run();
		db.prepare("INSERT INTO agent_mailbox (member_id, mailbox_id) VALUES ('m-member', 'mb-one')").run();
		db.prepare("INSERT INTO agent_mailbox (member_id, mailbox_id) VALUES ('m-member', 'mb-both')").run();
		db.prepare("INSERT INTO agent_mailbox (member_id, mailbox_id) VALUES ('m-admin', 'mb-both')").run();
		db.prepare("INSERT INTO image_sender (member_id, domain, created_at) VALUES ('m-member', 'example.com', 0)").run();
		migrate0038(db);

		const members = db.prepare("SELECT id FROM member WHERE user_id = 'u-admin-member'").all() as { id: string }[];
		expect(members).toEqual([{ id: "m-admin" }]);
		const access = db
			.prepare("SELECT mailbox_id, member_id, send FROM mailbox_access ORDER BY mailbox_id")
			.all() as { mailbox_id: string; member_id: string; send: number }[];
		// The grant only the loser had is the winner's now; the one both had is the winner's own.
		expect(access).toEqual([
			{ mailbox_id: "mb-both", member_id: "m-admin", send: 0 },
			{ mailbox_id: "mb-one", member_id: "m-admin", send: 1 },
		]);
		expect(db.prepare("SELECT member_id FROM agent_policy").all()).toEqual([{ member_id: "m-admin" }]);
		expect(db.prepare("SELECT member_id, max_live FROM agent_address_policy").all()).toEqual([
			{ member_id: "m-admin", max_live: 9 },
		]);
		expect(db.prepare("SELECT member_id FROM agent_pause").all()).toEqual([{ member_id: "m-admin" }]);
		expect(db.prepare("SELECT member_id, mailbox_id FROM agent_mailbox ORDER BY mailbox_id").all()).toEqual([
			{ member_id: "m-admin", mailbox_id: "mb-both" },
			{ member_id: "m-admin", mailbox_id: "mb-one" },
		]);
		expect(db.prepare("SELECT member_id FROM image_sender").all()).toEqual([{ member_id: "m-admin" }]);
		db.close();
	});

	it("keeps an agent twin's addresses and log with the surviving agent row", () => {
		const db = seeded();
		db.prepare(
			"INSERT INTO mail_address (id, domain_id, local_part, mailbox_id, agent_member_id, created_at) VALUES ('addr', 'dom', 'agent-one', 'mb-one', 'm-agent-new', 0)",
		).run();
		db.prepare(
			"INSERT INTO agent_log (id, organization_id, agent_member_id, by_agent, action, at) VALUES ('log', 'org', 'm-agent-new', 1, 'send', 0)",
		).run();
		migrate0038(db);

		expect(db.prepare("SELECT id FROM member WHERE user_id = 'u-agent'").all()).toEqual([{ id: "m-agent-old" }]);
		// The earliest of equals stays, and the address lives on under it, not ended.
		expect(db.prepare("SELECT agent_member_id, expires_at FROM mail_address WHERE id = 'addr'").all()).toEqual([
			{ agent_member_id: "m-agent-old", expires_at: null },
		]);
		expect(db.prepare("SELECT agent_member_id FROM agent_log").all()).toEqual([{ agent_member_id: "m-agent-old" }]);
		db.close();
	});

	it("ends an agent's addresses when the surviving row is no agent, as an agent's going does", () => {
		const db = seeded();
		db.prepare(
			"INSERT INTO mail_address (id, domain_id, local_part, mailbox_id, agent_member_id, created_at) VALUES ('addr2', 'dom', 'agent-two', 'mb-one', 'm-agent-loses', 0)",
		).run();
		migrate0038(db);

		expect(db.prepare("SELECT id FROM member WHERE user_id = 'u-member-agent'").all()).toEqual([{ id: "m-plain" }]);
		const address = db
			.prepare("SELECT agent_member_id, expires_at FROM mail_address WHERE id = 'addr2'")
			.get() as { agent_member_id: string | null; expires_at: number | null };
		expect(address.agent_member_id).toBeNull();
		expect(address.expires_at).not.toBeNull();
		db.close();
	});

	it("refuses a second row for the same person afterwards", () => {
		const db = seeded();
		migrate0038(db);
		expect(() =>
			db
				.prepare("INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m-twin', 'org', 'u-admin-member', 'member', 3000)")
				.run(),
		).toThrow(/UNIQUE/);
		// Another workspace's row for the same person is its own.
		db.prepare("INSERT INTO organization (id, name, slug, created_at) VALUES ('org2', 'Org2', 'org2', 0)").run();
		db.prepare("INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m-other', 'org2', 'u-admin-member', 'member', 3000)").run();
		db.close();
	});
});
