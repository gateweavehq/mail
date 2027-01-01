import {
	Client,
	type OAuthClientInformationMixed,
	type OAuthClientProvider,
	type OAuthTokens,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { signUp } from "./accounts";
import { agentWorld } from "./agent-world";

// What follows when someone who approved a client, sent an invitation or added a webhook is no
// longer an admin: the first two stop counting, and the webhook says who added it.

const origin = "https://mail.test";
const redirectUrl = "http://127.0.0.1:47199/callback";

const world = agentWorld(origin, "leaving");
let clients = 0;

/** The subjects of what each path of the receiver was told. */
const told = new Map<string, string[]>();

async function receiver(request: Request): Promise<Response> {
	const { pathname } = new URL(request.url);
	const event = (await request.json()) as { data: { message: { subject: string } } };
	told.set(pathname, [...(told.get(pathname) ?? []), event.data.message.subject]);
	return new Response("ok");
}

beforeAll(async () => {
	await world.start({ "hooks.example": receiver }, true);
});

afterAll(() => world.dispose());

type Person = Awaited<ReturnType<typeof signUp>>;
type Space = Awaited<ReturnType<typeof world.workspace>>;

const from = () => `198.51.100.${++clients + 100}`;

function post(path: string, person: Person, body: object) {
	return world.mail.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: { ...person.headers, origin, "cf-connecting-ip": from() },
		body: JSON.stringify(body),
	});
}

async function ok<T>(response: Promise<Response>): Promise<T> {
	const answered = await response;
	const text = await answered.text();
	expect(answered.status, text).toBe(200);
	return JSON.parse(text) as T;
}

const verify = (person: Person) =>
	world.mail.db
		.prepare("UPDATE user SET email_verified = 1 WHERE id = ?")
		.bind(person.userId)
		.run();

const setRole = (person: Person, space: Space, role: string) =>
	world.mail.db
		.prepare("UPDATE member SET role = ? WHERE user_id = ? AND organization_id = ?")
		.bind(role, person.userId, space.workspaceId)
		.run();

/** A second admin of the workspace, by name. */
async function adminOf(space: Space, name: string) {
	const admin = await signUp(world.mail, origin, name);
	await verify(admin);
	await world.mail.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
		)
		.bind(`m-${name}`, space.workspaceId, admin.userId, Date.now())
		.run();
	return admin;
}

/** A page as the server renders it for this person, with React's text markers taken out. */
async function page(path: string, person: Person) {
	const response = await world.mail.fetch(`${origin}${path}`, {
		headers: { cookie: person.headers.cookie, accept: "text/html" },
	});
	expect(response.status).toBe(200);
	return (await response.text()).replaceAll("<!-- -->", "");
}

class MemoryProvider implements OAuthClientProvider {
	client: OAuthClientInformationMixed | undefined;
	savedTokens: OAuthTokens | undefined;
	verifier = "";
	authorizationUrl: URL | undefined;

	get redirectUrl() {
		return redirectUrl;
	}
	get clientMetadata() {
		return {
			client_name: "Leaving test",
			redirect_uris: [redirectUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
	}
	clientInformation() {
		return this.client;
	}
	saveClientInformation(client: OAuthClientInformationMixed) {
		this.client = client;
	}
	tokens() {
		return this.savedTokens;
	}
	saveTokens(tokens: OAuthTokens) {
		this.savedTokens = tokens;
	}
	saveCodeVerifier(verifier: string) {
		this.verifier = verifier;
	}
	codeVerifier() {
		return this.verifier;
	}
	redirectToAuthorization(url: URL) {
		this.authorizationUrl = url;
	}
}

/** An MCP client this person approves for a new agent of the workspace. */
async function connect(person: Person, space: Space) {
	const provider = new MemoryProvider();
	const address = from();
	const send: typeof world.mail.fetch = (input, init) => {
		const headers = new Headers(init?.headers);
		headers.set("cf-connecting-ip", address);
		return world.mail.fetch(input, { ...init, headers });
	};
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			authProvider: provider,
			fetch: send,
		});
	const client = new Client({ name: "leaving-test", version: "1.0.0" });
	await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
	const authorize = provider.authorizationUrl;
	if (!authorize) throw new Error("The client was never sent to authorize");
	const toConsent = await ok<{ url: string }>(
		send(authorize, { headers: { cookie: person.headers.cookie } }),
	);
	const setup = await ok<{ oauthQuery: string }>(
		post("/oauth2/choose-agent-setup", person, {
			organizationId: space.workspaceId,
			name: `Agent ${clients}`,
			mailboxes: [{ id: space.signUps.id, send: false }],
			sendPerDay: 0,
			approvalRequired: true,
			oauth_query: new URL(toConsent.url, origin).search.slice(1),
		}),
	);
	const continued = await ok<{ url: string }>(
		post("/oauth2/continue", person, { postLogin: true, oauth_query: setup.oauthQuery }),
	);
	const decision = await ok<{ url: string }>(
		post("/oauth2/consent", person, {
			accept: true,
			oauth_query: new URL(continued.url, origin).search.slice(1),
		}),
	);
	await transport().finishAuth(new URL(decision.url).searchParams);
	const token = provider.savedTokens?.access_token ?? "";
	let refreshToken = provider.savedTokens?.refresh_token ?? "";
	const clientId = provider.client?.client_id ?? "";

