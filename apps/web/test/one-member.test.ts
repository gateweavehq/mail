import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startMail } from "./mail-worker";

// One membership per person and workspace (WEB-342), against the built Worker: two accepts at once
// make one row, the other is answered in words, and the migration folds twins a server holds.

const origin = "https://mail.test";

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	// Two copies of the Worker, as isolates in production are.
	mail = await startMail(origin, { isolates: 2 });
});

afterAll(async () => {
	await mail?.dispose();
});

let people = 0;
let slugs = 0;

const run = (statement: string, ...values: unknown[]) =>
	mail.db
		.prepare(statement)
		.bind(...values)
		.run();

async function person() {
	const name = `person-${++people}`;
	const made = await signUp(mail, origin, name);
	await run("UPDATE user SET email_verified = 1 WHERE id = ?", made.userId);
	return { ...made, email: `${name}@example.com` };
}

async function workspace() {
	const owner = await person();
	const organizationId = await createWorkspace(mail, origin, owner.headers, `one-${++slugs}`);
	return { ...owner, organizationId };
}

/** An invitation written as a server that ran before the invitation rule could hold it. */
async function invitation(owner: Awaited<ReturnType<typeof workspace>>, email: string) {
	const id = `invitation-${++slugs}`;
	await run(
		"INSERT INTO invitation (id, organization_id, email, role, status, expires_at, inviter_id) VALUES (?, ?, ?, 'member', 'pending', 4102444800000, ?)",
		id,
		owner.organizationId,
		email,
		owner.userId,
	);
	return id;
}

const accept = (headers: Record<string, string>, invitationId: string, isolate = 0) =>
	mail.fetchIn(isolate, `${origin}/api/auth/organization/accept-invitation`, {
		method: "POST",
		headers,
		body: JSON.stringify({ invitationId }),
	});

async function memberships(organizationId: string, userId: string) {
	const { results } = await mail.db
		.prepare("SELECT id FROM member WHERE organization_id = ? AND user_id = ?")
		.bind(organizationId, userId)
		.all<{ id: string }>();
	return results.map((row) => row.id);
}

describe("one membership", () => {
	it("is made when two invitations are accepted at once, every time", async () => {
		await run("DROP INDEX invitation_one_pending");
		const owner = await workspace();
		for (let round = 0; round < 5; round++) {
			const guest = await person();
			const ids = [
				await invitation(owner, guest.email),
				await invitation(owner, guest.email),
			] as const;
			const answers = await Promise.all(ids.map((id, i) => accept(guest.headers, id, i)));
			expect(answers.filter((one) => one.status === 200)).toHaveLength(1);
			for (const answer of answers) expect(answer.status).toBeLessThan(500);
			expect(await memberships(owner.organizationId, guest.userId)).toHaveLength(1);
		}
	});

	it("answers an accept overtaken by another as already a member", async () => {
		const owner = await workspace();
		const guest = await person();
		const id = await invitation(owner, guest.email);
		// The other request's row lands after this one has read and before it writes.
		await run(
			"CREATE TRIGGER overtaken BEFORE INSERT ON member WHEN new.id <> 'twin' BEGIN INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('twin', new.organization_id, new.user_id, 'member', 1); END",
		);
		const lost = await accept(guest.headers, id);
		await run("DROP TRIGGER overtaken");
		expect(lost.status).toBe(400);
		expect(await lost.json()).toMatchObject({
			code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
		});
	});

	it("is what the migration leaves of twins, with what named the others", async () => {
		await run("DROP INDEX member_organization_user_unique");
		const owner = await workspace();
		const guest = await person();
		const row = (id: string, userId: string, role: string, at: number) =>
			run(
				"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
				id,
				owner.organizationId,
				userId,
				role,
				at,
			);
		await row("plain", guest.userId, "member", 1);
		await row("admin", guest.userId, "admin", 2);
		await row("owner-twin", owner.userId, "owner", 9999999999999);
		await run(
			"INSERT INTO mailbox (id, organization_id, name) VALUES ('box', ?, 'Box')",
			owner.organizationId,
		);
		await run("INSERT INTO mailbox_access (mailbox_id, member_id) VALUES ('box', 'plain')");
		await run("INSERT INTO image_sender (member_id, domain) VALUES ('plain', 'example.org')");

		const sql = readFileSync(
			new URL("../migrations/0038_one-member-per-workspace.sql", import.meta.url),
			"utf8",
		);
		for (const statement of sql.split("--> statement-breakpoint")) await run(statement);

		expect(await memberships(owner.organizationId, guest.userId)).toEqual(["admin"]);
		expect(await memberships(owner.organizationId, owner.userId)).toHaveLength(1);
		for (const table of ["mailbox_access", "image_sender"]) {
			const { results } = await mail.db.prepare(`SELECT member_id FROM ${table}`).all();
			expect(results).toEqual([{ member_id: "admin" }]);
		}
		await expect(row("again", guest.userId, "member", 3)).rejects.toThrow(/UNIQUE/);
	});
});
