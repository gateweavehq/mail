// The words zod 4.6.7 refused with, where someone reads them: the account and backup checks moved to
// Valibot (AGT-391), and what a client or a backup is told stays word for word as it was.
// account-parity.test.ts holds zod's recorded answers.

/** What a value is, as zod names it after "received" (core/util.js parsedType, locales/en.js). */
export function receivedType(input: unknown): string {
	if (typeof input === "number") {
		if (Number.isNaN(input)) return "NaN";
		return Number.isFinite(input) ? "number" : String(input);
	}
	if (typeof input !== "object") return typeof input;
	if (input === null) return "null";
	if (Array.isArray(input)) return "array";
	const made = Object.getPrototypeOf(input) !== Object.prototype && "constructor" in input;
	return made && input.constructor ? (input.constructor as { name: string }).name : "object";
}

/** zod's refusal of a value of the wrong type. */
export const expectedType =
	(type: string) =>
	({ input }: { input: unknown }) =>
		`Invalid input: expected ${type}, received ${receivedType(input)}`;

/** zod's refusal of text or a list that is too long; text counts code points. */
export const tooBig = (limit: number, unit: "characters" | "items") =>
	`Too big: expected ${unit === "characters" ? "string" : "array"} to have <=${limit} ${unit}`;

/** zod's refusal of text or a list that is too short. */
export const tooSmall = (limit: number, unit: "characters" | "items") =>
	`Too small: expected ${unit === "characters" ? "string" : "array"} to have >=${limit} ${unit}`;

/** zod's refusal of keys a strict object does not know, each quoted as zod quotes it. */
export const unrecognizedKeys = (keys: string[]) =>
	`Unrecognized key${keys.length > 1 ? "s" : ""}: ${keys.map((key) => `"${key}"`).join(", ")}`;

/** zod's refusal of text that does not match a pattern. */
export const notMatching = (pattern: RegExp) => `Invalid string: must match pattern ${pattern}`;

/** The text zod's `parse` threw with: its issues as indented JSON. */
export function zodErrorMessage(issues: object[]): string {
	return JSON.stringify(issues, null, 2);
}
