/**
 * What is typed in the composer, kept in this browser tab (sessionStorage) until it is sent, closed
 * or the person signs out. A page reloaded during a release, or after a send whose answer was lost,
 * then opens the same message again under the same draft id, so it still goes once. Files are not
 * kept: the composer names the ones to add again.
 */

const PREFIX = "mail:draft:";

export interface KeptDraft {
	draftId: string;
	from: string;
	to: string;
	cc: string;
	subject: string;
	text: string;
	/** The names of the files it carried. */
	files: string[];
	/** Sent with no answer: it may have gone, and it can't be changed until Send again says. */
	locked: boolean;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const tabStore = (): Store | undefined => {
	try {
		return globalThis.sessionStorage;
	} catch {
		return undefined;
	}
};

export const draftKey = (workspace: string, mailbox: string, replyTo: string | null) =>
	`${PREFIX}${workspace}:${mailbox}:${replyTo ?? "new"}`;

export function readKeptDraft(
	key: string,
	store: Store | undefined = tabStore(),
): KeptDraft | null {
	try {
		const raw = store?.getItem(key);
		if (!raw) return null;
		const value = JSON.parse(raw) as Partial<KeptDraft>;
		if (typeof value.draftId !== "string" || typeof value.text !== "string") return null;
		return {
			draftId: value.draftId,
			from: String(value.from ?? ""),
			to: String(value.to ?? ""),
			cc: String(value.cc ?? ""),
			subject: String(value.subject ?? ""),
			text: value.text,
			files: Array.isArray(value.files) ? value.files.map(String) : [],
			locked: value.locked === true,
		};
	} catch {
		return null;
	}
}

export function keepDraft(
	key: string,
	draft: KeptDraft,
	store: Store | undefined = tabStore(),
): void {
	try {
		store?.setItem(key, JSON.stringify(draft));
	} catch {
		// A full or refused store keeps nothing; the page still works.
	}
}

export function dropKeptDraft(key: string, store: Store | undefined = tabStore()): void {
	try {
		store?.removeItem(key);
	} catch {
		// Nothing was kept.
	}
}

/** At sign-out nothing typed stays behind in the tab. */
export function dropAllKeptDrafts(
	store: (Store & Pick<Storage, "key" | "length">) | undefined = tabStore() as Storage | undefined,
): void {
	try {
		if (!store) return;
		const keys: string[] = [];
		for (let index = 0; index < store.length; index++) {
			const key = store.key(index);
			if (key?.startsWith(PREFIX)) keys.push(key);
		}
		for (const key of keys) store.removeItem(key);
	} catch {
		// Nothing to drop.
	}
}
