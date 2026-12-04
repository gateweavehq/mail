import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentKeyInfo } from "#/lib/agents";
import { AgentKeyDetails } from "./agents-settings";

const key: AgentKeyInfo = {
	id: "key",
	start: "gwm_start",
	createdAt: 1,
	lastUsedAt: null,
	expiresAt: Date.now() + 60_000,
	scope: "codes",
	recipients: ["person@example.com"],
};

describe("agent key details", () => {
	it("shows expiry, scope, recipients and last use beside one another", () => {
		const html = renderToStaticMarkup(createElement(AgentKeyDetails, { keyItem: key }));
		expect(html).toContain("Expires");
		expect(html).toContain("Codes only for person@example.com");
	});

	it("labels a mailbox-pinned key as draft replies only", () => {
		const keyItem: AgentKeyInfo = {
			...key,
			scope: "draft-replies",
			recipients: null,
			mailboxId: "box",
		};
		const html = renderToStaticMarkup(createElement(AgentKeyDetails, { keyItem }));
		expect(html).toContain("Draft replies only");
		expect(html).not.toContain("Full access");
	});
});
