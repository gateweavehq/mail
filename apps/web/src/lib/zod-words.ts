import * as v from "valibot";

/**
 * Valibot schemas that refuse in zod 4's words. A gateway answers a refused change with its first
 * refusal's text, which a person or an agent reads, so moving off zod must not change it.
 * server/gateway-cases holds each schema to what zod answered.
 */

/** What zod calls the type of a value in "received ...". */
export function zodTypeOf(input: unknown): string {
	if (typeof input === "number") return Number.isFinite(input) ? "number" : String(input);
	if (typeof input !== "object") return typeof input;
	if (input === null) return "null";
	if (Array.isArray(input)) return "array";
	const proto = Object.getPrototypeOf(input) as unknown;
	if (
		proto !== Object.prototype &&
		"constructor" in input &&
		typeof input.constructor === "function"
	) {
		return input.constructor.name;
	}
	return "object";
}

/** zod's refusal of a value of the wrong type. */
export const expected =
	(type: string) =>
	(issue: { input: unknown }): string =>
		`Invalid input: expected ${type}, received ${zodTypeOf(issue.input)}`;

const length = (text: string) => [...text].length;

/** A string, in zod's words, of `min` to `max` characters (code points) when given. */
export function text(limits: { min?: number; max?: number } = {}) {
	const { min, max } = limits;
	return v.pipe(
		v.string(expected("string")),
		v.check(
			(value) => min === undefined || length(value) >= min,
			`Too small: expected string to have >=${min} characters`,
		),
		v.check(
			(value) => max === undefined || length(value) <= max,
			`Too big: expected string to have <=${max} characters`,
		),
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
export const yesNo = () => v.boolean(expected("boolean"));

/** A safe integer, as zod's `.int()`, from `min` to `max`. */
export function whole(min: number, max: number) {
	return v.pipe(
		v.custom<number>(
			(input) => typeof input === "number" && Number.isFinite(input),
			expected("number"),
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
		v.array(item, expected("array")),
		v.check(
			(value) => min === undefined || value.length >= min,
			`Too small: expected array to have >=${min} items`,
		),
		v.check(
			(value) => max === undefined || value.length <= max,
			`Too big: expected array to have <=${max} items`,
		),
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
		v.custom<v.InferInput<v.ObjectSchema<T, undefined>>>(isObject, expected("object")),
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
		v.custom<v.InferInput<T[keyof T]>>(isObject, expected("object")),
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
