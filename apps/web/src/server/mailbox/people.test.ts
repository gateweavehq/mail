import { describe, expect, it } from "vitest";
import { MAX_KEPT_HEADER } from "./headers";
import { sender } from "./people";

describe("sender", () => {
	it("reads the person a From header names", () => {
		expect(sender("Ada Lovelace <ada@example.org>")).toEqual({
			name: "Ada Lovelace",
			address: "ada@example.org",
		});
	});

	// A header is kept up to a length, and what is left can read as another address than the whole
	// header holds.
	it("names nobody from a header that was cut", () => {
		const address = "<ada@example.org";
		const name = "a".repeat(MAX_KEPT_HEADER - address.length - 1);
		const whole = `${name} ${address}.elsewhere.example>`;
		const kept = whole.slice(0, MAX_KEPT_HEADER);
		expect(kept.endsWith(address)).toBe(true);
		expect(sender(kept)).toBeNull();
	});
});
