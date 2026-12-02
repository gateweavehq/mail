const STORAGE_KEY = "gateweave.mail.pendingInvitation";
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredInvitation {
	expiresAt: number;
	updatedAt: number;
	flow?: string;
}

type StoredInvitations = Record<string, StoredInvitation>;

function storage(): Storage | undefined {
	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

function validInvitationId(id: unknown): id is string {
	return typeof id === "string" && id.length > 0 && id.length <= 128 && !id.includes("/");
}

/** The invitation id in a fragment, decoded and bounded like the server-side validator. */
export function invitationIdFromHash(hash: string): string | undefined {
	if (!hash.startsWith("#")) return undefined;
	try {
		const id = decodeURIComponent(hash.slice(1));
		return validInvitationId(id) ? id : undefined;
	} catch {
		return undefined;
	}
}

export type InvitationLinkState =
	| { kind: "malformed" }
	| { kind: "missing" }
	| { kind: "invitation"; invitationId: string; fromHash?: string };

/** The invitation a fragment-only link asks the page to open, with legacy storage as fallback. */
export function invitationForPage(hash: string, stored: string | undefined): InvitationLinkState {
	const fromHash = invitationIdFromHash(hash);
	if (hash.length > 1 && !fromHash) return { kind: "malformed" };
	const invitationId = fromHash ?? stored;
	return invitationId ? { kind: "invitation", invitationId, fromHash } : { kind: "missing" };
}

function clearAllIn(store: Storage | undefined): void {
	try {
		store?.removeItem(STORAGE_KEY);
	} catch {
		// A browser that refuses storage has nothing to clear.
	}
}

function readEntries(store: Storage | undefined, now: number): StoredInvitations {
	if (!store) return {};
	let text: string | null = null;
	try {
		text = store.getItem(STORAGE_KEY);
	} catch {
		return {};
	}
	if (!text) return {};
	try {
		const parsed = JSON.parse(text) as {
			id?: unknown;
			expiresAt?: unknown;
			invitations?: unknown;
		};
		const entries: StoredInvitations = {};
		// The first fragment links wrote one flat entry. Keep it until its own flow finishes.
		if (validInvitationId(parsed.id) && typeof parsed.expiresAt === "number") {
			entries[parsed.id] = { expiresAt: parsed.expiresAt, updatedAt: 0 };
		} else {
			if (!parsed.invitations || typeof parsed.invitations !== "object") throw new Error();
			for (const [id, value] of Object.entries(parsed.invitations)) {
				if (!validInvitationId(id) || !value || typeof value !== "object") continue;
				const stored = value as Partial<StoredInvitation>;
				if (typeof stored.expiresAt !== "number" || typeof stored.updatedAt !== "number") continue;
				entries[id] = {
					expiresAt: stored.expiresAt,
					updatedAt: stored.updatedAt,
					...(typeof stored.flow === "string" && { flow: stored.flow }),
				};
			}
		}
		return Object.fromEntries(
			Object.entries(entries).filter(([, stored]) => stored.expiresAt > now),
		);
	} catch {
		clearAllIn(store);
		return {};
	}
}

function writeEntries(store: Storage, entries: StoredInvitations): void {
	if (Object.keys(entries).length === 0) {
		store.removeItem(STORAGE_KEY);
		return;
	}
	store.setItem(STORAGE_KEY, JSON.stringify({ invitations: entries }));
}

/** Names one authentication round trip without putting the invitation id in a URL. */
export function newInvitationFlow(): string {
	try {
		return crypto.randomUUID();
	} catch {
		// The name only binds a return to browser storage; it is not a secret.
		return `flow-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	}
}

/**
 * Keeps one browser handoff per invitation while sign-in, a social provider or email verification
 * leaves this page. localStorage, not sessionStorage, because an email link often opens a new tab.
 * Returns the flow return links must use, or false when storage is unavailable.
 */
export function rememberPendingInvitation(
	id: string,
	flow: string,
	now = Date.now(),
): string | false {
	const store = storage();
	if (!store) return false;
	try {
		const entries = readEntries(store, now);
		const keptFlow = entries[id]?.flow ?? flow;
		entries[id] = { expiresAt: now + LIFETIME_MS, updatedAt: now, flow: keptFlow };
		writeEntries(store, entries);
		return keptFlow;
	} catch {
		return false;
	}
}

export type PendingInvitation = { invitationId: string; flow?: string };

function asPending([invitationId, stored]: [string, StoredInvitation]): PendingInvitation {
	return { invitationId, ...(stored.flow && { flow: stored.flow }) };
}

/** The handoff a sign-in or verification return names, never the invitation's bearer id. */
export function readPendingInvitationForFlow(
	flow: string,
	now = Date.now(),
): PendingInvitation | undefined {
	const found = Object.entries(readEntries(storage(), now)).find(
		([, stored]) => stored.flow === flow,
	);
	return found && asPending(found);
}

/** The most recently opened live handoff, for a return that lost its flow binding. */
export function readPendingInvitation(now = Date.now()): PendingInvitation | undefined {
	const found = Object.entries(readEntries(storage(), now)).sort(
		([a, first], [b, second]) => second.updatedAt - first.updatedAt || a.localeCompare(b),
	)[0];
	return found && asPending(found);
}

/** Clears only the invitation whose flow finished. */
export function clearPendingInvitation(id: string, now = Date.now()): void {
	const store = storage();
	if (!store) return;
	try {
		const entries = readEntries(store, now);
		delete entries[id];
		writeEntries(store, entries);
	} catch {
		// A browser that refuses storage has nothing to clear.
	}
}

/** Ordinary sign-out drops every bearer handoff left on a shared device. */
export function clearPendingInvitations(): void {
	clearAllIn(storage());
}
