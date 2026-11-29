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

	it("makes verification-code handling check sender proof and avoid the message body", async () => {
		const text = await promptText("get_signin_code", {
			mailbox: "agent",
			from: "github.com",
			since: "2026-11-29T22:00:00Z",
		});
		expect(text).toContain("github.com");
		expect(text).toContain("2026-11-29T22:00:00Z");
		expect(text).toContain("provedOnly");
		expect(text).toContain("verifiedDomain");
		expect(text).toContain("never the message body");
	});

	it("makes replies deliberate and policy-aware", async () => {
		const text = await promptText("reply_to_thread", { mailbox: "support", messageId: "msg-1" });
		expect(text).toContain("msg-1");
		expect(text).toContain("read_email");
		expect(text).toContain("list_mailboxes");
		expect(text).toContain("confirmed messageId");
	});
});
