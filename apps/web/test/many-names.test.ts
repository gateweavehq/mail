import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentWorld } from "./agent-world";

// D1 refuses a query with more than 100 bound values, and so does the D1 these tests run on. A page
// names who sent each message and who approved it: 50 messages can name 100 people, and the
// workspace makes 101. Through the built Worker in workerd.

const origin = "https://mail.test";

const world = agentWorld(origin, "names");
const { workspace, agentOf, arrive } = world;

// With mailbox storage open to the test, to name senders and approvers the app has no endpoint for.
beforeAll(() => world.start({}, true));
afterAll(() => world.dispose());

interface Named {
	subject: string | null;
	sent: { by: string | null; approval: { by: string | null } | null } | null;
}

describe("a page of messages that names many people", () => {
	it("lists, opens as a thread and shows on the agent's page 50 messages by 100 people", {
		timeout: 120_000,
	}, async () => {
		const { mail, owner } = world;
		const space = await workspace();
		const agent = await agentOf(space);
		const box = space.signUps;
		for (let n = 0; n < 50; n++) await arrive(box.address, { subject: `Many names ${n}` });

		// Who the owner is in this workspace, so a name can be checked among the 100.
		const me = await mail.db
			.prepare(
				"SELECT member.id AS id, user.name AS name FROM member JOIN user ON user.id = member.user_id WHERE member.organization_id = ? AND member.user_id = ?",
			)
			.bind(space.workspaceId, owner.userId)
			.first<{ id: string; name: string }>();
		if (!me) throw new Error("Expected the owner's membership");

		// Each message sent by one person and approved by another: the first by the owner, the rest
		// by people who are not in the workspace. One thread, and all of it came for the agent.
		const sql = await mail.mailboxStorage(box.id);
		const rows = await sql.exec<{ id: string; threadId: string }>(
			"SELECT id, thread_id AS threadId FROM message WHERE state = 'stored' ORDER BY arrived_at, id",
		);
		expect(rows).toHaveLength(50);
		const [first] = rows;
		if (!first) throw new Error("Expected a message");
		for (const [n, row] of rows.entries()) {
			await sql.exec(
				"UPDATE message SET sent_by = ?, came_for = ?, thread_id = ? WHERE id = ?",
				n === 0 ? me.id : `sender-${n}`,
				agent.memberId,
				first.threadId,
				row.id,
			);
			await sql.exec(
				"INSERT INTO outgoing (message, state, request, approved_by) VALUES (?, 'sent', '{}', ?)",
				row.id,
				`approver-${n}`,
			);
		}

		// The mailbox's list, the thread, and the agent's page, each asked before any is checked.
		const pages = await Promise.all(
			[
				`/api/mail/${space.slug}/${box.id}`,
				`/api/mail/${space.slug}/${box.id}/threads/${first.threadId}`,
				`/api/agents/${space.slug}/${agent.id}`,
			].map((path) => mail.fetch(`${origin}${path}`, { headers: owner.headers })),
		);
		expect(pages.map((page) => page.status)).toEqual([200, 200, 200]);
		const [list, thread, agentPage] = (await Promise.all(pages.map((page) => page.json()))) as {
			messages?: Named[];
			received?: Named[];
		}[];
		for (const messages of [list?.messages, thread?.messages, agentPage?.received]) {
			expect(messages).toHaveLength(50);
			const mine = messages?.find((one) => one.subject === "Many names 0");
			expect(mine?.sent).toMatchObject({ by: me.name, approval: { by: null } });
			// People who are not in the workspace are not named.
			expect(messages?.filter((one) => one.sent?.by !== null)).toHaveLength(1);
		}
	});
});
