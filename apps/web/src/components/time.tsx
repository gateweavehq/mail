import { useHydrated } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { formatDateTime, formatInZone, formatRelative, formatShortDate } from "#/lib/dates";

// Every time a page shows goes through these. The server does not know the reader's time zone, so
// its page says the time in UTC, and the browser's first render says the same. A first render with
// other words makes React throw the server's page away. Right after it, the reader's own time stands
// there. `time.test.ts` keeps the formats out of the other components.

/** For a time inside a text: "Oct 27, 2026, 5:31 PM", as the reader's clock says it. */
export function useReadersClock(): (at: number) => string {
	return useHydrated() ? formatDateTime : (at) => formatInZone(at, "UTC");
}

/** "Oct 27, 2026, 5:31 PM", as the reader's clock says it. */
export function DateTime({ at }: { at: number }) {
	return <time dateTime={new Date(at).toISOString()}>{useReadersClock()(at)}</time>;
}

/** "Oct 27", or "Oct 27, 2025" from another year, with the time itself as a tooltip, and `before` in front of it. */
export function ShortDate({
	at,
	before,
	className,
}: {
	at: number;
	before?: ReactNode;
	className?: string;
}) {
	const hydrated = useHydrated();
	return (
		<time dateTime={new Date(at).toISOString()} title={useReadersClock()(at)} className={className}>
			{before}
			{formatShortDate(at, hydrated ? undefined : "UTC")}
		</time>
	);
}

/** "3 days ago", with the time itself as a tooltip, and `before` in front of it. */
export function RelativeTime({
	at,
	before,
	className,
}: {
	at: number;
	before?: ReactNode;
	className?: string;
}) {
	const hydrated = useHydrated();
	const title = useReadersClock()(at);
	return (
		// "just now" can have become "1 minute ago" on the way here. React then keeps the server's words,
		// so a new element takes its place after the first render.
		<time
			key={String(hydrated)}
			dateTime={new Date(at).toISOString()}
			title={title}
			className={className}
			suppressHydrationWarning
		>
			{before}
			{formatRelative(at, Date.now(), hydrated ? undefined : "UTC")}
		</time>
	);
}
