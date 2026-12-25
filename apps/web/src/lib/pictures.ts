import { addedFilesRefusal, MAX_INLINE_IMAGES, PICTURE_TYPES } from "./outbox";

/** A picture in a message's text: the file it goes as, and what shows it while it is written. */
export interface Picture {
	file: File;
	/** The file as a `data:` address, the only kind the page's policy lets show without a server. */
	src: string;
	/** How wide it shows, in CSS pixels. */
	width: number;
}

/** The longest side a picture goes with: a phone's photo is about three times that, and heavy. */
export const MAX_PICTURE_SIDE = 1600;

/** The widest a picture shows. Some mail programs keep to no other limit than its `width`. */
export const MAX_PICTURE_WIDTH = 600;

/** The size a picture goes in: its own, or smaller in the same shape when a side is too long. */
export function pictureSize(width: number, height: number): { width: number; height: number } {
	const scale = Math.min(1, MAX_PICTURE_SIDE / Math.max(width, height));
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

/**
 * The name a picture's mark in the text names it by: its file's, without what would end the mark,
 * and not one that is taken, as every picture pasted is called image.png.
 */
export function pictureName(name: string, taken: string[]): string {
	const plain = name.replace(/\[/g, "(").replace(/\]/g, ")").trim() || "picture.png";
	const dot = plain.lastIndexOf(".");
	const [stem, kind] = dot > 0 ? [plain.slice(0, dot), plain.slice(dot)] : [plain, ""];
	const used = new Set(taken);
	let free = plain;
	for (let count = 2; used.has(free); count++) free = `${stem} (${count})${kind}`;
	return free;
}

/**
 * Pictures ready for the text, or why one can't go there. One with a side longer than
 * `MAX_PICTURE_SIDE` is made smaller, except a GIF, which may move.
 */
export async function readPictures(
	files: File[],
	has: { name: string; size: number }[],
): Promise<Picture[] | string> {
	const taken = has.map((file) => file.name);
	const made: Picture[] = [];
	for (const file of files) {
		if (!PICTURE_TYPES.includes(file.type)) {
			return `Only a PNG, JPEG, GIF or WebP picture goes in the text. Attach ${file.name} instead.`;
		}
		const name = pictureName(file.name, taken);
		taken.push(name);
		try {
			const bitmap = await createImageBitmap(file);
			const size = pictureSize(bitmap.width, bitmap.height);
			const smaller = size.width < bitmap.width || size.height < bitmap.height;
			const body = smaller && file.type !== "image/gif" ? await drawn(bitmap, size, file) : file;
			bitmap.close();
			const ready = new File([body], name, { type: file.type });
			made.push({
				file: ready,
				src: await dataUrl(ready),
				width: Math.min(size.width, MAX_PICTURE_WIDTH),
			});
		} catch {
			return `${file.name} couldn't be read as a picture.`;
		}
	}
	return (
		addedFilesRefusal(
			has,
			made.map(({ file }) => file),
		) ?? made
	);
}

/** The picture drawn in this size, or its own file where the browser can't write its type. */
async function drawn(
	bitmap: ImageBitmap,
	size: { width: number; height: number },
	file: File,
): Promise<Blob> {
	const canvas = document.createElement("canvas");
	canvas.width = size.width;
	canvas.height = size.height;
	canvas.getContext("2d")?.drawImage(bitmap, 0, 0, size.width, size.height);
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.85));
	return blob?.type === file.type ? blob : file;
}

/**
 * Why the pictures a text shows can't go, or null when they may: Mail shows only so much of them in
 * one message, so the copy in the mailbox would miss some. One shown twice counts twice.
 */
export function shownPicturesRefusal(shown: string[], srcOf: (name: string) => string) {
	return shown.reduce((sum, name) => sum + srcOf(name).length, 0) > MAX_INLINE_IMAGES
		? "The pictures in the text are too large together. Take one out, or attach it instead."
		: null;
}

/** A file as a `data:` address. */
export function dataUrl(file: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
}
