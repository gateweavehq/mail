import { afterEach, describe, expect, it, vi } from "vitest";
import { invitationLink } from "./invitation-link";
import {
	clearPendingInvitation,
	invitationIdFromHash,
	readPendingInvitation,
	rememberPendingInvitation,
} from "./pending-invitation";

function stubStorage() {
	const values = new Map<string, string>();
	vi.stubGlobal("window", {
		localStorage: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
		},
	});
	return values;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("invitationLink", () => {
	it("keeps the bearer id in the fragment", () => {
		expect(invitationLink("https://mail.example", "invite id")).toBe(
			"https://mail.example/invite#invite%20id",
		);
	});
});

describe("invitationIdFromHash", () => {
	it("reads a bounded id and refuses a missing or path-shaped one", () => {
		expect(invitationIdFromHash("#abc%20123")).toBe("abc 123");
		expect(invitationIdFromHash("")).toBeUndefined();
		expect(invitationIdFromHash("#")).toBeUndefined();
		expect(invitationIdFromHash("#a/b")).toBeUndefined();
	});
});

describe("pending invitation storage", () => {
	it("keeps, reads and clears the browser handoff", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", 1_000);
		expect(readPendingInvitation(1_001)).toBe("invitation-1");
		clearPendingInvitation();
		expect(readPendingInvitation(1_001)).toBeUndefined();
	});

	it("expires a stale handoff", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", 1_000);
		expect(readPendingInvitation(1_000 + 8 * 24 * 60 * 60 * 1000)).toBeUndefined();
	});
});
