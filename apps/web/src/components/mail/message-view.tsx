import {
	Forward,
	Image,
	ImageOff,
	Link2,
	Paperclip,
	Send,
	ShieldAlert,
	ShieldCheck,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { SentFor } from "#/components/mail/sent-context";
import { DateTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { fileName } from "#/lib/file-names";
import { changeImageSenders, rememberImageChoice, useImageChoice } from "#/lib/images";
import {
	attachmentUrl,
	deleteMessage,
	htmlUrl,
	type OpenedMessage,
	originalUrl,
	type Person,
} from "#/lib/mailbox";

/**
 * A message's headers, who sent it as far as anything proves, its HTML or text and attachments, and
 * what can be done with it. The page around it gives the subject.
 */
export function MessageView({
	workspace,
	mailbox,
	message,
	onDeleted,
	onForward,
	level = 2,
}: {
	workspace: string;
	mailbox: string;
	message: OpenedMessage;
	/** After someone moved it to the Trash. */
	onDeleted: () => Promise<void> | void;
	/** Where the page can write from the mailbox: begins a forward of the message. */
	onForward?: () => void;
	/** The level of its own headings, one below the page's heading for it. */
	level?: 2 | 3;
}) {
	const Heading = level === 2 ? "h2" : "h3";
	return (
		<div className="space-y-6">
			<div className="space-y-3">
				<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
					<dt className="text-muted-foreground">From</dt>
					<dd className="min-w-0 break-words">{message.from ? person(message.from) : "(none)"}</dd>
					{message.to.length > 0 && (
						<>
							<dt className="text-muted-foreground">To</dt>
							<dd className="min-w-0 break-words">{message.to.map(person).join(", ")}</dd>
						</>
					)}
					{message.cc.length > 0 && (
						<>
							<dt className="text-muted-foreground">Cc</dt>
							<dd className="min-w-0 break-words">{message.cc.map(person).join(", ")}</dd>
						</>
					)}
					<dt className="text-muted-foreground">{message.sent ? "Written" : "Arrived"}</dt>
					<dd>
						<DateTime at={message.arrivedAt} />
					</dd>
				</dl>
				<Sender message={message} />
			</div>

			{/* A new message starts as its sender's choice says, even where the page stays mounted. */}
			<Body key={message.id} workspace={workspace} mailbox={mailbox} message={message} />

			{message.attachments.length > 0 && (
				<section aria-label="Attachments" className="space-y-2">
					<Heading className="text-sm font-semibold">Attachments</Heading>
					<ul className="space-y-1 text-sm">
						{message.attachments.map((attachment, index) => (
							// Attachments have no id of their own, and the list never changes.
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							<li key={index} className="flex items-center gap-2">
								<Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden />
								{/* A plain link: the file always downloads, and never opens as a page here. */}
								<a
									href={attachmentUrl(workspace, mailbox, message.id, index)}
									download
									className="min-w-0 break-all underline underline-offset-4 hover:text-foreground"
								>
									{/* As the download is saved: the sender's name could turn its own text around. */}
									{attachment.name ? fileName(attachment.name) : "(no name)"}
								</a>
								<span className="shrink-0 text-muted-foreground">
									{attachment.type}, {formatSize(attachment.size)}
								</span>
							</li>
						))}
					</ul>
					<p className="text-sm text-muted-foreground">
						Files download to your device. Whoever sent them chose what they hold, so open only what
						you expect.
					</p>
				</section>
			)}

			<div className="flex flex-wrap items-start gap-2">
				{onForward && (
					<Button size="sm" variant="outline" onClick={onForward}>
						<Forward aria-hidden />
						Forward
					</Button>
				)}
				<Button asChild size="sm" variant="outline">
					{/* A plain link: the download is a file, not a page of the app. */}
					<a href={originalUrl(workspace, mailbox, message.id)} download>
						Download the original ({formatSize(message.size)})
					</a>
				</Button>
				<DeleteMessage
					key={message.id}
					workspace={workspace}
					mailbox={mailbox}
					id={message.id}
					onDeleted={onDeleted}
				/>
			</div>
		</div>
	);
}

/**
 * The message as its sender formatted it, when it has HTML, or its text. The HTML is a page of its
 * own in a frame that runs nothing and, until the reader asks, loads nothing from elsewhere; see
 * `server/mailbox/html.ts`. Images show by themselves when the reader allowed the domain the
 * message was proved to come from (`lib/images.ts`), and the page says so. A frame without scripts
 * can't say how tall it is, so it has a height of its own, which the reader can drag. The buttons
 * stay where they are when pressed, and say what they would do next, so the focus stays on them.
 */
function Body({
	workspace,
	mailbox,
	message,
}: {
	workspace: string;
	mailbox: string;
	message: OpenedMessage;
}) {
	const [asText, setAsText] = useState(false);
	// What the reader chose for this view; what they chose for its sender while the page has been
	// open, which every message of theirs here follows at once; or else what the server said.
	const [shown, setShown] = useState<boolean | null>(null);
	const domain = message.verifiedDomain;
	const choice = useImageChoice(workspace, domain);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const allowed = choice ?? message.imagesAllowed;
	const images = shown ?? allowed;
	const formatted = message.hasHtml && !asText;

	async function choose(allow: boolean) {
		// Not disabled meanwhile, which would take the focus from it: a second press does nothing.
		if (!domain || busy) return;
		setBusy(true);
		setError(null);
		const answer = await changeImageSenders(
			workspace,
			allow ? { action: "allow", mailbox, message: message.id } : { action: "stop", domain },
		);
		setBusy(false);
		if (!answer.ok) {
			setError(answer.error);
			return;
		}
		rememberImageChoice(workspace, answer.domain, allow);
		setShown(null);
	}

	// Said where a screen reader hears it change, as pressing a button only changes its label.
	const state = !images
		? "Remote images are off, so the sender can't tell you opened this."
		: allowed && domain
			? `Images show by themselves for any mail proved to come from ${domain}, as you chose. Its sender can tell you opened this.`
			: "";

	return (
		<div className="space-y-2">
			{message.hasHtml && (
				<div className="flex flex-wrap items-center gap-2">
					<Button size="sm" variant="outline" onClick={() => setAsText(!asText)}>
						{asText ? "Show formatted" : "Show as text"}
					</Button>
					{formatted && message.remoteImages && (
						<>
							<Button size="sm" variant="outline" onClick={() => setShown(!images)}>
								{images ? "Hide remote images" : "Show remote images"}
							</Button>
							{/* Only a proved domain: a From that nothing proves can be anyone's. */}
							{domain && (
								<Button
									size="sm"
									variant="outline"
									className="h-auto min-h-8 max-w-full whitespace-normal break-all text-left"
									onClick={() => void choose(!allowed)}
								>
									{allowed
										? `Stop showing images from ${domain}`
										: `Always show images from ${domain}`}
								</Button>
							)}
							<p
								role="status"
								className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground empty:hidden"
							>
								{state && (
									<>
										{images ? (
											<Image className="size-4 shrink-0" aria-hidden />
										) : (
											<ImageOff className="size-4 shrink-0" aria-hidden />
										)}
										<span className="min-w-0 break-words">{state}</span>
									</>
								)}
							</p>
						</>
					)}
				</div>
			)}
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{formatted ? (
				<div className="h-[70vh] min-h-80 resize-y overflow-hidden rounded-lg border bg-white">
					<iframe
						title="The message, as its sender formatted it"
						src={htmlUrl(workspace, mailbox, message.id, images)}
						// The same as the page's own policy says; either one is enough.
						sandbox="allow-popups allow-popups-to-escape-sandbox"
						referrerPolicy="no-referrer"
						className="size-full"
					/>
				</div>
			) : (
				<pre className="whitespace-pre-wrap break-words rounded-lg border p-4 font-sans text-sm">
					{message.text || <span className="text-muted-foreground">(no text)</span>}
				</pre>
			)}
			{(formatted ? message.htmlCut : message.textCut) && (
				<p className="text-sm text-muted-foreground">
					{formatted ? "This message" : "The text"} is too long to show in full. Download the
					original for the rest.
				</p>
			)}
		</div>
	);
}

/** Moves the message to the Trash, from which anyone who reads the mailbox can restore it. */
function DeleteMessage({
	workspace,
	mailbox,
	id,
	onDeleted,
}: {
	workspace: string;
	mailbox: string;
	id: string;
	onDeleted: () => Promise<void> | void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Mail not sent yet can't go in the Trash. An owner or admin is asked once before it goes for good.
	const [askForGood, setAskForGood] = useState(false);

	return (
		<>
			{askForGood && (
				<ConfirmDialog
					title="Delete this message for good?"
					confirmLabel="Delete for good"
					onClose={() => setAskForGood(false)}
					onConfirm={async () => {
						const result = await deleteMessage(workspace, mailbox, id, true);
						setAskForGood(false);
						if (!result.ok) {
							setError(result.error);
							return;
						}
						await onDeleted();
					}}
				>
					It isn't sent yet, so it can't go to the Trash. Deleting it removes it and its files for
					good, and it isn't sent to anyone it hasn't reached yet. This can't be undone.
				</ConfirmDialog>
			)}
			<Button
				size="sm"
				variant="outline"
				disabled={busy}
				onClick={() =>
					void (async () => {
						setBusy(true);
						setError(null);
						const result = await deleteMessage(workspace, mailbox, id);
						setBusy(false);
						if (!result.ok) {
							setError(result.error);
							if (result.canDeleteForGood) setAskForGood(true);
							return;
						}
						await onDeleted();
					})()
				}
			>
				<Trash2 aria-hidden />
				Move to Trash
			</Button>
			{error && (
				<p role="alert" className="basis-full text-sm text-destructive">
					{error}
				</p>
			)}
		</>
	);
}

/**
 * Whether the From header can be believed. Only Cloudflare's DMARC pass, for the domain of the
 * address shown, says that domain sent the message. The name in front of the address is the
 * sender's to write, so the domain is named. Anything else may be forged. A message the mailbox
 * sent was written here, by someone in the workspace.
 */
function Sender({ message }: { message: OpenedMessage }) {
	if (message.sent) {
		const { context } = message.sent;
		return (
			<>
				<p className="flex items-center gap-2 text-sm text-muted-foreground">
					<Send className="size-4 shrink-0" aria-hidden />
					<span className="min-w-0 break-words">
						Written in this mailbox
						{message.sent.by ? (
							<>
								{" "}
								by <span className="font-medium text-foreground">{message.sent.by}</span>
							</>
						) : null}
						{message.sent.approval ? (
							<>
								, approved
								{message.sent.approval.by ? (
									<>
										{" "}
										by{" "}
										<span className="font-medium text-foreground">{message.sent.approval.by}</span>
									</>
								) : null}
							</>
						) : null}
						.
					</span>
				</p>
				{context && (
					// Mail checks only that it is an https link: what it says is the writer's.
					<p className="flex items-center gap-2 text-sm text-muted-foreground">
						<Link2 className="size-4 shrink-0" aria-hidden />
						<span className="min-w-0 break-words">
							{message.sent.mine ? "You said" : "Its writer said"} it is for{" "}
							<SentFor context={context} />.
						</span>
					</p>
				)}
			</>
		);
	}
	if (message.verifiedDomain) {
		return (
			<p className="flex items-start gap-2 text-sm text-muted-foreground">
				<ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
				<span className="min-w-0 break-words">
					Sent from <span className="font-medium text-foreground">{message.verifiedDomain}</span>,
					{message.dmarc === null
						? " by a mailbox on this server that holds the domain."
						: " which DMARC proved."}{" "}
					The name in front of the address isn't checked.
				</span>
			</p>
		);
	}
	return (
		<p className="flex items-center gap-2 text-sm text-muted-foreground">
			<ShieldAlert className="size-4 shrink-0" aria-hidden />
			Nothing proves who sent this message
			{message.dmarc ? ` (DMARC: ${message.dmarc})` : ""}, so don't trust the sender it names.
		</p>
	);
}

export function person({ name, address }: Person): string {
	if (name && address) return `${name} <${address}>`;
	return name || address;
}

/** What a sender is called in a short line: their name, or else their address. */
export function senderName(from: Person | null): string {
	if (!from) return "(no sender)";
	return from.name || from.address || "(no sender)";
}

export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
