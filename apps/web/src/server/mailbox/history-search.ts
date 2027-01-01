import { foldedLetters } from "./search";
import { textOfHtml } from "./text";

/** What search reads of an imported message. */
export interface Seekable {
	subject: string | null;
	sender: string | null;
	recipient: string | null;
	cc?: string | null;
	bcc?: string | null;
	body: string | null;
	attachments?: { filename: string }[];
}

/** An imported body as it is read: HTML made text, anything else as it is. */
export async function bodyText(body: string): Promise<{ text: string; cut: boolean }> {
	if (!/<[a-z][a-z0-9:-]*(?:\s|\/?>)/i.test(body)) return { text: body, cut: false };
	return textOfHtml(body);
}

/** Text as imported history is searched: accents and case aside, and folded as the index is. */
function seekable(text: string): string {
	return foldedLetters(text.normalize("NFKD").replace(/\p{M}/gu, "")).toLowerCase();
}

/**
 * Whether an imported message has every word typed, each in its subject, sender, recipients,
 * attachments' names or text.
 */
export async function matches(message: Seekable, query: string): Promise<boolean> {
	const lacking = (sought: string[], values: (string | null | undefined)[]) => {
		const read = values.filter((value) => typeof value === "string").map(seekable);
		return sought.filter((word) => !read.some((value) => value.includes(word)));
	};
	const words = seekable(query).split(/\s+/).filter(Boolean);
	const left = lacking(words, [
		message.subject,
		message.sender,
		message.recipient,
		message.cc,
		message.bcc,
		...(message.attachments ?? []).map((file) => file.filename),
	]);
	// The body last: making HTML text costs the most.
	if (left.length === 0) return true;
	if (!message.body) return false;
	return lacking(left, [(await bodyText(message.body)).text]).length === 0;
}
