import * as v from "valibot";
import { ZOD_EMAIL } from "../../lib/zod-words";

/** One message to one person. Both bodies are sent: some mail clients show only text. */
export interface Email {
	to: string;
	subject: string;
	text: string;
	html: string;
	/**
	 * A notice to the address's own account or workspace (a changed password, a deleted account,
	 * an owner's alert): nobody else can have it sent, so it is counted apart from the mail anyone
	 * can ask for, and over its limit the send throws, so a claim on it is given back.
	 */
	notice?: true;
	/** A password reset, which has an allowance of its own. */
	reset?: true;
}

export interface Mailer {
	send(email: Email): Promise<void>;
}

/**
 * An address as zod 4.6.7's email() read it, kept when Mail moved to Valibot (AGT-391): Valibot's own
 * email() takes other addresses, and a sender it refused would turn email off.
 */
const address = v.pipe(v.string(), v.regex(ZOD_EMAIL));

/**
 * Reads a sender written as `Name <address>` or as a bare address. Undefined when it is neither,
 * so a typo turns email off instead of failing every send.
 */
export function parseSender(value: string): string | EmailAddress | undefined {
	const named = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(value);
	const email = (named ? named[2] : value)?.trim() ?? "";
	if (!v.safeParse(address, email).success) return undefined;
	const name = named?.[1]?.replace(/^"|"$/g, "").trim();
	return name ? { name, email } : email;
}

/**
 * Sends through a Cloudflare Email Service binding. Email is optional for self-hosters, so
 * without a binding or a sender this returns undefined and Mail runs with email off.
 */
export function createMailer(
	binding: SendEmail | undefined,
	from: string | undefined,
): Mailer | undefined {
	if (!binding || !from) return undefined;
	const sender = parseSender(from);
	if (!sender) {
		console.error("email: EMAIL_FROM is not an email address, so email is off");
		return undefined;
	}
	return {
		async send({ to, subject, text, html }) {
			try {
				await binding.send({ from: sender, to, subject, text, html });
			} catch (error) {
				// Many sends run in the background, where nothing else says why. Only the code,
				// since Workers Logs keeps this and a message can hold the address.
				console.error("email: a message was not sent", { code: codeOf(error) });
				throw error;
			}
		},
	};
}

/** What Email Service says went wrong, such as `E_RECIPIENT_SUPPRESSED`. */
function codeOf(error: unknown): string {
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	return typeof code === "string" ? code : "unknown";
}
