import type { Database } from "../db";
import { clearTrouble, MAIL_SEND, noteTrouble } from "../jobs";
import type { Mailer } from "./mailer";

/**
 * Notes for /health/jobs that Email Service refused account mail, as for the sender's domain or the
 * daily limit, until a mail leaves again. The page a person sees stays the same either way, so
 * nothing else would say it. A refusal of one recipient is that address's, not the server's.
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
				if (db && !said.includes("E_RECIPIENT")) await noteTrouble(db, MAIL_SEND, "send");
				throw error;
			}
			if (db) await clearTrouble(db, MAIL_SEND, "send");
		},
	};
}
