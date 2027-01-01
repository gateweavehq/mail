import { Check, CircleAlert, CircleCheck, Clock, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { OperatorContact } from "#/components/operator-contact";
import { DateTime, useReadersClock } from "#/components/time";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdminRole, useMyRole, useWorkspace } from "#/components/workspace/context";
import {
	DELIVERY_RANK,
	type Delivery,
	deliveryLabel,
	deliveryMeaning,
	isTrouble,
	troubleLabel,
} from "#/lib/delivery";
import {
	COPY_UNREAD_CODE,
	canSendAgain,
	changeOutbox,
	DIRECT_FULL_CODE,
	DIRECT_UNAVAILABLE_CODE,
	HELD_LEFT_CODE,
	HELD_PAUSED_CODE,
	isResendCode,
	refusalReason,
	SENDER_CODE,
	SENDER_UNCHECKED_CODE,
	type SendStatus,
	SUPPRESSED_CODE,
} from "#/lib/outbox";
import { KEY_CHANGED, resendMaybeWent, resendReason } from "#/lib/providers";

/**
 * Whether what the recipients' servers did needs looking at, which the thread's line marks: a
 * bounce, a failure, a refusal or a complaint.
 */
export const deliveryTrouble = (deliveries: Delivery[]) =>
	deliveries.some((one) => isTrouble(one.state));

/**
 * A word or two for how a message the mailbox sent went, for its line in a thread. Once sent, a
 * recipient's server refusing it, or a complaint, says more than that it was sent, and how many of
 * the `recipients` it hit when not all.
 */
export function sentLabel(
	status: SendStatus | null,
	deliveries: Delivery[] = [],
	recipients = 0,
): string | null {
	const trouble = status?.state === "sent" ? troubleLabel(deliveries, recipients) : null;
	if (trouble) return trouble;
	switch (status?.state) {
		case "held":
			return "Waiting for approval";
		case "sending":
			return "Sending…";
		case "sent":
			return "Sent";
		case "waiting":
			return "Waiting to send";
		case "refused":
			return "Not sent";
		case "uncertain":
			return "May not have gone";
		case "discarded":
			return "Discarded";
		default:
			return null;
	}
}

/** Off while it works, yet still with the focus, which `disabled` would take: a press is refused. */
const WAITING = "aria-disabled:pointer-events-none aria-disabled:opacity-50";

/**
 * What became of a message the mailbox sent, when it isn't simply sent, and what can be done: try
 * again, or discard it, which takes its copy out of the mailbox too. What an agent wrote that waits
 * for approval anyone who reads the mailbox can approve, or reject, which discards it.
 */
