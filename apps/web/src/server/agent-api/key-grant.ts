/** What an expired key is told. */
export const AGENT_KEY_EXPIRED = "That agent key expired.";
/** What a codes-only key is told by every other operation. */
export const CODES_ONLY = "This agent key is limited to verification codes.";
export const DRAFT_REPLIES_ONLY =
	"This agent key can only read incoming messages and suggest replies in its mailbox.";

/** What a key may do, and the recipient addresses a codes-only key is bound to. */
export type KeyGrantInfo =
	| { scope: "full" | "codes"; recipients: string[] | null }
	| { scope: "draft-replies"; recipients: null; mailboxId: string };

/** Whether this key may run an operation; codes-only keys have exactly one. */
export function keyRefusal(grant: KeyGrantInfo, operation: string): string | null {
	if (grant.scope === "codes" && operation !== "get_verification_code") return CODES_ONLY;
	if (grant.scope === "draft-replies" && operation !== "read_email" && operation !== "reply") {
		return DRAFT_REPLIES_ONLY;
	}
	return null;
}
