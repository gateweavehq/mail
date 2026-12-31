import { describe, expect, it } from "vitest";
import { formatDateTime, formatInZone, formatRelative, formatShortDate } from "./dates";

/**
 * The outputs are pinned to English whatever language the machine or browser prefers, so these
 * pass on any machine — and fail if the locale pin in `dates.ts` is dropped.
 */
describe("dates", () => {
	const now = Date.UTC(2026, 9, 27, 12, 0, 0);
	const minute = 60 * 1000;
	const hour = 60 * minute;
	const day = 24 * hour;
	const relative = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

	it("writes relative times in English", () => {
		expect(formatRelative(now - 30 * 1000, now)).toBe("just now");
		expect(formatRelative(now - day, now)).toBe("yesterday");
		expect(formatRelative(now - 3 * day, now)).toBe("3 days ago");
		expect(formatRelative(now + 14 * day, now)).toBe("in 2 weeks");
		expect(formatRelative(now - hour, now)).toBe("1 hour ago");
	});

	it("starts counting minutes at one minute and keeps them until the first hour", () => {
		expect(formatRelative(now - 59 * 1000, now)).toBe("just now");
		expect(formatRelative(now - minute, now)).toBe(relative.format(-1, "minute"));
		expect(formatRelative(now - 5 * minute, now)).toBe(relative.format(-5, "minute"));
		expect(formatRelative(now - 59 * minute, now)).toBe(relative.format(-59, "minute"));
	});

	it("uses hours, weeks, months and years for longer intervals", () => {
		expect(formatRelative(now - 2 * hour, now)).toBe(relative.format(-2, "hour"));
		expect(formatRelative(now - 14 * day, now)).toBe(relative.format(-2, "week"));
		expect(formatRelative(now - 60 * day, now)).toBe(relative.format(-2, "month"));
		expect(formatRelative(now - 730 * day, now)).toBe(relative.format(-2, "year"));
	});

	it("shows future minutes and switches to tomorrow at 24 hours", () => {
		expect(formatRelative(now + 10 * minute, now)).toBe(relative.format(10, "minute"));
		expect(formatRelative(now + day, now)).toBe(relative.format(1, "day"));
	});

	it("writes short dates as an English month and a day, in any machine language", () => {
		// The day itself depends on the machine's time zone; the shape must not.
		expect(formatShortDate(now, undefined, now)).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
	});

	it("adds the year to a short date from another year", () => {
		const january = Date.UTC(2027, 0, 2, 10);
		expect(formatShortDate(Date.UTC(2027, 0, 1), "UTC", january)).toBe("Jan 1");
		expect(formatShortDate(Date.UTC(2026, 11, 31), "UTC", january)).toBe("Dec 31, 2026");
		expect(formatShortDate(Date.UTC(2028, 0, 2), "UTC", january)).toBe("Jan 2, 2028");
	});

	it("takes both years in the zone the date is shown in", () => {
		// 18:00 UTC on the last day of 2026 is 2027 in Bangkok.
		const newYear = Date.UTC(2026, 11, 31, 18);
		const january = Date.UTC(2027, 0, 2, 10);
		expect(formatShortDate(newYear, "Asia/Bangkok", january)).toBe("Jan 1");
		expect(formatShortDate(newYear, "UTC", january)).toBe("Dec 31, 2026");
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
