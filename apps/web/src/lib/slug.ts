/** Top-level paths that a workspace slug would shadow. */
const RESERVED = new Set([
	"admin",
	"api",
	"assets",
	"forgot-password",
	"invite",
	"login",
	"logout",
	"mcp",
	"new",
	"oauth",
	"reset-password",
	"settings",
	"signup",
	"static",
	"verify-email",
]);

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/** Returns why a workspace slug is unusable, or null if it is fine. */
export function slugProblem(slug: string): string | null {
	if (!SLUG.test(slug)) {
		return "Use 1-48 lowercase letters, digits or dashes, not starting or ending with a dash";
	}
	if (RESERVED.has(slug)) return `"${slug}" is reserved`;
	return null;
}

/**
 * Latin letters that NFKD does not take apart into a base letter and a mark, so they were dropped:
 * "Işık Yazılım" became is-k-yaz-l-m, "Đặng" ang, "Straße" stra-e.
 */
const LETTERS: Record<string, string> = {
	ı: "i",
	đ: "d",
	Đ: "d",
	ð: "d",
	Ð: "d",
	ß: "ss",
	ẞ: "ss",
	ø: "o",
	Ø: "o",
	ł: "l",
	Ł: "l",
	æ: "ae",
	Æ: "ae",
	œ: "oe",
	Œ: "oe",
	þ: "th",
	Þ: "th",
};

/** The Latin letters of a name without their marks, for an address. */
export function latinLetters(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/[ıđĐðÐßẞøØłŁæÆœŒþÞ]/g, (letter) => LETTERS[letter] ?? letter);
}

/** A name's first character as written, not half of an emoji or of a surrogate pair. */
export function firstCharacter(text: string): string {
	return Array.from(text.trim())[0] ?? "";
}

export function slugify(name: string): string {
	return latinLetters(name)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/, "");
}
