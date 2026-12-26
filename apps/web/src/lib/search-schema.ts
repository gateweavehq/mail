import * as v from "valibot";

/**
 * Pieces of a page's address. A part that is not what it should be is dropped, never refused, as
 * zod's `.optional().catch(undefined)` did, so a hand-edited link still opens the page.
 */
export const optionalOrDropped = <T extends v.GenericSchema>(schema: T) =>
	v.fallback(v.optional(schema), undefined);

/** zod's `.int()`: a whole number that a double holds exactly, which rules out Infinity and NaN. */
export const wholeNumber = () => v.pipe(v.number(), v.safeInteger());
