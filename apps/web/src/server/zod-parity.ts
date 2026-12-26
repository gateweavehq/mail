import * as v from "valibot";
import { optionalOrDropped } from "../lib/search-schema";

// Valibot pieces that answer as zod 4.6.7 did, for the schemas moved from it (AGT-391). Each is
// held to zod's recorded answers by payload-parity.test.ts and provider-parity.test.ts.

/**
 * zod's `object`, which refuses an array. Valibot's takes an array as an object of its keys.
 * `message` words both refusals, as zod words them with one message.
 */
export function zodObject<T extends v.ObjectEntries>(
	entries: T,
	message?: (issue: v.BaseIssue<unknown>) => string,
) {
	return v.pipe(
		// Typed as the object's input, which better-auth gives the page as the endpoint's body.
		v.custom<v.InferInput<v.ObjectSchema<T, undefined>>>((input) => !Array.isArray(input), message),
		v.object(entries, message),
	);
}

/**
 * zod's `.nullish().catch(null)`: null or undefined stay, anything else the schema refuses is null,
 * and an absent key stays absent. A fallback around the nullish would fill in an absent key.
 */
export function orNull<T extends v.GenericSchema>(schema: T) {
	return v.nullish(v.fallback(schema, null));
}

/**
 * zod's `isPlainObject`, which its `record` asks: an object made by `{}` or `Object.create(null)`.
 * Valibot's `record` takes any object, so an array, a date or a class instance would get through.
 */
export function isPlainRecord(value: unknown): boolean {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const made = (value as { constructor?: unknown }).constructor;
	if (made === undefined || typeof made !== "function") return true;
	const prototype: unknown = made.prototype;
	if (typeof prototype !== "object" || prototype === null) return false;
	return Object.hasOwn(prototype, "isPrototypeOf");
}

/** Text fields of an event's part, which may be missing; anything but a plain object is dropped. */
export const Part = optionalOrDropped(
	v.pipe(v.custom<Record<string, unknown>>(isPlainRecord), v.record(v.string(), v.unknown())),
);
