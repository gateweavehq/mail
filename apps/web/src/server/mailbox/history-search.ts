import { foldedLetters } from "./search";

/** What search reads of an imported message. */
export interface Seekable {
	subject: string | null;
	sender: string | null;
	recipient: string | null;
	body: string | null;
}

/** Text as imported history is searched: accents and case aside, and folded as the index is. */
function seekable(text: string): string {
	return foldedLetters(text.normalize("NFKD").replace(/\p{M}/gu, "")).toLowerCase();
}

/** Whether an imported message has what was typed, in its subject, sender, recipient or text. */
export function matches(message: Seekable, query: string): boolean {
	const sought = seekable(query);
	return [message.subject, message.sender, message.recipient, message.body].some(
		(value) => value !== null && value !== undefined && seekable(value).includes(sought),
	);
}
