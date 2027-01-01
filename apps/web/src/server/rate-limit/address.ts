/** Domains where dots in the name before the `@` reach the same inbox. */
const DOTLESS = new Set(["gmail.com", "googlemail.com"]);

/**
 * One spelling of an address, for counting only: lower case, without `+tag`, and for Gmail without
 * dots. What is stored and mailed stays as written.
 */
export function plainAddress(address: string): string {
	const whole = address.trim().toLowerCase();
	const at = whole.lastIndexOf("@");
	if (at < 1) return whole;
	const domain = whole.slice(at + 1);
	const name = whole.slice(0, at);
	const untagged = name.split("+")[0] || name;
	if (!DOTLESS.has(domain)) return `${untagged}@${domain}`;
	return `${untagged.replaceAll(".", "")}@gmail.com`;
}
