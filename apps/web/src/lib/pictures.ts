import { MAX_INLINE_IMAGES, PICTURE_TYPES } from "./outbox";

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
 * Whether a file holds a picture that moves, which drawing would stop. A GIF counts as one. A PNG
 * says so in a chunk before its first picture data, and a WebP in a flag of its header.
 */
export function moves(bytes: Uint8Array, type: string): boolean {
	const name = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
	if (type === "image/webp") return name(12) === "VP8X" && ((bytes[20] ?? 0) & 2) !== 0;
	if (type !== "image/png") return type === "image/gif";
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
		if (name(at + 4) === "acTL") return true;
		if (name(at + 4) === "IDAT") return false;
	}
	return false;
}

/**
 * Pictures ready for the text, or why one can't go there. Each is drawn anew: that leaves out what
 * the camera wrote beside the picture, such as the place it was taken, and makes one with a side
 * longer than `MAX_PICTURE_SIDE` smaller. One that moves goes as it is. None gets a name in `used`.
 */
export async function readPictures(files: File[], used: string[]): Promise<Picture[] | string> {
	const taken = [...used];
	const made: Picture[] = [];
	for (const file of files) {
		if (!PICTURE_TYPES.includes(file.type)) {
			return `Only a PNG, JPEG, GIF or WebP picture goes in the text. Attach ${file.name} instead.`;
		}
		try {
			const bitmap = await createImageBitmap(file);
			const size = pictureSize(bitmap.width, bitmap.height);
			const still = !moves(new Uint8Array(await file.arrayBuffer()), file.type);
			const body = still ? await drawn(bitmap, size, file.type) : file;
			bitmap.close();
			// Safari can't write WebP and gives a PNG instead, which is then named as one.
			const own = body.type === file.type ? file.name : `${file.name.replace(/\.\w+$/, "")}.png`;
			const name = pictureName(own, taken);
			taken.push(name);
			const ready = new File([body], name, { type: body.type });
			made.push({
				file: ready,
				src: await dataUrl(ready),
				width: Math.min(size.width, MAX_PICTURE_WIDTH),
			});
		} catch {
			return `${file.name} couldn't be read as a picture.`;
		}
	}
	return made;
}

/** The picture alone, drawn in this size, as this type or else as a PNG. */
async function drawn(
	bitmap: ImageBitmap,
	size: { width: number; height: number },
	type: string,
): Promise<Blob> {
	const canvas = document.createElement("canvas");
	canvas.width = size.width;
	canvas.height = size.height;
	const context = canvas.getContext("2d");
	const blob = await new Promise<Blob | null>((resolve) => {
		context?.drawImage(bitmap, 0, 0, size.width, size.height);
		canvas.toBlob(resolve, type, 0.85);
	});
	// Never the file itself in its place: it may say where it was taken.
	if (!context || !blob) throw new Error("The browser can't draw this picture");
	return blob;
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
