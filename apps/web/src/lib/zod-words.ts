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

// oxlint-disable-next-line typescript/no-misused-spread -- counts characters, so an emoji counts once.
const length = (text: string) => [...text].length;

/**
 * What zod's `.min()` and `.max()` add when the value is not of the type asked for: they still run on
 * anything with a `length` (checks.js `_whenHasLength`), and name it by what it is.
 */
function lengthWords(input: unknown, min?: number, max?: number, tooMany?: string): string[] {
	if (input === null || input === undefined) return [];
	const units = (input as { length?: unknown }).length;
	if (units === undefined) return [];
	const origin = Array.isArray(input) ? "array" : typeof input === "string" ? "string" : "unknown";
	const size = (typeof input === "string" ? length(input) : units) as number;
	const words: string[] = [];
	const unit = origin === "string" ? "characters" : "items";
	if (min !== undefined && !(size >= min)) {
		words.push(
			origin === "unknown" ? `Too small: expected unknown to be >=${min}` : tooSmall(min, unit),
		);
	}
	if (max !== undefined && !(size <= max)) {
		words.push(
			tooMany ??
				(origin === "unknown" ? `Too big: expected unknown to be <=${max}` : tooBig(max, unit)),
		);
	}
	return words;
}

/**
 * Refuses what is not `wanted`, in zod's words, with the length words zod adds. The schema after it
 * then stops the pipe, so nothing else is checked, as zod checks nothing else.
 */
function typeAndLength<T>(
	wanted: "string" | "array",
	min?: number,
	max?: number,
	tooMany?: string,
) {
	return v.rawCheck<T>(({ dataset, addIssue }) => {
		const input: unknown = dataset.value;
		if (wanted === "string" ? typeof input === "string" : Array.isArray(input)) return;
		addIssue({ message: expectedType(wanted)({ input }) });
		for (const message of lengthWords(input, min, max, tooMany)) addIssue({ message });
	});
}

/**
 * A string, in zod's words, of `min` to `max` characters (code points) when given. With `trim`, as
 * zod's `.trim()` before `.min()`, the ends are trimmed before it is counted.
 */
export function text(limits: { min?: number; max?: number; trim?: boolean } = {}) {
	const { min, max, trim } = limits;
	return v.pipe(
		// Typed as a string, which better-auth gives the page as the endpoint's input.
		v.custom<string>(() => true),
		typeAndLength<string>("string", min, max),
		v.string(),
		v.transform((value) => (trim ? value.trim() : value)),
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

/** A check zod runs after `.int()`, which a fraction stops but a number past 2^53 does not. */
type IntegerCheck = readonly [(value: number) => boolean, string];

/**
 * zod's `z.number().int()`, then `positive`, `min` and `max` when given, then `more`, in that order.
 * NaN and Infinity are refused as no number at all. A fraction is refused with nothing checked after
 * it; a whole number past 2^53 is refused, and everything after is still checked, as in zod.
 */
export function integer(
	limits: { positive?: true; min?: number; max?: number } = {},
	...more: IntegerCheck[]
) {
	const { positive, min, max } = limits;
	const checks: IntegerCheck[] = [
		[
			(value) => value <= Number.MAX_SAFE_INTEGER,
			`Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`,
		],
		[
			(value) => value >= Number.MIN_SAFE_INTEGER,
			`Too small: expected int to be >=${Number.MIN_SAFE_INTEGER}`,
		],
	];
	if (positive) checks.push([(value) => value > 0, "Too small: expected number to be >0"]);
	if (min !== undefined)
		checks.push([(value) => value >= min, `Too small: expected number to be >=${min}`]);
	if (max !== undefined)
		checks.push([(value) => value <= max, `Too big: expected number to be <=${max}`]);
	checks.push(...more);
	return v.pipe(
		v.custom<number>(
			(input) => typeof input === "number" && Number.isFinite(input),
			expectedType("number"),
		),
		v.check<number, string>(
			(value) => Number.isInteger(value),
			"Invalid input: expected int, received number",
		),
		...checks.map(([passes, message]) =>
			v.check<number, string>((value) => !Number.isInteger(value) || passes(value), message),
		),
	);
}

/**
 * zod's `z.array(item)`, with `min` and `max` items when given. With a maximum, zod counts the items
 * before it reads any (core/schemas.js `capSize`), so a list that is too long is refused for that
 * alone, in `tooMany` when given, with no word about its items.
 */
export function list<T extends v.GenericSchema>(
	item: T,
	limits: { min?: number; max?: number; tooMany?: string } = {},
) {
	const { min, max, tooMany } = limits;
	return v.pipe(
		v.custom<v.InferInput<T>[]>(() => true),
		typeAndLength<v.InferInput<T>[]>("array", min, max, tooMany),
		v.check(
			(value) => max === undefined || !Array.isArray(value) || value.length <= max,
			tooMany ?? tooBig(max ?? 0, "items"),
		),
		v.array(item),
		v.check((value) => min === undefined || value.length >= min, tooSmall(min ?? 0, "items")),
	);
}

/** zod's `z.literal(value)`. */
export const exactly = <const T extends string | number | boolean>(value: T) =>
	v.literal(value, `Invalid input: expected ${JSON.stringify(value)}`);

/** zod's `z.never()`: whatever is given is refused. */
export const nothing = () => v.never(expectedType("never"));

/** zod's `z.email()`, in its words; the address is checked before any `.trim()` after it. */
export const zodEmail = () =>
	v.pipe(v.string(expectedType("string")), v.regex(ZOD_EMAIL, "Invalid email address"));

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

/** zod's `looseObject({})`: any object that isn't an array, every key kept. */
export const anyObject = () =>
	v.pipe(v.custom<Record<string, unknown>>(isObject, expectedType("object")), v.looseObject({}));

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
