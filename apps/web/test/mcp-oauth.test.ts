import {
	Client,
	type OAuthClientInformationMixed,
	type OAuthClientProvider,
	type OAuthTokens,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentWorld } from "./agent-world";

// An MCP client connecting to Mail from scratch, against the built Worker in workerd: discovery,
// dynamic client registration, sign-in, choosing the agent it may become, consent, the PKCE code
// exchange and tool calls. This is the path `claude mcp add` takes.

const origin = "https://mail.test";
// Never called: the test reads the code from where consent sends the browser.
const redirectUrl = "http://127.0.0.1:47199/callback";

const world = agentWorld(origin, "oauth");
const { workspace, auth } = world;
let mail: typeof world.mail;
let owner: typeof world.owner;

beforeAll(async () => {
	await world.start({}, true);
	mail = world.mail;
	owner = world.owner;
});

afterAll(() => world.dispose());

/** Calls Better Auth as a browser on Mail's own pages would. */
async function authApi(path: string, body: object) {
	const response = await mail.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: { ...owner.headers, origin, "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	return response;
}

async function authOk(path: string, body: object) {
	const response = await authApi(path, body);
	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
	return response;
}

/** An MCP client's OAuth state, kept in memory. */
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
			client_name: "Mail integration test",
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

interface SetupChoice {
	setup: { id: string; memberId: string; agentUserId: string };
	expiresAt: number;
	oauthQuery: string;
}

/** The signed authorization request after choosing the agent this client may become. */
async function chooseAgent(
	space: Awaited<ReturnType<typeof workspace>>,
	query: string,
	name = "Claude mailbox agent",
): Promise<SetupChoice> {
	const options = await authOk("/oauth2/agent-setup-options", { oauth_query: query });
	const choices = (await options.json()) as {
		workspaces: { id: string; mailboxes: { id: string; name: string }[] }[];
	};
	const found = choices.workspaces.find((one) => one.id === space.workspaceId);
	expect(found?.mailboxes.map((mailbox) => mailbox.id)).toEqual(
		expect.arrayContaining([space.signUps.id, space.billing.id]),
	);
	const chosen = await authOk("/oauth2/choose-agent-setup", {
		organizationId: space.workspaceId,
		name,
		mailboxes: [{ id: space.signUps.id, send: true }],
		sendPerDay: 0,
		approvalRequired: true,
		oauth_query: query,
	});
	return (await chosen.json()) as SetupChoice;
}

function decodeJwt(token: string): Record<string, unknown> {
	const [, payload] = token.split(".");
	if (!payload) throw new Error("Not a JWT");
	return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
}

async function pkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return Buffer.from(digest).toString("base64url");
}

