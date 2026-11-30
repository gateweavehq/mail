import { describe, expect, it } from "vitest";
import { formatDateTime, formatInZone, formatRelative, formatShortDate } from "./dates";

/**
 * The outputs are pinned to English whatever language the machine or browser prefers, so these
 * pass on any machine — and fail if the locale pin in `dates.ts` is dropped.
 */
describe("dates", () => {
	it("writes relative times in English", () => {
		const now = Date.UTC(2026, 9, 27, 12, 0, 0);
		expect(formatRelative(now - 30 * 1000, now)).toBe("just now");
		expect(formatRelative(now - 24 * 60 * 60 * 1000, now)).toBe("yesterday");
		expect(formatRelative(now - 3 * 24 * 60 * 60 * 1000, now)).toBe("3 days ago");
		expect(formatRelative(now + 2 * 7 * 24 * 60 * 60 * 1000, now)).toBe("in 2 weeks");
		expect(formatRelative(now - 60 * 60 * 1000, now)).toBe("1 hour ago");
	});

	it("writes short dates as an English month and a day, in any machine language", () => {
		// The day itself depends on the machine's time zone; the shape must not.
		expect(formatShortDate(Date.UTC(2026, 9, 27, 12, 0, 0))).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
	});

	it("writes long dates with English AM/PM markers, in any machine language", () => {
		const text = formatDateTime(Date.UTC(2026, 9, 27, 17, 31, 0));
		expect(text).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}/);
		expect(text).toMatch(/[AP]M$/);
	});

	it("writes a zoned time in English and names the zone", () => {
		const text = formatInZone(Date.UTC(2026, 9, 30, 6, 0, 0), "Europe/Istanbul");
		expect(text).toContain("Europe/Istanbul");
		expect(text).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M /);
	});
});
