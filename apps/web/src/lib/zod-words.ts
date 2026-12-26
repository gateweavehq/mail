import * as v from "valibot";

/**
 * Valibot pieces that answer as zod 4.6.7 did, for everything moved from it (AGT-391): the one
 * place for them. Gateways send a refusal's text to a person or an agent, and page addresses drop
 * what zod dropped, so moving off zod changes no answer. Each schema built from these is held to
 * zod's recorded answers by a parity test next to it (server/gateway-cases, payload-parity,
 * provider-parity, lib/search-schema.test.ts).
 */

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

const length = (text: string) => [...text].length;

/** A string, in zod's words, of `min` to `max` characters (code points) when given. */
export function text(limits: { min?: number; max?: number } = {}) {
	const { min, max } = limits;
	return v.pipe(
		v.string(expectedType("string")),
		v.check((value) => min === undefined || length(value) >= min, tooSmall(min ?? 0, "characters")),
		v.check((value) => max === undefined || length(value) <= max, tooBig(max ?? 0, "characters")),
	);
}

/** One of `values`, as zod's `z.enum`. */
export function oneOf<const T extends readonly string[]>(values: T) {
	return v.picklist(
		values,
		`Invalid option: expected one of ${values.map((value) => JSON.stringify(value)).join("|")}`,
	);
}

/** A boolean, in zod's words. */
export const yesNo = () => v.boolean(expectedType("boolean"));

/** A safe integer, as zod's `.int()`, from `min` to `max`. */
export function whole(min: number, max: number) {
	return v.pipe(
		v.custom<number>(
			(input) => typeof input === "number" && Number.isFinite(input),
			expectedType("number"),
		),
		v.check((value) => Number.isSafeInteger(value), "Invalid input: expected int, received number"),
		v.check((value) => value >= min, `Too small: expected number to be >=${min}`),
		v.check((value) => value <= max, `Too big: expected number to be <=${max}`),
	);
}

/** An array of `item`, with zod's words for its length. */
export function list<T extends v.GenericSchema>(
	item: T,
	limits: { min?: number; max?: number } = {},
) {
	const { min, max } = limits;
	return v.pipe(
		v.array(item, expectedType("array")),
		v.check((value) => min === undefined || value.length >= min, tooSmall(min ?? 0, "items")),
		v.check((value) => max === undefined || value.length <= max, tooBig(max ?? 0, "items")),
	);
}

const isObject = (input: unknown): input is Record<string, unknown> =>
	typeof input === "object" && input !== null && !Array.isArray(input);

/** Keys zod leaves out of the output when the input leaves them out. */
const mayBeLeftOut = (schema: v.GenericSchema) =>
	schema.type === "optional" || schema.type === "exact_optional" || schema.type === "unknown";

/**
 * zod's `z.object`: any object that isn't an array, class instances too, read key by key, unknown
 * keys dropped. A required key left out is refused by its own schema, in its own words, as zod
 * did; Valibot's object would refuse it with the object's. A key left out whose schema takes
 * anything (optional, unknown) stays out of the output, as in zod.
 */
export function record<const T extends v.ObjectEntries>(entries: T) {
	return v.pipe(
		v.custom<v.InferInput<v.ObjectSchema<T, undefined>>>(isObject, expectedType("object")),
		v.transform((input) => {
			const read: Record<string, unknown> = {};
			for (const [key, schema] of Object.entries(entries)) {
				const from = input as Record<string, unknown>;
				if (!mayBeLeftOut(schema) || key in from) read[key] = from[key];
			}
			return read;
		}),
		v.object(entries),
	);
}

/**
 * zod's `z.discriminatedUnion`: an object whose `key` names one of `options`, read by that one.
 * Only the first refusal is kept, which is the one anybody is shown.
 */
export function oneOfShapes<
	const K extends string,
	const T extends Record<string, v.GenericSchema>,
>(key: K, options: T) {
	const byName = new Map(Object.entries(options));
	const names = [...byName.keys()].map((name) => `'${name}'`).join(" | ");
	return v.pipe(
		v.custom<v.InferInput<T[keyof T]>>(isObject, expectedType("object")),
		v.rawTransform(({ dataset, addIssue, NEVER }) => {
			const input = dataset.value as Record<string, unknown>;
			const name = input[key];
			const schema = typeof name === "string" ? byName.get(name) : undefined;
			if (!schema) {
				addIssue({ message: `Invalid discriminator value. Expected ${names}` });
				return NEVER;
			}
			const parsed = v.safeParse(schema, input);
			if (!parsed.success) {
				addIssue({ message: parsed.issues[0].message });
				return NEVER;
			}
			return parsed.output as v.InferOutput<T[keyof T]>;
		}),
	);
}

/**
 * Pieces of a page's address. A part that is not what it should be is dropped, never refused, as
 * zod's `.optional().catch(undefined)` did, so a hand-edited link still opens the page.
 */
export const optionalOrDropped = <T extends v.GenericSchema>(schema: T) =>
	v.fallback(v.optional(schema), undefined);

/** zod's `.int()`: a whole number that a double holds exactly, which rules out Infinity and NaN. */
export const wholeNumber = () => v.pipe(v.number(), v.safeInteger());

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

/** zod's `strictObject`, which also refuses an array, and any key it does not know. */
export function zodStrictObject<T extends v.ObjectEntries>(entries: T) {
	return v.pipe(
		v.custom<v.InferInput<v.StrictObjectSchema<T, undefined>>>((input) => !Array.isArray(input)),
		v.strictObject(entries),
	);
}

/**
 * An address as zod's `email()` reads it (core/regexes.js `email`). Valibot's own `email()` takes
 * other addresses.
 */
export const ZOD_EMAIL =
	/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

/**
 * An id as zod's `uuid()` reads it (core/regexes.js `uuid`): versions 1 to 8 of RFC 9562, and the
 * nil and max ids. Valibot 1.6's own `uuid()` ignores case, so it also takes the max id in
 * capitals, which zod refused.
 */
export const ZOD_UUID =
	/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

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
