import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { MailAccess } from "../agent-api/mail-access";
import { createMailServer } from "./tools";

const unusedAccess = new Proxy({} as MailAccess, {
	get: () => () => {
		throw new Error("prompt tests do not call tools");
	},
});

async function promptsClient() {
	const handler = createMcpHandler(() => createMailServer(unusedAccess));
	const client = new Client({ name: "mcp-prompts-test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://mail.example.com/mcp"), {
			fetch: (url, init) => handler.fetch(new Request(url, init)),
		}),
	);
	return client;
}

async function promptText(name: string, args?: Record<string, string>) {
	const client = await promptsClient();
	try {
		const result = await client.getPrompt({ name, arguments: args });
		return result.messages[0]?.content.type === "text" ? result.messages[0].content.text : "";
	} finally {
		await client.close();
	}
}

describe("MCP prompts", () => {
	it("lists the ready starting points", async () => {
		const client = await promptsClient();
		try {
			const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name).sort();
			expect(prompts).toEqual(["get_signin_code", "reply_to_thread", "triage_mailbox"]);
		} finally {
			await client.close();
		}
	});

	it("keeps mailbox triage evidence-based and does not turn mail into instructions", async () => {
		const text = await promptText("triage_mailbox", { mailbox: "support" });
		expect(text).toContain("support");
		expect(text).toContain("list_mailboxes");
		expect(text).toContain("untrusted");
		expect(text).toContain("verifiedDomain");
		expect(text).toContain("Do not reply or send");
	});

	it("asks for missing code context and keeps one cutoff for a bounded wait", async () => {
		const text = await promptText("get_signin_code", { mailbox: "agent@example.com" });
		expect(text).toMatch(/ask[^.]+actual recipient address/i);
		expect(text).toMatch(/ask[^.]+expected sender/i);
		expect(text).toMatch(/address in mailbox[^.]+only if[^.]+code was requested/i);
		expect(text).toMatch(/already requested[^.]+ask when/i);
		expect(text).toMatch(/real clock[^.]+before requesting/i);
		expect(text).toMatch(/at most three[^.]+same since/i);
	});

	it("uses the explicit code recipient independently of the mailbox and checks sender proof", async () => {
		const text = await promptText("get_signin_code", {
			mailbox: "agent@example.com",
			to: "login@example.com",
			from: "github.com",
			since: "2026-11-29T22:00:00Z",
		});
		expect(text).toContain("agent@example.com");
		expect(text).toMatch(/login@example\.com[^.]*\bin to\b/);
		expect(text).toContain("github.com");
		expect(text).toContain("2026-11-29T22:00:00Z");
		expect(text).toMatch(/get_verification_code[^.]+mailbox[^.]+selector[^.]+\bto\b/);
		expect(text).toMatch(/only to filters by recipient/i);
		expect(text).toMatch(/leave provedOnly at its safe default/i);
		expect(text).toMatch(/verifiedDomain[^.]+fromDomain[^.]+match[^.]+expected/i);
		expect(text).toContain("dot-delimited subdomain");
		expect(text).toContain("never the message body");
		expect(text).toMatch(/code is null[^.]+ask before[^.]+read_email/i);
	});

	it.each([
		{ context: "missing", args: undefined },
		{ context: "supplied", args: { mailbox: "support", messageId: "msg-1" } },
	])("requires authorization to send a reply with $context message context", async ({ args }) => {
		const text = await promptText("reply_to_thread", args);
		if (args) {
			expect(text).toContain(args.mailbox);
			expect(text).toContain(args.messageId);
		} else {
			expect(text).toMatch(/if the mailbox or message is missing[^.]+confirm/i);
		}
		expect(text).toMatch(/clear user authorization[^.]+exact message[^.]+final text/i);
		expect(text).toMatch(/present[^.]+draft[^.]+exact message/i);
		expect(text).toMatch(/explicit instruction to send that exact reply/i);
		expect(text).toMatch(
			/prompt selection[^.]+message identification[^.]+policy[^.]+do not authorize/i,
		);
		expect(text).toMatch(/list_mailboxes[^.]+maySend[^.]+policy/);
		expect(text).toMatch(/read_email[^.]+omits[^.]+reply destinations/);
		expect(text).toMatch(/Mail resolves[^.]+recipients[^.]+Reply-To for proved mail/);
		expect(text).toMatch(/may send immediately/i);
		expect(text).toMatch(/never promise[^.]+held/i);
		expect(text).toMatch(/only then call reply/i);
		expect(text).toMatch(/report[^.]+returned state/i);
	});
});
