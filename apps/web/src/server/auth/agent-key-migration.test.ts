import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

it("keeps a legacy agent key row with no expiry and full scope when the migration is applied", () => {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`
		CREATE TABLE agent_key (
			id text PRIMARY KEY,
			user_id text NOT NULL,
			organization_id text NOT NULL,
			start text NOT NULL,
			hash text NOT NULL UNIQUE,
			created_at integer NOT NULL,
			last_used_at integer
		);
		INSERT INTO agent_key VALUES ('key-1','user-1','workspace-1','gwm_start','hash',1,NULL);
	`);
	const migration = readFileSync(
		new URL("../../../migrations/0032_agent-key-expiry-scope.sql", import.meta.url),
		"utf8",
	);
	sqlite.exec(migration);
	const row = sqlite
		.prepare(
			"SELECT id, expires_at AS expiresAt, scope, recipients FROM agent_key WHERE id = 'key-1'",
		)
		.get() as
		| { id: string; expiresAt: number | null; scope: string | null; recipients: string | null }
		| undefined;
	expect(row).toEqual({ id: "key-1", expiresAt: null, scope: null, recipients: null });
	sqlite.close();
});
