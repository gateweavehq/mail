import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";
import { createWorkspace, signUp } from "./accounts";
import { startMail } from "./mail-worker";

const origin = "https://mail.test";
const HOUR = 3_600_000;

let mail: Awaited<ReturnType<typeof startMail>>;

beforeAll(async () => {
	mail = await startMail(origin, { audienceDestroyFails: true, inspectMailboxes: true });
	await mail.db.batch([
		mail.db
			.prepare(
				"INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('someone', 'Someone', 'someone@example.com', 1, ?1, ?1)",
			)
			.bind(Date.now()),
		mail.db.prepare(
			"INSERT INTO organization (id, name, slug, created_at) VALUES ('prunable', 'Prunable', 'prunable', 0)",
		),
	]);
});

afterAll(async () => {
	await mail?.dispose();
});

async function has(table: string, rowId: string) {
	const row = await mail.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(rowId).first();
	return row !== null;
}

describe("the daily cron", () => {
	const past = () => Date.now() - HOUR;
	const future = () => Date.now() + HOUR;

	it("deletes sessions past their time, with the address and browser they hold", async () => {
		const add = (rowId: string, expiresAt: number) =>
			mail.db
				.prepare(
					"INSERT INTO session (id, user_id, token, ip_address, user_agent, expires_at, created_at, updated_at) VALUES (?1, 'someone', ?1, '203.0.113.9', 'A browser', ?2, ?2, ?2)",
				)
				.bind(rowId, expiresAt);
		await mail.db.batch([add("old-session", past()), add("live-session", future())]);
		await mail.runScheduled();
		expect(await has("session", "old-session")).toBe(false);
		expect(await has("session", "live-session")).toBe(true);
	});

	it("deletes verifications past their time", async () => {
		const add = (rowId: string, expiresAt: number) =>
			mail.db
				.prepare(
					"INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?1, ?1, 'a code', ?2, ?2, ?2)",
				)
				.bind(rowId, expiresAt);
		await mail.db.batch([add("old-verification", past()), add("live-verification", future())]);
		await mail.runScheduled();
		expect(await has("verification", "old-verification")).toBe(false);
		expect(await has("verification", "live-verification")).toBe(true);
	});

	it("deletes invitations past their time, and the addresses they hold", async () => {
		const add = (rowId: string, expiresAt: number) =>
			mail.db
				.prepare(
					"INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES (?1, 'prunable', ?1 || '@example.com', 'pending', ?2, 'someone')",
				)
				.bind(rowId, expiresAt);
		await mail.db.batch([add("old-invitation", past()), add("live-invitation", future())]);
		await mail.runScheduled();
		expect(await has("invitation", "old-invitation")).toBe(false);
		expect(await has("invitation", "live-invitation")).toBe(true);
	});

	it("deletes an AI tool's tokens past their time, and keeps live ones", async () => {
		const refresh = (rowId: string, expiresAt: number) =>
			mail.db
				.prepare(
					"INSERT INTO oauth_refresh_token (id, token, client_id, user_id, scopes, expires_at, created_at) VALUES (?1, ?1, 'prune-tool', 'someone', '[\"openid\"]', ?2, ?2)",
				)
				.bind(rowId, expiresAt);
		const access = (rowId: string, refreshId: string | null, expiresAt: number) =>
			mail.db
				.prepare(
					"INSERT INTO oauth_access_token (id, token, client_id, user_id, refresh_id, scopes, expires_at, created_at) VALUES (?1, ?1, 'prune-tool', 'someone', ?2, '[\"openid\"]', ?3, ?3)",
				)
				.bind(rowId, refreshId, expiresAt);
		await mail.db.batch([
			mail.db
				.prepare(
					"INSERT INTO oauth_client (id, client_id, redirect_uris, created_at, updated_at) VALUES ('prune-tool', 'prune-tool', '[\"https://tool.example/back\"]', ?1, ?1)",
				)
				.bind(Date.now()),
			refresh("old-refresh", past()),
			refresh("live-refresh", future()),
			access("old-access", null, past()),
			// Still within its time, but made from a refresh token that has ended.
			access("access-of-old-refresh", "old-refresh", future()),
			access("live-access", "live-refresh", future()),
		]);
		await mail.runScheduled();
		expect(await has("oauth_refresh_token", "old-refresh")).toBe(false);
		expect(await has("oauth_refresh_token", "live-refresh")).toBe(true);
		expect(await has("oauth_access_token", "old-access")).toBe(false);
		expect(await has("oauth_access_token", "access-of-old-refresh")).toBe(false);
		expect(await has("oauth_access_token", "live-access")).toBe(true);
	});

	it("keeps a used client assertion until it is refused as expired, then deletes it", async () => {
		const add = (rowId: string, expiresAt: number) =>
			mail.db
				.prepare("INSERT INTO oauth_client_assertion (id, expires_at) VALUES (?1, ?2)")
				.bind(rowId, expiresAt);
		const now = Date.now();
		await mail.db.batch([
			add("long-ended-assertion", now - 2 * 60_000),
			// Ended a moment ago: the verifier counts in whole seconds, so it could still let it through.
			add("just-ended-assertion", now - 10_000),
			add("live-assertion", now + 60_000),
		]);
		await mail.runScheduled();
		expect(await has("oauth_client_assertion", "long-ended-assertion")).toBe(false);
		expect(await has("oauth_client_assertion", "just-ended-assertion")).toBe(true);
		expect(await has("oauth_client_assertion", "live-assertion")).toBe(true);
	});

	it("leaves a person and their workspace alone", async () => {
		await mail.runScheduled();
		expect(await has("user", "someone")).toBe(true);
		expect(await has("organization", "prunable")).toBe(true);
	});

	it("lets go of an ended address's name, and of a removed one's, after 30 days", async () => {
		const day = 24 * HOUR;
		await mail.db.batch([
			mail.db
				.prepare(
					"INSERT INTO mail_domain (id, organization_id, name, verification_token, verified_at, created_at) VALUES ('prune-domain', 'prunable', 'prune.example', 'token', ?1, ?1)",
				)
				.bind(Date.now()),
			mail.db
				.prepare(
					"INSERT INTO mailbox (id, organization_id, name, created_at) VALUES ('prune-box', 'prunable', 'Box', ?)",
				)
				.bind(Date.now()),
			mail.db
				.prepare(
					"INSERT INTO mail_address (id, domain_id, local_part, mailbox_id, expires_at, created_at) VALUES ('long-ended', 'prune-domain', 'old', 'prune-box', ?1, ?1)",
				)
				.bind(Date.now() - 31 * day),
			mail.db
				.prepare(
					"INSERT INTO removed_address (domain_id, local_part, removed_at) VALUES ('prune-domain', 'long-ago', ?1), ('prune-domain', 'lately', ?2)",
				)
				.bind(Date.now() - 31 * day, Date.now() - 29 * day),
		]);
		await mail.runScheduled();
		expect(await has("mail_address", "long-ended")).toBe(false);
		const names = await mail.db
			.prepare("SELECT local_part FROM removed_address WHERE domain_id = 'prune-domain'")
			.all<{ local_part: string }>();
		// The ended address's own delete keeps nothing back: its name was kept long enough already.
		expect(names.results.map((row: { local_part: string }) => row.local_part)).toEqual(["lately"]);
	});

	it("finishes a deleted workspace's audience after emptying it failed once", async () => {
		const owner = await signUp(mail, origin, "audience-owner");
		const workspaceId = await createWorkspace(mail, origin, owner.headers, "audience-gone");
		const saved = await mail.fetch(`${origin}/api/templates/audience-gone`, {
			method: "POST",
			headers: { ...owner.headers, "content-type": "application/json" },
			body: JSON.stringify({
				action: "save",
				id: null,
				input: {
					name: "Welcome",
					subject: "Welcome {{first_name}}",
					body: "Hi {{first_name}}",
					variables: ["first_name"],
				},
			}),
		});
		expect(saved.status).toBe(200);
		const held = async () => {
			const sql = await mail.audienceStorage(workspaceId);
			const rows = await sql.exec<{ versions: number }>(
				"SELECT count(*) AS versions FROM template_version",
			);
			return rows[0]?.versions;
		};
		const rows = async () => {
			const row = await mail.db
				.prepare("SELECT count(*) AS n FROM audience_removal WHERE organization_id = ?")
				.bind(workspaceId)
				.first<{ n: number }>();
			return row?.n ?? 0;
		};
		expect(await held()).toBe(1);

		const deleted = await mail.fetch(`${origin}/api/auth/organization/delete`, {
			method: "POST",
			headers: owner.headers,
			body: JSON.stringify({ organizationId: workspaceId }),
		});
		expect(deleted.status).toBe(200);
		await expect.poll(rows).toBe(1);
		expect(await held()).toBe(1);

		await mail.runScheduled();
		expect(await rows()).toBe(0);
		expect(await held()).toBe(0);
	});

	it("lets a later audience removal through when older ones keep failing", async () => {
		await mail.db.batch([
			mail.db.prepare(
				`WITH RECURSIVE row(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM row WHERE n < 100)
				INSERT INTO audience_removal (organization_id, removed_at)
				SELECT 'blocked-audience-' || n, 1000 + n FROM row`,
			),
			mail.db.prepare(
				"INSERT INTO audience_removal (organization_id, removed_at) VALUES ('later-audience', 2000)",
			),
		]);
		const later = async () => {
			const row = await mail.db
				.prepare(
					"SELECT count(*) AS n FROM audience_removal WHERE organization_id = 'later-audience'",
				)
				.first<{ n: number }>();
			return row?.n ?? 0;
		};

		await mail.runScheduled();
		expect(await later()).toBe(1);
		// Removals that failed inside the step fail the step, though the rest of the run went on (AGT-420).
		const run = await mail.db
			.prepare("SELECT ok, failed_steps AS steps FROM job_run WHERE name = 'daily'")
			.first<{ ok: number; steps: string }>();
		expect(run?.ok).toBe(0);
		expect(JSON.parse(run?.steps ?? "[]")).toContain("audience-removals");
		expect((await mail.fetch(`${origin}/health/jobs`)).status).toBe(503);
		await mail.runScheduled();
		expect(await later()).toBe(0);
		await mail.db
			.prepare("DELETE FROM audience_removal WHERE organization_id LIKE 'blocked-audience-%'")
			.run();
	});

	it("gets through more than one batch", async () => {
		// One statement, not one for each row: preparing 2,500 through the test's connection takes long
		// enough when other suites are busy that the connection is lost before they can be sent.
		await mail.db
			.prepare(
				`WITH RECURSIVE row(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM row WHERE n < 2500)
				INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at)
				SELECT 'batch-' || n, 'someone', 'something', ?1, ?1, ?1 FROM row`,
			)
			.bind(past())
			.run();
		await mail.runScheduled();
		const left = await mail.db
			.prepare("SELECT COUNT(*) AS count FROM verification WHERE id LIKE 'batch-%'")
			.first<{ count: number }>();
		expect(left?.count).toBe(0);
	});
});

describe("the schedule", () => {
	const config = resolve(import.meta.dirname, "../../../wrangler.jsonc");

	// A handler with no schedule never runs, and nothing would say so: the tables just keep growing.
	it.each([
		["a self-hosted deployment", undefined],
		["staging", "staging"],
	])("runs on %s", (_name, env) => {
		expect(unstable_readConfig({ config, env }).triggers.crons).toEqual(["29 3 * * *"]);
	});
});