	return {
		/** Adds the client's own webhook at the receiver, as the workspace lets its agent. */
		async listen(path: string) {
			const agent = await world.mail.db
				.prepare(
					"SELECT member.user_id AS id FROM oauth_consent JOIN member ON member.id = oauth_consent.reference_id WHERE oauth_consent.client_id = ?",
				)
				.bind(clientId)
				.first<{ id: string }>();
			const policy = await world.auth("/agents/set-policy", {
				agentId: agent?.id,
				approval: "always",
				sendPerDay: 0,
				allowed: [],
				webhookHosts: ["hooks.example"],
			});
			expect(policy.status).toBe(200);
			const added = await send(`${origin}/mcp`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 2,
					method: "tools/call",
					params: {
						name: "create_webhook",
						arguments: { url: `https://hooks.example${path}`, events: ["message.received"] },
					},
				}),
			});
			const answer = await added.text();
			expect(answer).toContain("whsec_");
		},
		/** What the client can still do: call with the token it holds, and get a new one. */
		async reach() {
			const call = await send(`${origin}/mcp`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
			const refresh = await send(`${origin}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded", origin },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					refresh_token: refreshToken,
					client_id: clientId,
					resource: `${origin}/mcp`,
				}),
			});
			if (refresh.ok) {
				refreshToken = ((await refresh.json()) as { refresh_token: string }).refresh_token;
			}
			return { call: call.status, refreshed: refresh.ok };
		},
	};
}

describe("a client approved by someone who", () => {
	it("is an admin works, and stops once they are not, while another admin's goes on", async () => {
		const space = await world.workspace();
		const leaving = await adminOf(space, "approver");
		const staying = await adminOf(space, "stayer");
		const ended = await connect(leaving, space);
		const kept = await connect(staying, space);
		expect(await ended.reach()).toEqual({ call: 200, refreshed: true });
		expect(await page(`/${space.slug}/settings/agents`, world.owner)).toContain(
			"Approved by approver",
		);

		await setRole(leaving, space, "member");
		expect(await ended.reach()).toEqual({ call: 401, refreshed: false });
		expect(await kept.reach()).toEqual({ call: 200, refreshed: true });
		const agents = await page(`/${space.slug}/settings/agents`, world.owner);
		expect(agents).toContain("Ended: approver is no longer an admin");
		expect(agents).not.toContain("Ended: stayer");

		await world.mail.db.prepare("DELETE FROM member WHERE user_id = ?").bind(leaving.userId).run();
		expect(await ended.reach()).toEqual({ call: 401, refreshed: false });
	});
});

describe("an invitation whose sender", () => {
	async function invite(sender: Person, space: Space, email: string) {
		return (
			await ok<{ id: string }>(
				post("/organization/invite-member", sender, {
					organizationId: space.workspaceId,
					email,
					role: "admin",
				}),
			)
		).id;
	}

	async function accept(name: string, invitationId: string) {
		const person = await signUp(world.mail, origin, name);
		await verify(person);
		return post("/organization/accept-invitation", person, { invitationId });
	}

	const statusOf = async (id: string) =>
		(
			await world.mail.db
				.prepare("SELECT status FROM invitation WHERE id = ?")
				.bind(id)
				.first<{ status: string }>()
		)?.status;

	for (const change of ["remove-member", "update-member-role", "leave"] as const) {
		it(`is gone by ${change} ends, and others stay`, async () => {
			const space = await world.workspace();
			const sender = await adminOf(space, `sender-${change}`);
			await verify(world.owner);
			const ending = await invite(sender, space, `ending-${change}@example.com`);
			const staying = await invite(world.owner, space, `staying-${change}@example.com`);
			expect(await page(`/${space.slug}/settings/members`, world.owner)).toContain(
				`Invited by sender-${change}`,
			);

			const organizationId = space.workspaceId;
			const changed =
				change === "remove-member"
					? post("/organization/remove-member", world.owner, {
							organizationId,
							memberIdOrEmail: `m-sender-${change}`,
						})
					: change === "leave"
						? post("/organization/leave", sender, { organizationId })
						: post("/organization/update-member-role", world.owner, {
								organizationId,
								memberId: `m-sender-${change}`,
								role: "member",
							});
			await ok(changed);

			expect(await statusOf(ending)).toBe("canceled");
			expect(await statusOf(staying)).toBe("pending");
			expect((await accept(`staying-${change}`, staying)).status).toBe(200);
		});
	}

	it("lost the role before this was kept cannot be accepted, and can be invited again", async () => {
		const space = await world.workspace();
		const sender = await adminOf(space, "earlier");
		await verify(world.owner);
		const old = await invite(sender, space, "earlier-guest@example.com");
		const other = await invite(sender, space, "earlier-other@example.com");
		await setRole(sender, space, "member");

		const refused = await accept("earlier-other", other);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({ code: "INVITATION_LAPSED" });
		expect(await page(`/invite/${old}`, world.owner)).toContain(
			"This invitation is no longer valid",
		);
		const fresh = await invite(world.owner, space, "earlier-guest@example.com");
		expect(fresh).not.toBe(old);
		expect(await statusOf(old)).toBe("canceled");
	});
});

describe("the people of a workspace", () => {
	const MOST = 1_000;

	/** People of the workspace, written straight to the database, `count` of them. */
	async function fill(space: Space, count: number) {
		const numbers = JSON.stringify(Array.from({ length: count }, (_, n) => n));
		const name = `crowd-${space.slug}-`;
		await world.mail.db
			.prepare(
				`INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
				SELECT ?1 || value, ?1 || value, ?1 || value || '@example.com', 1, 1, 1 FROM json_each(?2)`,
			)
			.bind(name, numbers)
			.run();
		await world.mail.db
			.prepare(
				`INSERT INTO member (id, organization_id, user_id, role, created_at)
				SELECT 'm-' || ?1 || value, ?3, ?1 || value, 'member', 1 FROM json_each(?2)`,
			)
			.bind(name, numbers, space.workspaceId)
			.run();
		return Array.from({ length: count }, (_, n) => `m-${name}${n}`);
	}

	const invite = (space: Space, email: string, more = {}, sender = world.owner) =>
		post("/organization/invite-member", sender, {
			organizationId: space.workspaceId,
			email,
			role: "member",
			...more,
		});
	const join = (person: Person, invitationId: string) =>
		post("/organization/accept-invitation", person, { invitationId });

	it("can be more than a hundred, beside its agents, and are all listed and given mailboxes", async () => {
		const space = await world.workspace();
		await verify(world.owner);
		await world.agentOf(space);
		const ids = await fill(space, 119);
		const { id } = await ok<{ id: string }>(invite(space, "joins-many@example.com"));
		const person = await signUp(world.mail, origin, "joins-many");
		await verify(person);
		await ok(join(person, id));

		const members = await page(`/${space.slug}/settings/members`, person);
		for (const name of ["joins-many@example.com", `crowd-${space.slug}-118@example.com`]) {
			expect(members).toContain(name);
		}
		const given = await world.directory(space.slug, {
			action: "set-mailbox-access",
			mailboxId: space.billing.id,
			everyone: false,
			memberIds: ids,
			senderIds: [],
			before: { everyone: false, memberIds: [], senderIds: [] },
		});
		expect(given.ok).toBe(true);
	});

	it("can be more than a hundred, and an owner among them still leaves or is removed", async () => {
		const space = await world.workspace();
		await verify(world.owner);
		await fill(space, 119);
		// Written after the others, so they are past the first hundred.
		const leaver = await adminOf(space, "leaving-owner");
		const removed = await adminOf(space, "removed-owner");
		await setRole(leaver, space, "owner");
		await setRole(removed, space, "owner");
		const organizationId = space.workspaceId;
		await ok(post("/organization/leave", leaver, { organizationId }));
		await ok(
			post("/organization/remove-member", world.owner, {
				organizationId,
				memberIdOrEmail: "m-removed-owner",
			}),
		);
		// The one left is the last, and stays.
		expect((await post("/organization/leave", world.owner, { organizationId })).status).toBe(400);
	});

	it("are refused past the most there can be, when one is invited and when one accepts", async () => {
		const space = await world.workspace();
		await verify(world.owner);
		await world.agentOf(space);
		// With the owner, one short of full: its agents take no place.
		await fill(space, MOST - 2);
		const { id } = await ok<{ id: string }>(invite(space, "last-place@example.com"));
		const full = await invite(space, "no-place@example.com");
		expect(full.status).toBe(403);
		expect(await full.json()).toMatchObject({
			code: "WORKSPACE_FULL",
			message: expect.stringMatching(/^A workspace can have 1,000 people/),
		});
		// Whoever holds the last place can be sent their invitation again, and takes it.
		await ok(invite(space, "Last-Place@example.com", { resend: true }));
		const last = await signUp(world.mail, origin, "last-place");
		await verify(last);
		await ok(join(last, id));

		// An invitation from before the workspace was full is refused in words, and kept.
		const late = await signUp(world.mail, origin, "late-place");
		await verify(late);
		await world.mail.db
			.prepare(
				"INSERT INTO invitation (id, organization_id, email, role, status, expires_at, inviter_id) VALUES ('late', ?, 'late-place@example.com', 'member', 'pending', 4102444800000, ?)",
			)
			.bind(space.workspaceId, world.owner.userId)
			.run();
		const refused = await join(late, "late");
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({
			code: "WORKSPACE_FULL",
			message: expect.stringMatching(/^This workspace has 1,000 people/),
		});
		// Someone who may not invite isn't told.
		expect(
			await (await invite(space, "not-theirs@example.com", {}, last)).json(),
		).not.toMatchObject({ code: "WORKSPACE_FULL" });
		await world.mail.db
			.prepare("DELETE FROM member WHERE id = ?")
			.bind(`m-crowd-${space.slug}-0`)
			.run();
		await ok(join(late, "late"));
	});

	it("see one another, and only owners and admins its agents", async () => {
		const space = await world.workspace();
		const agent = await world.agentOf(space);
		const [listed] = await ok<{ id: string; name: string }[]>(
			world.mail.fetch(`${origin}/api/auth/agents/list?organizationId=${space.workspaceId}`, {
				headers: world.owner.headers,
			}),
		);
		if (!listed) throw new Error("Expected the agent");
		const member = await adminOf(space, "plain-member");
		await setRole(member, space, "member");
		const response = await world.mail.fetch(
			`${origin}/api/auth/organization/list-members?organizationId=${space.workspaceId}`,
			{ headers: member.headers },
		);
		expect(response.status).toBe(404);
		expect(await response.text()).not.toContain(agent.memberId);
		const members = await page(`/${space.slug}/settings/members`, member);
		expect(members).toContain("plain-member@example.com");
		expect(members).toContain("owner@example.com");
		expect(members).not.toContain(listed.name);
		expect(await page(`/${space.slug}/settings/agents`, world.owner)).toContain(listed.name);
	});
});

describe("a webhook", () => {
	it("says who added it, and that they are no longer an admin, and keeps sending", async () => {
		const space = await world.workspace();
		const adder = await adminOf(space, "adder");
		const added = await ok<{ webhook: { id: string; addedBy?: string } }>(
			world.mail.fetch(`${origin}/api/webhooks/${space.slug}`, {
				method: "POST",
				headers: { ...adder.headers, origin, "content-type": "application/json" },
				body: JSON.stringify({
					action: "create",
					input: {
						url: "https://hooks.example/leaving",
						events: ["message.received"],
						mailboxIds: null,
					},
				}),
			}),
		);
		expect(added.webhook.addedBy).toBe(adder.userId);
		const before = await page(`/${space.slug}/settings/webhooks`, world.owner);
		expect(before).toContain("Added by adder");
		expect(before).not.toContain("no longer an admin");

		await setRole(adder, space, "member");
		const after = await page(`/${space.slug}/settings/webhooks`, world.owner);
		expect(after).toContain("Added by adder, who is no longer an admin");
		expect(after).not.toContain(">Paused<");
	});

	it("of a client hears of mail only while who approved the client is an admin", async () => {
		const space = await world.workspace();
		const leaving = await adminOf(space, "hook-approver");
		const staying = await adminOf(space, "hook-stayer");
		await (await connect(leaving, space)).listen("/leaving");
		await (await connect(staying, space)).listen("/staying");
		const arrives = async (subject: string) => {
			await world.arrive(space.signUps.address, { subject, messageId: `${subject}@example.org` });
			await vi.waitFor(() => expect(told.get("/staying")).toContain(subject), { timeout: 10_000 });
		};
		await arrives("first");
		await vi.waitFor(() => expect(told.get("/leaving")).toEqual(["first"]), { timeout: 10_000 });

		await setRole(leaving, space, "member");
		await arrives("second");
		// The page removes the webhooks of agents that are gone; this one stays.
		await page(`/${space.slug}/settings/webhooks`, world.owner);
		await setRole(leaving, space, "admin");
		await arrives("third");
		await vi.waitFor(() => expect(told.get("/leaving")).toEqual(["first", "third"]), {
			timeout: 10_000,
		});
	}, 60_000);
});
