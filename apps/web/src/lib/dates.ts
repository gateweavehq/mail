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

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar days from `now` to `time` as a clock in `timeZone` (the reader's unless given) has them. */
function calendarDays(time: number, now: number, timeZone?: string): number {
	const day = new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		timeZone,
	});
	return Math.round((Date.parse(day.format(time)) - Date.parse(day.format(now))) / DAY_MS);
}

/**
 * "3 days ago", "yesterday", "tomorrow", "just now". Within a week the days are calendar days in
 * the reader's time zone, unless another one is given: 36 hours from the evening is "tomorrow".
 */
export function formatRelative(time: number, now = Date.now(), timeZone?: string): string {
	const elapsed = time - now;
	for (const [unit, size] of UNITS) {
		if (Math.abs(elapsed) < size) continue;
		if (unit === "day") return relative.format(calendarDays(time, now, timeZone), "day");
		return relative.format(Math.round(elapsed / size), unit);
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

// dateStyle and timeStyle don't go with timeZoneName, so the parts are spelled out.
const quotedDate = new Intl.DateTimeFormat(LOCALE, {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
	timeZoneName: "short",
});

/**
 * "Oct 27, 2026, 5:31 PM PDT", for the line above a quoted reply or a forwarded message: it goes to
 * people in other zones, so it names the writer's (WEB-343).
 */
export function formatQuotedDate(time: number): string {
	return quotedDate.format(time);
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
