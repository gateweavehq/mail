import { UNREAD_SHOWN } from "#/lib/mailbox";

/**
 * How many of a mailbox's messages wait for someone to approve them, beside its name in the sidebar:
 * nothing else tells approvers, and the wait has no end. Nothing when none wait or the count is unknown.
 */
export function AwaitingBadge({ count }: { count: number | null | undefined }) {
	if (!count) return null;
	const shown = count > UNREAD_SHOWN ? `${UNREAD_SHOWN}+` : String(count);
	return (
		<span
			className="shrink-0 rounded bg-amber-100 px-1 text-amber-900 text-xs tabular-nums dark:bg-amber-900/40 dark:text-amber-200"
			title={count === 1 ? "1 message waits for approval" : `${shown} messages wait for approval`}
		>
			<span className="sr-only">, waiting for approval: </span>
			{shown}
		</span>
	);
}
