/** What an expired key is told. */
export const AGENT_KEY_EXPIRED = "That agent key expired.";
/** What a codes-only key is told by every other operation. */
export const CODES_ONLY = "This agent key is limited to verification codes.";

/** What a key may do, and the recipient addresses a codes-only key is bound to. */
export interface KeyGrantInfo {
	scope: "full" | "codes";
	recipients: string[] | null;
}

/** Whether this key may run an operation; codes-only keys have exactly one. */
export function keyAllows(grant: KeyGrantInfo, operation: string): boolean {
	return grant.scope !== "codes" || operation === "get_verification_code";
}
