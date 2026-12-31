import type { ReceivesWith } from "./providers";

/**
 * What becomes of mail to addresses that are gone, to end a sentence that starts "mail to them …",
 * from how their domains receive. Cloudflare refuses it. Resend takes every address on a domain, so
 * Mail can only leave it out, and the sender hears nothing. Null is a domain this workspace has not
 * proved: whoever holds it decides what happens there.
 */
export function goneMail(receivesWith: readonly (ReceivesWith | null)[]): string {
	if (receivesWith.includes(null)) return "no longer reaches this workspace";
	const resend = receivesWith.filter((way) => way === "resend").length;
	if (resend === 0) return "is refused from then on";
	if (resend === receivesWith.length) {
		return "is no longer kept from then on, and the sender is not told";
	}
	return "is refused from then on, or, on a domain that receives with Resend, is no longer kept, and the sender is not told";
}
