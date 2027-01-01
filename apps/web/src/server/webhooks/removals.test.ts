import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "../db";

// Real D1 with every migration, and stand-ins for the workspaces' webhook objects.
const { emptied, fails } = vi.hoisted(() => ({
	emptied: [] as string[],
	fails: new Set<string>(),
}));
vi.mock("cloudflare:workers", () => ({ env: { WEBHOOKS: {} }, DurableObject: class {} }));
vi.mock("../jurisdiction", () => ({
	ownObjects: () => ({
		getByName: (workspace: string) => ({
			destroy: async () => {
				if (fails.has(workspace)) throw new Error("stand-in: the object did not answer");
				emptied.push(workspace);
			},
		}),
	}),
}));

const { finishWebhooksRemovals, removeWebhooks } = await import(".");

let mf: Miniflare;
let d1: D1Database;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "webhooks-removal-test" },
		}),
	);
	d1 = (await mf.getD1Database("DB")) as unknown as D1Database;
	const migrations = resolve(import.meta.dirname, "../../../migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await d1.batch(statements.map((statement) => d1.prepare(statement)));
	}
	db = createDb(d1);
});

afterAll(async () => {
	await mf?.dispose();
});

beforeEach(async () => {
	emptied.length = 0;
	fails.clear();
	await db.delete(schema.webhooksRemoval).run();
});

const left = () => db.select().from(schema.webhooksRemoval).all();

it("empties a deleted workspace's webhooks in the daily run when that failed at the time", async () => {
	await d1
		.prepare(
			"INSERT INTO organization (id, name, slug, created_at) VALUES ('ws-gone', 'Gone', 'gone', 1)",
		)
		.run();
	fails.add("ws-gone");
	await d1.prepare("DELETE FROM organization WHERE id = 'ws-gone'").run();
	await removeWebhooks("ws-gone");
	expect(emptied).toEqual([]);
	expect(await left()).toMatchObject([{ organizationId: "ws-gone", attempts: 0 }]);

	// Still failing: the record stays, and the run says so.
	await expect(finishWebhooksRemovals(db)).rejects.toThrow("1 of 1 failed");
	expect(await left()).toMatchObject([{ organizationId: "ws-gone", attempts: 1 }]);

	fails.clear();
	expect(await finishWebhooksRemovals(db)).toBe(1);
	expect(emptied).toEqual(["ws-gone"]);
	expect(await left()).toEqual([]);
});

it("goes on past one that fails", async () => {
	await db
		.insert(schema.webhooksRemoval)
		.values([
			{ organizationId: "ws-stuck", removedAt: new Date(1) },
			{ organizationId: "ws-later", removedAt: new Date(2) },
		])
		.run();
	fails.add("ws-stuck");
	await expect(finishWebhooksRemovals(db)).rejects.toThrow("1 of 2 failed");
	expect(emptied).toEqual(["ws-later"]);
	expect(await left()).toMatchObject([{ organizationId: "ws-stuck", attempts: 1 }]);
});
