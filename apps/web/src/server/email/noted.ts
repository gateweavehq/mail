import type { Database } from "../db";
import { ACCOUNT_MAIL_REFUSED, clearTrouble, MAIL_SEND, noteTrouble } from "../jobs";
import type { Mailer } from "./mailer";

/**
 * Notes for /health/jobs that Email Service refused account mail, as for the sender's domain or the
 * daily limit, until a mail leaves again. The page a person sees stays the same either way, so
 * nothing else would say it. A refusal of one recipient is that address's, not the server's: it is
 * noted under a name of its own, without the address.
 */
export function noted(
	mailer: Mailer | undefined,
	database: () => Database | null,
): Mailer | undefined {
	if (!mailer) return undefined;
	return {
		async send(email) {
			const db = database();
			try {
				await mailer.send(email);
			} catch (error) {
				const said = error instanceof Error ? `${Reflect.get(error, "code")} ${error.message}` : "";
				// One address refused is not the server's trouble, but someone locked out waits for it.
				if (db) {
					if (said.includes("E_RECIPIENT")) await noteTrouble(db, ACCOUNT_MAIL_REFUSED, "send");
					else await noteTrouble(db, MAIL_SEND, "send");
				}
				throw error;
			}
			if (db) await clearTrouble(db, MAIL_SEND, "send");
		},
	};
}