/** The internal credential shape, signed with the test Worker's secret so the positive control is real. */
async function internalCredential(memberId: string, consentId: string): Promise<string> {
	const encoded = Buffer.from(
		JSON.stringify({ v: 1, m: memberId, c: consentId, e: Date.now() + 60_000 }),
	).toString("base64url");
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(mail.secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
	return `gwm_oauth_${encoded}.${Buffer.from(signature).toString("base64url")}`;
}

async function mcpStatus(token: string | null) {
	const response = await mail.fetch(`${origin}/mcp`, {
		method: "POST",
		headers: {
			...(token ? { authorization: `Bearer ${token}` } : {}),
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});
	return response;
}

describe("MCP over OAuth, in the Workers runtime", () => {
	it("creates the approved agent, checks PKCE and redirect URIs, and stands down with it", async () => {
		const space = await workspace();
		const provider = new MemoryProvider();
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				authProvider: provider,
				// A cookie on the outer MCP request must never become the caller inside the agent API:
				// the verified OAuth agent credential decides alone there too. It is not sent to the
				// OAuth endpoints themselves, where it would be an ordinary sign-in cookie.
				fetch: (input, init) => {
					const url = new URL(input.toString());
					if (url.pathname !== "/mcp") return mail.fetch(input, init);
					const headers = new Headers(init?.headers);
					headers.set("cookie", owner.headers.cookie);
					return mail.fetch(input, { ...init, headers });
				},
			});

		const issuerMetadata = `${origin}/.well-known/oauth-authorization-server/api/auth`;
		const issuer = await mail.fetch(issuerMetadata);
		expect(issuer.status).toBe(200);
		expect(await issuer.json()).toMatchObject({
			registration_endpoint: expect.any(String),
			code_challenge_methods_supported: ["S256"],
		});
		const resource = await mail.fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
		expect(resource.status).toBe(200);
		expect(await resource.json()).toMatchObject({
			resource: `${origin}/mcp`,
			scopes_supported: expect.arrayContaining(["mail"]),
		});

		// Without a token, the client is sent to authorize after registering itself. The challenge's
		// body names both ways in.
		const client = new Client({ name: "mail-oauth-test", version: "1.0.0" });
		await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
		expect(provider.client?.client_id).toBeTruthy();
		const unsigned = await mcpStatus(null);
		expect(unsigned.status).toBe(401);
		expect(unsigned.headers.get("www-authenticate")).toContain("resource_metadata=");
		expect(await unsigned.text()).toContain(
			"Sign in through your MCP client, or send an agent key as a bearer token.",
		);
		const authorize = provider.authorizationUrl;
		if (!authorize) throw new Error("The client was never sent to authorize");
		expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp`);

		// Dynamic client registration is public, so it stays tightly limited by client address.
		const registrationBody = (n: number) =>
			JSON.stringify({
				client_name: `Registration probe ${n}`,
				redirect_uris: [redirectUrl],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
			});
		for (let n = 0; n < 5; n += 1) {
			const registered = await mail.fetch(`${origin}/api/auth/oauth2/register`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin,
					"cf-connecting-ip": "198.51.100.222",
				},
				body: registrationBody(n),
			});
			expect(registered.status).toBe(201);
		}
		const limited = await mail.fetch(`${origin}/api/auth/oauth2/register`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin,
				"cf-connecting-ip": "198.51.100.222",
			},
			body: registrationBody(5),
		});
		expect(limited.status).toBe(429);

		// PKCE is mandatory, and only S256 is accepted. Both failures are OAuth error redirects,
		// never consent or a code.
		const authorizationRefused = async (altered: URL) => {
			const response = await mail.fetch(altered, { headers: owner.headers });
			expect(response.status).toBe(200);
			const target = new URL(((await response.json()) as { url: string }).url);
			expect(`${target.origin}${target.pathname}`).toBe(redirectUrl);
			expect(target.searchParams.get("error")).toBe("invalid_request");
			expect(target.searchParams.get("code")).toBeNull();
		};
		const plainPkce = new URL(authorize);
		plainPkce.searchParams.set("code_challenge_method", "plain");
		await authorizationRefused(plainPkce);
		const missingPkce = new URL(authorize);
		missingPkce.searchParams.delete("code_challenge");
		await authorizationRefused(missingPkce);

		// A person who is not signed in is sent to the login page with the signed request intact;
		// signing in with it continues the authorization rather than dropping them at home.
		const signedOut = await mail.fetch(authorize);
		expect(signedOut.status).toBe(200);
		const loginUrl = new URL(((await signedOut.json()) as { url: string }).url, origin);
		expect(loginUrl.pathname).toBe("/login");
		const signedIn = await mail.fetch(`${origin}/api/auth/sign-in/email`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({
				email: "owner@example.com",
				password: "a-long-password",
				oauth_query: loginUrl.search.slice(1),
			}),
		});
		expect(signedIn.status).toBe(200);
		const signedInBody = (await signedIn.json()) as { redirect?: boolean; url?: string };
		expect(signedInBody.redirect).toBe(true);
		expect(signedInBody.url).toBeTruthy();

		// One exact audience: an authorization request that names another resource beside Mail's
		// is never turned into a pending agent setup.
		const severalResources = new URL(authorize);
		severalResources.searchParams.append("resource", "https://elsewhere.example/mcp");
		const several = await mail.fetch(severalResources, { headers: owner.headers });
		expect(several.status).toBe(200);
		const severalUrl = ((await several.json()) as { url?: string }).url;
		if (!severalUrl) throw new Error("A signed request with several resources was not made");
		const severalQuery = new URL(severalUrl, origin).search.slice(1);
		expect(
			(await authApi("/oauth2/agent-setup-options", { oauth_query: severalQuery })).status,
		).toBe(400);

		// An abandoned setup expires: continuing with its signed id is refused.
		const first = await mail.fetch(authorize, { headers: owner.headers });
		expect(first.status).toBe(200);
		const firstSetupUrl = new URL(((await first.json()) as { url: string }).url, origin);
		expect(firstSetupUrl.pathname).toBe("/oauth/consent");
		const expiredChoice = await chooseAgent(space, firstSetupUrl.search.slice(1), "Expired agent");
		await mail.db
			.prepare("UPDATE verification SET expires_at = ? WHERE identifier = ?")
			.bind(Date.now() - 1000, `mcp-agent-setup:${expiredChoice.setup.id}`)
			.run();
		const expired = await authApi("/oauth2/continue", {
			postLogin: true,
			oauth_query: expiredChoice.oauthQuery,
		});
		expect(expired.status).toBe(400);
		expect(await expired.text()).toContain("agent setup expired");
		const noAgent = await mail.db
			.prepare("SELECT 1 AS yes FROM member WHERE id = ?")
			.bind(expiredChoice.setup.memberId)
			.first();
		expect(noAgent).toBeNull();

		// Every mailbox of a large workspace can be chosen at once: more than D1 binds to one query.
		const many = Array.from({ length: 120 }, (_, index) => `many-${index}-${crypto.randomUUID()}`);
		await mail.db
			.prepare(
				"INSERT INTO mailbox (id, organization_id, name) SELECT value, ?, 'Many' FROM json_each(?)",
			)
			.bind(space.workspaceId, JSON.stringify(many))
			.run();
		const large = await authOk("/oauth2/choose-agent-setup", {
			organizationId: space.workspaceId,
			name: "Agent for every mailbox",
			mailboxes: many.map((id) => ({ id, send: false })),
			sendPerDay: 0,
			approvalRequired: true,
			oauth_query: firstSetupUrl.search.slice(1),
		});
		const largeSetup = (await large.json()) as {
			setup: { mailboxes: { id: string; removed?: boolean }[] };
		};
		expect(largeSetup.setup.mailboxes.map((mailbox) => mailbox.id)).toEqual(many);
		expect(largeSetup.setup.mailboxes.some((mailbox) => mailbox.removed)).toBe(false);
		// One of another workspace is still refused among them, though its owner is the same person.
		const elsewhere = await workspace();
		const foreign = await authApi("/oauth2/choose-agent-setup", {
			organizationId: space.workspaceId,
			name: "Agent for every mailbox",
			mailboxes: [...many, elsewhere.signUps.id].map((id) => ({ id, send: false })),
			sendPerDay: 0,
			approvalRequired: true,
			oauth_query: firstSetupUrl.search.slice(1),
		});
		expect(foreign.status).toBe(404);
		await mail.db.prepare("DELETE FROM mailbox WHERE id LIKE 'many-%'").run();

		// A person who runs more workspaces than D1 binds to one query is offered every one of them,
		// each with its own mailboxes.
		const run = Array.from({ length: 101 }, (_, index) => `run-${index}-${crypto.randomUUID()}`);
		await mail.db.batch([
			mail.db
				.prepare(
					"INSERT INTO organization (id, name, slug, created_at) SELECT value, 'Run', value, 0 FROM json_each(?)",
				)
				.bind(JSON.stringify(run)),
			mail.db
				.prepare(
					"INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT 'member-' || value, value, ?, 'admin', 0 FROM json_each(?)",
				)
				.bind(owner.userId, JSON.stringify(run)),
			mail.db
				.prepare(
					"INSERT INTO mailbox (id, organization_id, name) SELECT 'box-' || value, value, 'Run' FROM json_each(?)",
				)
				.bind(JSON.stringify(run)),
		]);
		const offered = (await (
			await authOk("/oauth2/agent-setup-options", { oauth_query: firstSetupUrl.search.slice(1) })
		).json()) as { workspaces: { id: string; mailboxes: { id: string; name: string }[] }[] };
		for (const id of run) {
			expect(offered.workspaces.find((one) => one.id === id)?.mailboxes).toEqual([
				{ id: `box-${id}`, name: "Run" },
			]);
		}
		expect(
			offered.workspaces
				.find((one) => one.id === space.workspaceId)
				?.mailboxes.map((box) => box.id),
		).toEqual(expect.arrayContaining([space.signUps.id, space.billing.id]));
		await mail.db.batch([
			mail.db.prepare("DELETE FROM mailbox WHERE id LIKE 'box-run-%'"),
			mail.db.prepare("DELETE FROM organization WHERE id LIKE 'run-%'"),
		]);

		// Signed in, the owner chooses the agent's mailbox access and limits, then approves it.
		const again = await mail.fetch(authorize, { headers: owner.headers });
		expect(again.status).toBe(200);
		const setupUrl = new URL(((await again.json()) as { url: string }).url, origin);
		expect(setupUrl.pathname).toBe("/oauth/consent");
		const choice = await chooseAgent(space, setupUrl.search.slice(1));
		expect(choice.expiresAt).toBeGreaterThan(Date.now());
		expect(choice.expiresAt - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
		const pendingRow = await mail.db
			.prepare("SELECT expires_at AS expiresAt FROM verification WHERE identifier = ?")
			.bind(`mcp-agent-setup:${choice.setup.id}`)
			.first<{ expiresAt: number }>();
		expect(pendingRow?.expiresAt).toBe(choice.expiresAt);
		const continuation = await authOk("/oauth2/continue", {
			postLogin: true,
			oauth_query: choice.oauthQuery,
		});
		const consent = new URL(((await continuation.json()) as { url: string }).url, origin);
		expect(consent.pathname).toBe("/oauth/consent");
		expect(consent.searchParams.get("mail_agent")).toBe(choice.setup.id);
		const pending = await authOk("/oauth2/agent-setup", {
			oauth_query: consent.search.slice(1),
		});
		expect(await pending.json()).toMatchObject({
			setup: {
				name: "Claude mailbox agent",
				sendPerDay: 0,
				approvalRequired: true,
				mailboxes: [{ id: space.signUps.id, send: true }],
			},
		});
		const decision = await authOk("/oauth2/consent", {
			accept: true,
			oauth_query: consent.search.slice(1),
		});
		const callback = new URL(((await decision.json()) as { url: string }).url);
		expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);

		// Bad PKCE and redirect URI proofs are refused before the correct exchange succeeds.
		const code = callback.searchParams.get("code");
		const clientId = provider.client?.client_id;
		if (!code || !clientId) throw new Error("The callback did not carry a code");
		for (const wrong of [
			{ code_verifier: `wrong-${provider.verifier}`, redirect_uri: redirectUrl },
			{ code_verifier: provider.verifier, redirect_uri: "http://127.0.0.1:47199/other" },
		]) {
			const refused = await mail.fetch(`${origin}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code,
					client_id: clientId,
					resource: `${origin}/mcp`,
					...wrong,
				}),
			});
			expect(refused.status).toBeGreaterThanOrEqual(400);
		}
		await transport().finishAuth(callback.searchParams);
		const token = provider.savedTokens?.access_token;
		if (!token) throw new Error("An access token was not issued");
		expect(provider.savedTokens?.refresh_token).toBeTruthy();
		const tokenClaims = decodeJwt(token);
		expect(tokenClaims).toMatchObject({
			aud: `${origin}/mcp`,
			consent_id: expect.any(String),
			agent_member_id: choice.setup.memberId,
		});
		// Even a correctly signed request-internal credential is not a bearer credential when it
		// arrives from outside: without this refusal it would skip OAuth, DPoP and standing checks.
		const outsideInternal = await mail.fetch(
			`${origin}/api/mail/${space.slug}/${space.signUps.id}`,
			{
				headers: {
					authorization: `Bearer ${await internalCredential(
						choice.setup.memberId,
						String(tokenClaims.consent_id),
					)}`,
				},
			},
		);
		expect(outsideInternal.status).toBe(404);

		// The agent exists only after approval and can use exactly the mailbox it was given.
		await client.connect(transport());
		const listed = await client.callTool({ name: "list_mailboxes", arguments: {} });
		expect(listed.structuredContent).toMatchObject({
			mailboxes: [
				{
					id: space.signUps.id,
					name: space.signUps.name,
					maySend: true,
				},
			],
			sending: { perDay: 0, approval: "always" },
		});
		// Sending and address management use the verified agent even when the outer MCP request
		// also carries the owner's session cookie. The send is held by policy, and its stored
		// writer is the agent member, never the owner whose cookie came along.
		const policy = await auth("/agents/set-policy", {
			agentId: choice.setup.agentUserId,
			sendPerDay: 2,
			allowed: [],
			approval: "always",
			webhookHosts: ["hooks.example"],
		});
		expect(policy.status).toBe(200);
		const sentMail = await client.callTool({
			name: "send_email",
			arguments: {
				mailbox: space.signUps.name,
				to: ["outside@example.com"],
				subject: "OAuth agent send",
				text: "Sent through the OAuth credential.",
			},
		});
		expect(sentMail.isError).toBeFalsy();
		expect(sentMail.structuredContent).toMatchObject({ id: expect.any(String), state: "held" });
		const sentId = (sentMail.structuredContent as { id: string }).id;
		const mailboxRows = await mail.mailboxStorage(space.signUps.id);
		const [sentRow] = await mailboxRows.exec<{ sentBy: string | null }>(
			"SELECT sent_by AS sentBy FROM message WHERE id = ?",
			sentId,
		);
		expect(sentRow?.sentBy).toBe(choice.setup.memberId);

		const addressPolicy = await auth("/agents/set-address-policy", {
			agentId: choice.setup.agentUserId,
			maxLive: 2,
			maxDays: 3,
			domains: [space.domain],
		});
		expect(addressPolicy.status).toBe(200);
		const madeAddress = await client.callTool({
			name: "create_address",
			arguments: {
				mailbox: space.signUps.name,
				domain: space.domain,
				localPart: "oauth-agent",
				days: 1,
			},
		});
		expect(madeAddress.isError).toBeFalsy();
		expect(madeAddress.structuredContent).toMatchObject({
			id: expect.any(String),
			address: `oauth-agent@${space.domain}`,
		});
		const addressId = (madeAddress.structuredContent as { id: string }).id;
		const listedAddresses = await client.callTool({
			name: "list_addresses",
			arguments: { mailbox: space.signUps.name },
		});
		expect(listedAddresses.isError).toBeFalsy();
		expect(listedAddresses.structuredContent).toMatchObject({
			addresses: [{ id: addressId, address: `oauth-agent@${space.domain}` }],
			live: 1,
		});
		const endedAddress = await client.callTool({
			name: "end_address",
			arguments: { mailbox: space.signUps.name, addressId },
		});
		expect(endedAddress.isError).toBeFalsy();
		expect(endedAddress.structuredContent).toMatchObject({ ended: true });

		// OAuth is an MCP sign-in only: the REST agent API stays pasted-key-only in this change.
		const restWithOAuth = await mail.fetch(`${origin}/api/v1/mailboxes`, {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(restWithOAuth.status).toBe(401);
		const ungranted = await client.callTool({
			name: "search_email",
			arguments: { mailbox: space.billing.name },
		});
		expect(ungranted.isError).toBe(true);

		// A webhook made through OAuth names the exact consent as its credential lineage.
		const madeHook = await client.callTool({
			name: "create_webhook",
			arguments: {
				url: "https://hooks.example/oauth",
				events: ["message.received"],
				mailboxes: [space.signUps.address],
			},
		});
		expect(madeHook.isError).toBeFalsy();
		const hookId = (madeHook.structuredContent as { webhook: { id: string }; secret: string })
			.webhook.id;
		const hookRows = await mail.webhooksStorage(space.workspaceId);
		const [lineageRow] = await hookRows.exec<{ keyId: string }>(
			"SELECT agent_key_id AS keyId FROM webhook WHERE id = ?",
			hookId,
		);
		const lineage = lineageRow?.keyId;
		expect(lineage).toBe(`oauth:${tokenClaims.consent_id}`);
		await client.callTool({ name: "delete_webhook", arguments: { webhookId: hookId } });
		await client.close();

		const refreshToken = provider.savedTokens?.refresh_token;
		if (!refreshToken) throw new Error("A refresh token was not issued");
		const refreshed = await mail.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: clientId,
				resource: `${origin}/mcp`,
			}),
		});
		expect(refreshed.status).toBe(200);
		const rotated = (await refreshed.json()) as OAuthTokens;
		expect(decodeJwt(rotated.access_token)).toMatchObject({
			aud: `${origin}/mcp`,
			consent_id: expect.any(String),
			agent_member_id: choice.setup.memberId,
		});
		if (rotated.refresh_token) provider.saveTokens(rotated);

		// Pausing or deleting the agent is a 403; rotation fails closed too. Taking the OAuth grant
		// away sends the client to sign in again with a 401 challenge.
		expect((await auth("/agents/pause", { agentId: choice.setup.agentUserId })).status).toBe(200);
		expect((await mcpStatus(token)).status).toBe(403);
		const currentRefresh = provider.savedTokens?.refresh_token;
		if (!currentRefresh) throw new Error("The rotated refresh token was not kept");
		const pausedRefresh = await mail.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: currentRefresh,
				client_id: clientId,
				resource: `${origin}/mcp`,
			}),
		});
		expect(pausedRefresh.status).toBeGreaterThanOrEqual(400);
		expect((await auth("/agents/delete", { agentId: choice.setup.agentUserId })).status).toBe(200);
		expect((await mcpStatus(token)).status).toBe(403);
		// An admin can take a client's sign-in back from the agent's settings. A second approval
		// leaves the first agent deleted, as it must, and gives this check a live agent of its own.
		const secondVerifier = `verifier-${crypto.randomUUID()}`;
		const secondAuthorize = new URL(authorize.href);
		secondAuthorize.searchParams.set("state", crypto.randomUUID());
		secondAuthorize.searchParams.set("code_challenge", await pkceChallenge(secondVerifier));
		const secondStart = await mail.fetch(secondAuthorize, { headers: owner.headers });
		expect(secondStart.status).toBe(200);
		const secondSetupUrl = new URL(((await secondStart.json()) as { url: string }).url, origin);
		const secondChoice = await chooseAgent(space, secondSetupUrl.search.slice(1), "Revoked agent");
		const secondContinuation = await authOk("/oauth2/continue", {
			postLogin: true,
			oauth_query: secondChoice.oauthQuery,
		});
		const secondConsent = new URL(
			((await secondContinuation.json()) as { url: string }).url,
			origin,
		);
		const secondDecision = await authOk("/oauth2/consent", {
			accept: true,
			oauth_query: secondConsent.search.slice(1),
		});
		const secondCallback = new URL(((await secondDecision.json()) as { url: string }).url);
		const secondCode = secondCallback.searchParams.get("code");
		if (!secondCode) throw new Error("The second callback did not carry a code");
		const secondTokenAnswer = await mail.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code: secondCode,
				client_id: clientId,
				redirect_uri: redirectUrl,
				code_verifier: secondVerifier,
				resource: `${origin}/mcp`,
			}),
		});
		expect(secondTokenAnswer.status).toBe(200);
		const secondTokens = (await secondTokenAnswer.json()) as OAuthTokens;
		const secondClaims = decodeJwt(secondTokens.access_token);
		expect(secondClaims).toMatchObject({ agent_member_id: secondChoice.setup.memberId });

		const agentsAnswer = await mail.fetch(
			`${origin}/api/auth/agents/list?organizationId=${encodeURIComponent(space.workspaceId)}`,
			{ headers: owner.headers },
		);
		expect(agentsAnswer.status).toBe(200);
		const agents = (await agentsAnswer.json()) as {
			id: string;
			grants: { consentId: string; clientName: string | null; redirectUri: string | null }[];
		}[];
		const listedAgent = agents.find((agent) => agent.id === secondChoice.setup.agentUserId);
		expect(listedAgent?.grants).toMatchObject([
			{
				consentId: secondClaims.consent_id,
				clientName: "Mail integration test",
				redirectUri: redirectUrl,
			},
		]);
		const countTokens = async (table: "oauth_access_token" | "oauth_refresh_token") => {
			const row = await mail.db
				.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE client_id = ? AND reference_id = ?`)
				.bind(clientId, secondChoice.setup.memberId)
				.first<{ n: number }>();
			return row?.n ?? 0;
		};
		expect(await countTokens("oauth_refresh_token")).toBeGreaterThan(0);
		const revoked = await auth("/agents/revoke-oauth-grant", {
			agentId: secondChoice.setup.agentUserId,
			consentId: secondClaims.consent_id,
		});
		expect(revoked.status).toBe(200);
		expect(await countTokens("oauth_refresh_token")).toBe(0);
		const gone = await mcpStatus(secondTokens.access_token);
		expect(gone.status).toBe(401);
		expect(gone.headers.get("www-authenticate")).toContain("resource_metadata=");
		if (!secondTokens.refresh_token) throw new Error("The second grant had no refresh token");
		const refusedRefresh = await mail.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: secondTokens.refresh_token,
				client_id: clientId,
				resource: `${origin}/mcp`,
			}),
		});
		expect(refusedRefresh.status).toBeGreaterThanOrEqual(400);
		const logged = mail.logs.map((log) => log.message).join("\n");
		expect(logged).not.toContain(token);
		expect(logged).not.toContain(secondTokens.access_token);
		expect(logged).not.toContain(secondTokens.refresh_token ?? "no refresh token");
		expect(logged).not.toContain(code);
	}, 60_000);
});