export function SentNotice({
	workspace,
	mailbox,
	id,
	status,
	mine,
	reached = false,
	onChanged,
	onDiscarded,
}: {
	workspace: string;
	mailbox: string;
	id: string;
	status: SendStatus | null;
	/** Whether whoever reads it wrote it, who may discard it, as an owner or admin may. */
	mine: boolean;
	/** Whether some recipients have it already, when it can't be discarded any more. */
	reached?: boolean;
	/** After it was sent again, to read how it went. */
	onChanged: () => Promise<void> | void;
	onDiscarded: () => Promise<void> | void;
}) {
	const [pending, setPending] = useState(false);
	const [asking, setAsking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const admin = isAdminRole(useMyRole());
	const { legal } = useWorkspace();
	const clock = useReadersClock();
	// Once approved or sent again, the button pressed goes, and maybe all of this: what it says takes
	// the focus then, rather than nothing.
	const words = useRef<HTMLParagraphElement>(null);
	const [pressed, setPressed] = useState(false);
	const state = status?.state;
	useEffect(() => {
		if (pressed && state && document.activeElement === document.body) words.current?.focus();
	}, [pressed, state]);
	if (!status) return null;
	if (status.state === "sent") {
		if (!pressed) return null;
		return (
			<p ref={words} role="status" tabIndex={-1} className="sr-only">
				Sent
			</p>
		);
	}
	const held = status.state === "held";
	const discardable =
		(mine || admin) &&
		!reached &&
		(canSendAgain(status) || status.state === "waiting" || status.state === "discarded");

	async function change(action: "send-again" | "approve") {
		if (pending) return;
		setPending(true);
		setError(null);
		const result = await changeOutbox(workspace, mailbox, { action, message: id });
		setPending(false);
		if (result.ok) {
			setPressed(true);
			await onChanged();
		} else setError(result.error);
	}

	const Icon =
		held || status.state === "sending" || status.state === "waiting" ? Clock : CircleAlert;
	return (
		<div
			className={`space-y-3 rounded-lg border p-3 text-sm ${
				canSendAgain(status) ? "border-destructive/50" : ""
			}`}
		>
			<p
				ref={words}
				role="status"
				tabIndex={-1}
				className="flex items-start gap-2 focus-visible:outline-none"
			>
				<Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
				<span className="min-w-0">{said(status, clock, Boolean(legal?.notice))}</span>
			</p>
			{status.state === "refused" && status.code !== null && OPERATOR_CODES.has(status.code) && (
				<OperatorContact links={legal} lead="To have it turned on:" />
			)}
			{error && (
				<p role="alert" className="text-destructive">
					{error}
				</p>
			)}
			{held && (
				<div className="flex flex-wrap gap-2">
					<Button
						size="sm"
						onClick={() => void change("approve")}
						aria-disabled={pending}
						className={WAITING}
					>
						<Check aria-hidden />
						{pending ? "Sending…" : "Approve and send"}
					</Button>
					<Button size="sm" variant="ghost" onClick={() => setAsking(true)} disabled={pending}>
						Reject
					</Button>
				</div>
			)}
			{!held && (canSendAgain(status) || discardable) && (
				<div className="flex flex-wrap gap-2">
					{canSendAgain(status) && (
						<Button
							size="sm"
							variant="outline"
							onClick={() => void change("send-again")}
							aria-disabled={pending}
							className={WAITING}
						>
							<Send aria-hidden />
							{pending ? "Sending…" : "Send again"}
						</Button>
					)}
					{discardable && (
						<Button size="sm" variant="ghost" onClick={() => setAsking(true)} disabled={pending}>
							Discard
						</Button>
					)}
				</div>
			)}
			{asking && (
				<ConfirmDialog
					title={held ? "Reject this message?" : "Discard this message?"}
					confirmLabel={held ? "Reject" : "Discard"}
					onConfirm={async () => {
						const result = await changeOutbox(workspace, mailbox, {
							action: "discard",
							message: id,
						});
						// The dialog closes either way, and a refusal shows here.
						if (!result.ok) {
							setError(result.error);
							return;
						}
						await onDiscarded();
					}}
					onClose={() => setAsking(false)}
				>
					{status?.state === "uncertain"
						? "It may already have reached its recipients: no clear answer came back. It isn't tried again, and its copy, the only record of it here, goes from the mailbox for everyone."
						: "It won't be sent, and its copy goes from the mailbox for everyone."}
				</ConfirmDialog>
			)}
		</div>
	);
}

/**
 * What each recipient's mail server did with a sent message, as the provider's delivery events said,
 * trouble first. Nothing until an event arrives.
 */
export function DeliveryList({ deliveries }: { deliveries: Delivery[] }) {
	if (deliveries.length === 0) return null;
	const sorted = [...deliveries].sort(
		(a, b) =>
			DELIVERY_RANK[b.state] - DELIVERY_RANK[a.state] || a.recipient.localeCompare(b.recipient),
	);
	return (
		<section aria-label="Delivery" className="rounded-lg border p-3 text-sm">
			<ul className="space-y-2">
				{sorted.map((one) => {
					const Icon = isTrouble(one.state)
						? CircleAlert
						: one.state === "delivered"
							? CircleCheck
							: Clock;
					return (
						<li key={one.recipient} className="flex items-start gap-2">
							<Icon
								className={`mt-0.5 size-4 shrink-0 ${
									isTrouble(one.state) ? "text-destructive" : "text-muted-foreground"
								}`}
								aria-hidden
							/>
							<div className="min-w-0 flex-1">
								<p className="flex flex-wrap items-baseline gap-x-2">
									<span className="min-w-0 break-all font-medium">{one.recipient}</span>
									<span>{deliveryLabel(one.state)}</span>
									<span className="text-xs text-muted-foreground">
										<DateTime at={one.at} />
									</span>
								</p>
								<p className="text-muted-foreground">{deliveryMeaning(one.state)}</p>
								{one.detail && (
									<p className="break-words font-mono text-xs text-muted-foreground">
										{one.detail}
									</p>
								)}
							</div>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

/** Resend's answers that say it sent nothing and is busy. Others it waits after may have gone. */
const RESEND_BUSY = new Set(["resend:rate_limit_exceeded", "resend:resource_locked", "resend:429"]);

/** Refusals that only whoever runs this server can lift: sending is turned on in its account. */
const OPERATOR_CODES = new Set(["E_SENDER_DOMAIN_NOT_AVAILABLE", "E_SENDER_NOT_VERIFIED"]);

export function said(status: SendStatus, clock: (at: number) => string, operator = false): string {
	switch (status.state) {
		case "held": {
			const why =
				status.code === HELD_LEFT_CODE
					? "Whoever wrote this is no longer a member of the workspace, so Mail won't try it again by itself"
					: status.code === HELD_PAUSED_CODE
						? "The agent that wrote this was paused, so Mail won't try it again by itself"
						: "An agent wrote this, and its settings don't let it go on its own";
			return `${why}, so it waits for someone who reads this mailbox to approve it. Check who it goes to and what it says first.`;
		}
		case "sending":
			return "Sending…";
		case "waiting": {
			const when = status.nextAt ? ` at ${clock(status.nextAt)}` : " soon";
			// Without a code, its first try never began, as when a deploy came in between.
			if (!status.code) return `It isn't sent yet. Mail tries${when}.`;
			if (status.code === SENDER_UNCHECKED_CODE) {
				return `Mail couldn't check the address it's from just then, so it tries again${when}.`;
			}
			if (status.code === COPY_UNREAD_CODE) {
				return `Mail couldn't read its files from its copy just then, so it tries again${when}.`;
			}
			if (status.code === DIRECT_FULL_CODE) {
				return `A mailbox here that it goes to is full, so Mail tries again${when}. Those who have it already don't get it twice.`;
			}
			if (status.code === DIRECT_UNAVAILABLE_CODE) {
				return `Mail couldn't store it in a mailbox here just then, so it tries again${when}. Those who have it already don't get it twice.`;
			}
			if (!isResendCode(status.code)) return `Email Service is busy, so Mail tries again${when}.`;
			if (status.code === "resend:key_unavailable") {
				return `The workspace's Resend key couldn't be read just then, so Mail tries again${when}.`;
			}
			if (status.code === "resend:daily_quota_exceeded") {
				return `The Resend account has used its daily quota, so Mail tries again${when}.`;
			}
			return RESEND_BUSY.has(status.code)
				? `Resend is busy, so Mail tries again${when}.`
				: `Resend didn't say whether it went, so Mail asks again${when}. Resend knows it by its id, so it can't go twice.`;
		}
		case "uncertain":
			if (status.code === SENDER_CODE || status.code === SENDER_UNCHECKED_CODE) {
				return `An earlier try may have sent this. ${refusalReason(status.code)} Mail stopped there, so it may have gone or not.`;
			}
			if (status.code === COPY_UNREAD_CODE) {
				return "An earlier try may have sent this, and Mail couldn't read its files from its copy to try again, so it stopped. It may have gone or not. Send it again only if it didn't arrive.";
			}
			if (status.code === DIRECT_UNAVAILABLE_CODE) {
				return "Mail stopped while storing this in mailboxes here, so some may not have it. Sending it again can't give anyone a second copy.";
			}
			if (status.code === SUPPRESSED_CODE) {
				return "Resend didn't say whether a try went, and before the next one an address it goes to came onto this workspace's suppression list, so Mail stopped. It may have gone or not. An owner or admin can see the list in Settings, under Suppressions.";
			}
			if (status.code === KEY_CHANGED) {
				return "A try may have gone through the workspace's Resend key before it was replaced, and Resend can only tell a repeat sent with the same account, so Mail stopped. Send it again only if it didn't arrive.";
			}
			if (status.code !== null && isResendCode(status.code)) {
				const stopped = resendMaybeWent(status.code)
					? ""
					: ` Then Mail stopped: ${resendReason(status.code, status.detail)}`;
				return `Resend didn't say whether a try went, so it may have gone or not.${stopped} Sending it again within a day of the first try can't send it twice, as Resend knows it by its id. After that it could, so check first.`;
			}
			return `${
				status.code === "E_INTERNAL_SERVER_ERROR"
					? "Email Service failed while sending this"
					: "Mail lost touch with Email Service while sending this"
			}, so it may have gone or not. It isn't sent again by itself, so no one gets it twice. Send it again only if it didn't arrive.`;
		case "discarded":
			return "Discarded, so it won't be sent, but its copy is still here. Discard it again to take it out.";
		default:
			return `Not sent. ${refusalReason(status.code, status.detail, operator)}`;
	}
}
