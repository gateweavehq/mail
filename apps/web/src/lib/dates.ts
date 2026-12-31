/**
 * The interface is English, so its dates are English too: a browser set to another language
 * must not mix "3 gün önce" into it. Pin the locale in this one place rather than trusting the
 * runtime's, which is also the server and the browser agreeing with each other.
 */
const LOCALE = "en-US";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["year", 365 * 24 * 60 * 60 * 1000],
	["month", 30 * 24 * 60 * 60 * 1000],
	["week", 7 * 24 * 60 * 60 * 1000],
	["day", 24 * 60 * 60 * 1000],
	["hour", 60 * 60 * 1000],
	["minute", 60 * 1000],
];

const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

/** "3 days ago", "yesterday", "just now". */
export function formatRelative(time: number, now = Date.now()): string {
	const elapsed = time - now;
	for (const [unit, size] of UNITS) {
		if (Math.abs(elapsed) >= size) return relative.format(Math.round(elapsed / size), unit);
	}
	return "just now";
}

const long = new Intl.DateTimeFormat(LOCALE, { dateStyle: "medium", timeStyle: "short" });

/**
 * "Oct 27", with its year once that is not this one: "Oct 27, 2025". In the reader's time zone
 * unless another one is given.
 */
export function formatShortDate(time: number, timeZone?: string, now = Date.now()): string {
	const year = new Intl.DateTimeFormat(LOCALE, { year: "numeric", timeZone });
	return new Intl.DateTimeFormat(LOCALE, {
		month: "short",
		day: "numeric",
		...(year.format(time) !== year.format(now) && { year: "numeric" }),
		timeZone,
	}).format(time);
}

/** "Oct 27, 2026, 5:31 PM", for tooltips. */
export function formatDateTime(time: number): string {
	return long.format(time);
}

/** "Fri, Oct 30, 9:00 AM Europe/Istanbul": the time as a clock in that time zone reads it. */
export function formatInZone(time: number, timeZone: string): string {
	const clock = new Intl.DateTimeFormat(LOCALE, {
		weekday: "short",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		timeZone,
	});
	return `${clock.format(time)} ${timeZone}`;
}
