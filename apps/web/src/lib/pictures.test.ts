import { describe, expect, it } from "vitest";
import { INLINE_TYPES, MAX_INLINE_IMAGES as SHOWN_BY_SERVER } from "#/server/mailbox/html";
import { formatted, htmlOfText, insertPictures, withoutPicture } from "./formatting";
import { MAX_INLINE_IMAGES, PICTURE_TYPES } from "./outbox";
import { moves, pictureName, pictureSize, shownPicturesRefusal } from "./pictures";

const pictures = new Map([
	["cat.png", { src: "cid:cat", width: 600 }],
	["my_new_cat*.png", { src: "cid:new", width: 40 }],
]);

describe("a picture in the text", () => {
	it("shows where its mark names it, beside other marks", () => {
		expect(formatted("**Look:** ![cat.png] here", pictures)).toEqual({
			html: '<p><strong>Look:</strong> <img src="cid:cat" alt="cat.png" width="600"> here</p>\n',
			formatting: true,
			shown: ["cat.png"],
		});
		expect(formatted("- ![my_new_cat*.png]\n- ![cat.png]", pictures).shown).toEqual([
			"my_new_cat*.png",
			"cat.png",
		]);
	});

	it("stays text when the message has no such picture, or names an address", () => {
		expect(htmlOfText("![cat.png]")).toBeNull();
		for (const text of ["![dog.png]", "![dog.png](https://example.org/dog.png)", "![", "![cat.png"])
			expect(formatted(text, pictures)).toMatchObject({ formatting: false, shown: [] });
	});

	it("isn't read in a quote, which holds someone else's words", () => {
		const read = formatted("> ![cat.png]", pictures);
		expect(read.shown).toEqual([]);
		expect(read.html).not.toContain("<img");
	});

	it("goes on a line of its own at the caret, and under a quoted line", () => {
		const put = (value: string, end: number) => {
			const { from, to, insert, selectTo } = insertPictures(value, end, ["a.png", "b.png"]);
			const text = value.slice(0, from) + insert + value.slice(to);
			return `${text.slice(0, selectTo)}|${text.slice(selectTo)}`;
		};
		expect(put("", 0)).toBe("![a.png]\n![b.png]\n|");
		expect(put("Hi\n\nBye", 3)).toBe("Hi\n![a.png]\n![b.png]\n|\nBye");
		expect(put("Hi there", 2)).toBe("Hi\n![a.png]\n![b.png]\n| there");
		expect(put("> quoted\n> more", 4)).toBe("> quoted\n![a.png]\n![b.png]\n|\n> more");
	});

	it("takes its marks along when it is removed, but not those of a quote", () => {
		expect(withoutPicture("Hi\n![a.png]\nsee ![a.png]!\n> ![a.png]", "a.png")).toBe(
			"Hi\nsee !\n> ![a.png]",
		);
	});
});

describe("a picture's file", () => {
	it("is held to what the server sends and shows", () => {
		expect(new Set(PICTURE_TYPES)).toEqual(INLINE_TYPES);
		expect(MAX_INLINE_IMAGES).toBe(SHOWN_BY_SERVER);
	});

	it("gets a name of its own that its mark can hold", () => {
		expect(pictureName("cat.png", [])).toBe("cat.png");
		expect(pictureName("image.png", ["image.png", "image (2).png"])).toBe("image (3).png");
		expect(pictureName("a[1].png", [])).toBe("a(1).png");
		expect(pictureName("", [])).toBe("picture.png");
	});

	it("is made smaller only when a side is too long, in the same shape", () => {
		expect(pictureSize(800, 600)).toEqual({ width: 800, height: 600 });
		expect(pictureSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
		expect(pictureSize(1, 9000)).toEqual({ width: 1, height: 1600 });
	});

	it("is known to move by what its bytes say, so that drawing doesn't stop it", () => {
		// oxlint-disable-next-line typescript/no-misused-spread -- one letter at a time, as the code under test reads them.
		const text = (value: string) => [...value].map((letter) => letter.charCodeAt(0));
		const chunk = (name: string, size: number) => [
			...[0, 0, 0, size],
			...text(name),
			...new Array(size + 4).fill(0),
		];
		const png = (...chunks: number[][]) =>
			new Uint8Array([...new Array(8).fill(0), ...chunks.flat()]);
		const header = chunk("IHDR", 13);
		expect(moves(png(header, chunk("acTL", 8), chunk("IDAT", 2)), "image/png")).toBe(true);
		expect(moves(png(header, chunk("IDAT", 2), chunk("acTL", 8)), "image/png")).toBe(false);
		expect(moves(png(header).subarray(0, 20), "image/png")).toBe(false);

		const webp = (name: string, flags: number) =>
			new Uint8Array([...text(`RIFF....WEBP${name}....`), flags, 0, 0, 0]);
		expect(moves(webp("VP8X", 0b10), "image/webp")).toBe(true);
		expect(moves(webp("VP8X", 0b1000), "image/webp")).toBe(false);
		expect(moves(webp("VP8 ", 0b10), "image/webp")).toBe(false);
		expect(moves(new Uint8Array(), "image/gif")).toBe(true);
		expect(moves(new Uint8Array(), "image/jpeg")).toBe(false);
	});

	it("is refused when the copy in the mailbox couldn't show them all, each use counted", () => {
		const half = "x".repeat(MAX_INLINE_IMAGES / 2);
		expect(shownPicturesRefusal(["a", "a"], () => half)).toBeNull();
		expect(shownPicturesRefusal(["a", "a", "a"], () => half)).toMatch(/too large together/);
	});
});
