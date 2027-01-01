// What the Import page lets through. No server code.

import type { HISTORY_LIMITS, LiveHistory, Projection } from "./agentic-inbox";

/** The choice that leaves an address of the archive out, so that the others can go in. */
export const SKIP = "skip";

export const LIMIT_WORDS: Record<keyof typeof HISTORY_LIMITS, string> = {
	bytes: "8 MiB",
	messages: "500 messages",
	folders: "500 folders",
	attachments: "1,000 files",
};

export interface PlanRow {
	target: string;
	projection: Projection | null;
	/** What the target holds now: null for nothing, undefined while unknown or unreadable. */
	live: LiveHistory | null | undefined;
	replace: boolean;
}

export function readiness(row: PlanRow, repeated: Set<string>): { ok: boolean; words: string } {
	if (row.target === SKIP) return { ok: true, words: "This address isn't imported." };
	if (!row.target) return { ok: false, words: "Choose a mailbox." };
	if (repeated.has(row.target))
		return { ok: false, words: "Another address goes to this mailbox too." };
	const projection = row.projection;
	if (!projection || row.live === undefined) return { ok: false, words: "Checking…" };
	if (!projection.ok) {
		const over = projection.over.map((key) => LIMIT_WORDS[key]).join(", ");
		return {
			ok: false,
			words: `Over the limit of ${over}. Choose "Don't import this address" to bring in the others, or ask the operator of this server about a larger import.`,
		};
	}
	if (row.live && row.live.sha256 !== projection.sha256 && !row.replace)
		return {
			ok: false,
			words: "This mailbox holds another imported history. Tick the box to replace it.",
		};
	return { ok: true, words: "" };
}

/** Each row's state, and whether there is something to import and nothing in its way. */
export function planState(rows: PlanRow[]) {
	const chosen = rows.map((row) => row.target).filter((target) => target && target !== SKIP);
	const repeated = new Set(chosen.filter((id, index) => chosen.indexOf(id) !== index));
	const ready = rows.map((row) => readiness(row, repeated));
	return {
		ready,
		canImport: chosen.length > 0 && ready.every((state) => state.ok),
		/** How many addresses are to be imported. */
		wanted: rows.filter((row) => row.target !== SKIP).length,
	};
}
