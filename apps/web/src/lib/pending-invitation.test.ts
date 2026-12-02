import { afterEach, describe, expect, it, vi } from "vitest";
import { invitationLink } from "./invitation-link";
import {
	clearPendingInvitation,
	clearPendingInvitations,
	invitationForPage,
	invitationIdFromHash,
	readPendingInvitation,
	readPendingInvitationForFlow,
	rememberPendingInvitation,
} from "./pending-invitation";

const STORAGE_KEY = "gateweave.mail.pendingInvitation";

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

describe("invitationForPage", () => {
	it("uses a valid fragment before the stored handoff", () => {
		expect(invitationForPage("#fresh", "stored")).toEqual({
			kind: "invitation",
			invitationId: "fresh",
			fromHash: "fresh",
		});
	});

	it("uses the stored handoff only when there is no fragment", () => {
		expect(invitationForPage("", "stored")).toEqual({
			kind: "invitation",
			invitationId: "stored",
			fromHash: undefined,
		});
	});

	it("treats a malformed fragment as missing rather than falling back to storage", () => {
		expect(invitationForPage("#a/b", "stored")).toEqual({ kind: "malformed" });
	});
});

describe("pending invitation storage", () => {
	it("keeps, reads and clears the browser handoff", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", "flow-1", 1_000);
		expect(readPendingInvitation(1_001)).toEqual({ invitationId: "invitation-1", flow: "flow-1" });
		clearPendingInvitation("invitation-1", 1_001);
		expect(readPendingInvitation(1_001)).toBeUndefined();
	});

	it("keeps one handoff per invitation and clears only the matching one", () => {
		const values = stubStorage();
		rememberPendingInvitation("invitation-1", "flow-1", 1_000);
		rememberPendingInvitation("invitation-2", "flow-2", 2_000);

		expect(readPendingInvitation(2_001)).toEqual({ invitationId: "invitation-2", flow: "flow-2" });
		clearPendingInvitation("invitation-2", 2_001);
		expect(readPendingInvitation(2_001)).toEqual({ invitationId: "invitation-1", flow: "flow-1" });
		expect(values.get(STORAGE_KEY)).toContain("invitation-1");
		expect(values.get(STORAGE_KEY)).not.toContain("invitation-2");
	});

	it("keeps the flow already in flight when the same invitation opens again", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", "flow-1", 1_000);
		expect(rememberPendingInvitation("invitation-1", "flow-2", 2_000)).toBe("flow-1");

		expect(readPendingInvitationForFlow("flow-1", 2_001)).toEqual({
			invitationId: "invitation-1",
			flow: "flow-1",
		});
		expect(readPendingInvitationForFlow("flow-2", 2_001)).toBeUndefined();
	});

	it("finds exactly the invitation a sign-in or verification return names", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", "flow-1", 1_000);
		rememberPendingInvitation("invitation-2", "flow-2", 2_000);

		expect(readPendingInvitationForFlow("flow-1", 2_001)).toEqual({
			invitationId: "invitation-1",
			flow: "flow-1",
		});
		expect(readPendingInvitationForFlow("missing-flow", 2_001)).toBeUndefined();
	});

	it("drops malformed entries without dropping a valid one", () => {
		const values = stubStorage();
		values.set(
			STORAGE_KEY,
			JSON.stringify({
				invitations: {
					"bad/id": { expiresAt: 9_000, updatedAt: 3_000, flow: "bad-flow" },
					"missing-fields": { updatedAt: 4_000, flow: "bad-flow" },
					"string-expiry": { expiresAt: "9000", updatedAt: 5_000, flow: "bad-flow" },
					"valid-invitation": { expiresAt: 9_000, updatedAt: 2_000, flow: "valid-flow" },
				},
			}),
		);

		expect(readPendingInvitation(5_000)).toEqual({
			invitationId: "valid-invitation",
			flow: "valid-flow",
		});
	});

	it("reads a handoff written in the original single-entry shape", () => {
		const values = stubStorage();
		values.set(STORAGE_KEY, JSON.stringify({ id: "legacy-invitation", expiresAt: 2_000 }));
		expect(readPendingInvitation(1_000)).toEqual({ invitationId: "legacy-invitation" });
	});

	it("clears every handoff on an ordinary sign-out", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", "flow-1", 1_000);
		rememberPendingInvitation("invitation-2", "flow-2", 2_000);
		clearPendingInvitations();
		expect(readPendingInvitation(2_001)).toBeUndefined();
	});

	it("does not throw when the browser refuses to keep the handoff", () => {
		vi.stubGlobal("window", {
			localStorage: {
				setItem: () => {
					throw new Error("full");
				},
				getItem: () => {
					throw new Error("blocked");
				},
				removeItem: () => {
					throw new Error("blocked");
				},
			},
		});
		expect(rememberPendingInvitation("invitation-1", "flow-1", 1_000)).toBe(false);
		expect(readPendingInvitation(1_001)).toBeUndefined();
		expect(() => clearPendingInvitation("invitation-1")).not.toThrow();
		expect(() => clearPendingInvitations()).not.toThrow();
	});

	it("returns false when even reading the storage object throws", () => {
		const blocked = Object.defineProperty({}, "localStorage", {
			get() {
				throw new Error("blocked");
			},
		});
		vi.stubGlobal("window", blocked);
		expect(rememberPendingInvitation("invitation-1", "flow-1", 1_000)).toBe(false);
	});

	it("expires a stale handoff", () => {
		stubStorage();
		rememberPendingInvitation("invitation-1", "flow-1", 1_000);
		expect(readPendingInvitation(1_000 + 8 * 24 * 60 * 60 * 1000)).toBeUndefined();
	});
});
