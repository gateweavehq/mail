import { describe, expect, it } from "vitest";
import { type InvitationApi, inviteWithRole } from "./invite";

type Role = "admin" | "member";

/** Invitations as the server keeps them: asking again renews one and keeps its role. */
function server(...roles: Role[]) {
	let n = 0;
	const open = roles.map((role) => ({ id: `invite-${++n}`, email: "bo@example.com", role }));
	const api: InvitationApi = {
		async invite({ email, role }) {
			let invitation = open.find((each) => each.email === email.toLowerCase());
			if (!invitation) {
				invitation = { id: `invite-${++n}`, email: email.toLowerCase(), role: role as Role };
				open.push(invitation);
			}
			return { data: { ...invitation } };
		},
		async cancel(id) {
			open.splice(
				open.findIndex((each) => each.id === id),
				1,
			);
			return {};
		},
	};
	return { api, open };
}

describe("inviting a pending address again", () => {
	it.each([
		{ list: "shows it", seen: true },
		{ list: "is behind", seen: false },
	])("gives it the newly picked role when the list $list", async ({ seen }) => {
		const { api, open } = server("admin");
		const pending = seen ? [...open] : [];
		const answer = await inviteWithRole(api, pending, "Bo@example.com", "member");
		expect(answer.data).toMatchObject({ id: "invite-2", role: "member" });
		expect(open).toEqual([expect.objectContaining({ id: "invite-2", role: "member" })]);
	});

	it("does not pass off somebody else's invitation as the picked role", async () => {
		const { api } = server("admin");
		const renewed = api.invite;
		// Each time, another admin has invited the address as an admin just before.
		api.invite = async ({ email }) => renewed({ email, role: "admin" });
		const answer = await inviteWithRole(api, [], "bo@example.com", "member");
		expect(answer.data).toBeUndefined();
		expect(answer.error?.message).toContain("another role");
	});

	it("keeps the link when the role is the same", async () => {
		const { api, open } = server("member");
		const answer = await inviteWithRole(api, [...open], "bo@example.com", "member");
		expect(answer.data?.id).toBe("invite-1");
	});
});
