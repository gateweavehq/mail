const STORAGE_KEY = "gateweave.mail.pendingInvitation";
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredInvitation {
	id: string;
	expiresAt: number;
}

function storage(): Storage | undefined {
	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

/** The invitation id in a fragment, decoded and bounded like the server-side validator. */
export function invitationIdFromHash(hash: string): string | undefined {
	if (!hash.startsWith("#")) return undefined;
	try {
		const id = decodeURIComponent(hash.slice(1));
		return id.length > 0 && id.length <= 128 && !id.includes("/") ? id : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Keeps the browser's pending invitation while sign-in, a provider or email verification leaves
 * this page. localStorage, not sessionStorage, because an email link often opens a new tab.
 */
export function rememberPendingInvitation(id: string, now = Date.now()): void {
	const value: StoredInvitation = { id, expiresAt: now + LIFETIME_MS };
	storage()?.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function readPendingInvitation(now = Date.now()): string | undefined {
	const text = storage()?.getItem(STORAGE_KEY);
	if (!text) return undefined;
	try {
		const stored = JSON.parse(text) as StoredInvitation;
		if (typeof stored.id !== "string" || typeof stored.expiresAt !== "number") throw new Error();
		if (stored.expiresAt <= now) throw new Error();
		return stored.id;
	} catch {
		clearPendingInvitation();
		return undefined;
	}
}

export function clearPendingInvitation(): void {
	storage()?.removeItem(STORAGE_KEY);
}
