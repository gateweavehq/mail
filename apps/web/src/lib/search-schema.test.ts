import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { historySearch } from "./history";
import { optionalOrDropped, wholeNumber } from "./zod-words";

/**
 * The pages' addresses moved from zod to Valibot. A part that is not right is dropped either way;
 * these hold the two to the same answer for every kind of part the routes read.
 */

const VALUES: readonly unknown[] = [
	undefined,
	null,
	"",
	"x",
	" padded ",
	"a".repeat(101),
	"a".repeat(129),
	"a".repeat(201),
	"a".repeat(513),
	// zod counted text in code points: an emoji is one character, though it is two UTF-16 units.
	...[100, 128, 200, 512, 1000].flatMap((limit) => [
		"\u{1F600}".repeat(limit),
		"\u{1F600}".repeat(limit + 1),
		`a${"\u{1F600}".repeat(limit - 1)}`,
	]),
	"\u{1F600}",
	"\uD83D",
	"\uDE00\uD83D".repeat(60),
	"sign-in",
	"sign-up",
	"other",
	0,
	1,
	-1,
	1.5,
	11,
	12,
	2 ** 53,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	true,
	false,
	[],
	["x"],
	{},
	{ a: 1 },
];

const keyed = (value: unknown) => (value === undefined ? {} : { part: value });

function same(zod: z.ZodType, valibot: v.GenericSchema) {
	const zodObject = z.object({ part: zod });
	const valibotObject = v.object({ part: valibot });
	for (const value of VALUES) {
		const input = keyed(value);
		const zodOutput = zodObject.parse(input);
		const valibotOutput = v.parse(valibotObject, input);
		expect(valibotOutput, JSON.stringify(value)).toEqual(zodOutput);
		// toEqual ignores the order of keys; the text does not.
		expect(JSON.stringify(valibotOutput), JSON.stringify(value)).toBe(JSON.stringify(zodOutput));
	}
}

describe("a page's address reads as it did with zod", () => {
	it("for text, with and without a limit", () => {
		same(z.string().optional().catch(undefined), optionalOrDropped(v.string()));
		same(
			z.string().max(100).optional().catch(undefined),
			optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(100))),
		);
		same(
			z.string().min(1).max(512).optional().catch(undefined),
			optionalOrDropped(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(512))),
		);
		for (const limit of [128, 1000]) {
			same(
				z.string().max(limit).optional().catch(undefined),
				optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(limit))),
			);
		}
	});

	it("for whole numbers", () => {
		same(
			z.number().int().nonnegative().optional().catch(undefined),
			optionalOrDropped(v.pipe(wholeNumber(), v.minValue(0))),
		);
		same(
			z.number().int().min(1).max(11).optional().catch(undefined),
			optionalOrDropped(v.pipe(wholeNumber(), v.minValue(1), v.maxValue(11))),
		);
	});

	it("for a choice, a switch, and text that is empty when missing", () => {
		same(
			z.enum(["sign-in", "sign-up"]).optional().catch(undefined),
			optionalOrDropped(v.picklist(["sign-in", "sign-up"])),
		);
		same(z.boolean().optional().catch(undefined), optionalOrDropped(v.boolean()));
		same(z.string().catch(""), v.optional(v.fallback(v.string(), ""), ""));
	});

	it("for the history page as a whole", () => {
		const zodHistory = z.object({
			folder: z.string().min(1).max(512).optional().catch(undefined),
			query: z.string().max(200).optional().catch(undefined),
			page: z.number().int().min(1).max(11).optional().catch(undefined),
			message: z.string().min(1).max(512).optional().catch(undefined),
		});
		for (const value of VALUES) {
			const input = { folder: value, query: value, page: value, message: value, other: 1 };
			expect(v.parse(historySearch, input), JSON.stringify(value)).toEqual(zodHistory.parse(input));
		}
	});
});
