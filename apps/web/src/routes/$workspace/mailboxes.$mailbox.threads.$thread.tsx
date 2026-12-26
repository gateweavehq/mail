import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowLeft, ChevronDown, ChevronRight, Reply, ReplyAll, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import * as v from "valibot";
import { Composer } from "#/components/mail/composer";
import { MessageView, person, senderName } from "#/components/mail/message-view";
import {
	DeliveryList,
	deliveryTrouble,
	SentNotice,
	sentLabel,
} from "#/components/mail/sent-status";
import { Button } from "#/components/ui/button";
import { useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { formatDateTime, formatShortDate } from "#/lib/dates";
import { fileName } from "#/lib/file-names";
import {
	attachmentUrl,
	getMessage,
	getThread,
	type ListedMessage,
	type OpenedMessage,
} from "#/lib/mailbox";
import {
	canSendAgain,
	forwardedSubject,
	forwardedText,
	MAX_RECIPIENTS,
	quoted,
	type Sent,
} from "#/lib/outbox";
import { optionalOrDropped, wholeNumber } from "#/lib/search-schema";

const Search = v.object({
	// Where a page of older messages starts: the oldest message of the page after it.
	beforeAt: optionalOrDropped(v.pipe(wholeNumber(), v.minValue(0))),
	beforeId: optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(100))),
});

export const Route = createFileRoute("/$workspace/mailboxes/$mailbox/threads/$thread")({
	validateSearch: Search,
	loaderDeps: ({ search }) => search,
	loader: ({ params, deps }) =>
		getThread({
			data: {
				workspace: params.workspace,
				mailbox: params.mailbox,
				thread: params.thread,
				before:
					deps.beforeAt !== undefined && deps.beforeId
						? { arrivedAt: deps.beforeAt, id: deps.beforeId }
						: null,
			},
		}),
	head: ({ loaderData }) => ({
		meta: [{ title: `${loaderData?.subject || "Thread"} · Gateweave Mail` }],
	}),
	component: ThreadPage,
});

function ThreadPage() {
	const { slug } = useWorkspace();
	const { mailbox, thread } = Route.useParams();
	const search = Route.useSearch();
	const page = Route.useLoaderData();
	const router = useRouter();
	const navigate = useNavigate();
	const heading = useRef<HTMLHeadingElement>(null);

	// The loader marked the thread read, maybe after the sidebar counted it, which loads beside it.
	// Counting again once the thread is open keeps the sidebar's number true.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per thread opened.
	useEffect(() => {
		void router.invalidate({ filter: (match) => match.routeId === "/$workspace" });
	}, [thread]);

	if (!page) {
		return (
			<Notice
				title="Thread not found"
				action={
					<Button asChild variant="outline">
						<Link to="/$workspace/mailboxes/$mailbox" params={{ workspace: slug, mailbox }}>
							Back to the mailbox
						</Link>
					</Button>
				}
			>
				It doesn't exist, it has no messages left, or it isn't in a workspace you belong to.
			</Notice>
		);
	}

	// Read as the loader reads it: a page of older messages has both.
	const newer = search.beforeAt !== undefined && Boolean(search.beforeId);
	const deleted = async () => {
		if (page.count <= 1) {
			await navigate({
				to: "/$workspace/mailboxes/$mailbox",
				params: { workspace: slug, mailbox },
			});
			return;
		}
		if (newer && page.messages.length <= 1) {
			// That page has nothing left, so the reader goes back to the newest.
			await navigate({
				to: "/$workspace/mailboxes/$mailbox/threads/$thread",
				params: { workspace: slug, mailbox, thread },
			});
		} else {
			await router.invalidate();
		}
		// The deleted message had the focus, so it goes somewhere that says where the reader is.
		heading.current?.focus();
	};

	return (
		<div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<Link
					to="/$workspace/mailboxes/$mailbox"
					params={{ workspace: slug, mailbox }}
					aria-label={`Back to ${page.mailbox}`}
					className="-ml-2 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ArrowLeft className="size-4" aria-hidden />
					{page.mailbox}
				</Link>
				<h1
					ref={heading}
					tabIndex={-1}
					className="min-w-0 break-words text-xl font-semibold tracking-tight focus-visible:outline-none"
				>
					{page.subject || "(no subject)"}
				</h1>
				<p className="text-sm text-muted-foreground">
					{page.count === 1 ? "1 message" : `${page.count} messages`}
				</p>
			</header>

			{page.older && (
				<Button asChild size="sm" variant="outline">
					<Link
						to="/$workspace/mailboxes/$mailbox/threads/$thread"
						params={{ workspace: slug, mailbox, thread }}
						search={{ beforeAt: page.older.arrivedAt, beforeId: page.older.id }}
					>
						Older messages
					</Link>
				</Button>
			)}

			<ol aria-label="Messages in this thread" className="space-y-3">
				{page.messages.map((listed) => {
					const opened = listed.id === page.latest?.id ? page.latest : null;
					return (
						<ThreadMessage
							// A message that becomes the newest, when the one after it is deleted, opens.
							key={opened ? `${listed.id}:opened` : listed.id}
							listed={listed}
							opened={opened}
							senders={page.from}
							onDeleted={deleted}
							onChanged={() => router.invalidate()}
						/>
					);
				})}
			</ol>

			{!newer && page.latest && (
				// A reply begun in one thread doesn't follow the person into another.
				<ReplyToLatest key={thread} latest={page.latest} senders={page.from} />
			)}

			{newer && (
				<Button asChild size="sm" variant="outline">
					<Link
						to="/$workspace/mailboxes/$mailbox/threads/$thread"
						params={{ workspace: slug, mailbox, thread }}
					>
						Newest messages
					</Link>
				</Button>
			)}
		</div>
	);
}

/**
 * A reply to the thread's newest message, from the mailbox: it goes to whoever that message asks
 * replies to go to, or to everyone on it, quoting it. Once sent, its copy is the thread's newest
 * message.
 */
function ReplyToLatest({ latest, senders }: { latest: OpenedMessage; senders: string[] }) {
	const { slug } = useWorkspace();
	const { mailbox, thread } = Route.useParams();
	const router = useRouter();
	const navigate = useNavigate();
	// The message being answered, kept as it was when Reply was pressed: a newer one that comes in
	// meanwhile doesn't change what the reply answers.
	const [answering, setAnswering] = useState<OpenedMessage | null>(null);
	const [toAll, setToAll] = useState(false);
	const writing = answering !== null;
	const [said, setSaid] = useState("");
	const button = useRef<HTMLButtonElement>(null);
	const allButton = useRef<HTMLButtonElement>(null);
	const wasWriting = useRef(false);

	// Sent or not, the focus goes back to the button it came from rather than to nowhere.
	useEffect(() => {
		if (!writing && wasWriting.current) {
			((toAll && allButton.current) || button.current)?.focus();
		}
		wasWriting.current = writing;
	}, [writing, toAll]);

	const begin = (all: boolean) => {
		setSaid("");
		setToAll(all);
		setAnswering(latest);
	};
	const all = toAll ? (answering?.replyAll ?? null) : null;

	const sent = async (copy: Sent) => {
		setAnswering(null);
		setSaid(
			copy.state === "sent"
				? "Your reply is sent."
				: copy.state === "sending"
					? "Your reply is being sent."
					: copy.state === "waiting"
						? "Your reply waits to be sent."
						: "Your reply isn't sent. Its copy above says why.",
		);
		if (copy.threadId !== thread) {
			await navigate({
				to: "/$workspace/mailboxes/$mailbox/threads/$thread",
				params: { workspace: slug, mailbox, thread: copy.threadId },
			});
		} else {
			await router.invalidate();
		}
	};

	return (
		<section aria-label="Reply" className="space-y-3">
			{answering && (
				<div className="space-y-3 rounded-lg border p-4">
					{all && (
						<p className="text-sm font-medium">
							Reply to all: {all.to.length + all.cc.length} people
							{all.left > 0 && (
								<span className="block font-normal text-muted-foreground">
									{all.left === 1 ? "1 more was" : `${all.left} more were`} on the message and left
									out: one message can go to at most {MAX_RECIPIENTS} people.
								</span>
							)}
						</p>
					)}
					<Composer
						workspace={slug}
						mailbox={mailbox}
						senders={senders}
						replyTo={answering.id}
						draft={{
							to: (all ?? answering.reply).to,
							cc: (all ?? answering.reply).cc,
							subject: answering.reply.subject,
							text: quoted(
								answering.text,
								`On ${formatDateTime(answering.arrivedAt)}, ${answering.from ? person(answering.from) : "Someone"} wrote:`,
							),
							from: answering.reply.from ?? senders[0] ?? "",
						}}
						onSent={sent}
						onCancel={() => setAnswering(null)}
					/>
				</div>
			)}
			<div className="flex flex-wrap items-center gap-3">
				{!writing && (
					<>
						<Button ref={button} size="sm" onClick={() => begin(false)}>
							<Reply aria-hidden />
							Reply
						</Button>
						{latest.replyAll && (
							<Button ref={allButton} size="sm" variant="outline" onClick={() => begin(true)}>
								<ReplyAll aria-hidden />
								Reply to all
							</Button>
						)}
					</>
				)}
				{/* Always there, so that what it comes to say is read out. */}
				<p role="status" className="text-sm text-muted-foreground">
					{said}
				</p>
			</div>
		</section>
	);
}

/** One message of the thread: a line saying who and when, which opens to the whole message. */
function ThreadMessage({
	listed,
	opened,
	senders,
	onDeleted,
	onChanged,
}: {
	listed: ListedMessage;
	/** Already read, for the newest message, which starts open. */
	opened: OpenedMessage | null;
	/** The addresses the mailbox may send from, for a forward. */
	senders: string[];
	onDeleted: () => Promise<void>;
	/** After it was sent again, to read how it went. */
	onChanged: () => Promise<void>;
}) {
	const { slug } = useWorkspace();
	const { mailbox } = Route.useParams();
	const [open, setOpen] = useState(opened !== null);
	// The newest message comes with the page, so it is as fresh as the page; another is read when
	// opened, and read again when it changes here, as when it is approved.
	const [loaded, setLoaded] = useState<OpenedMessage | null>(null);
	const message = opened ?? loaded;
	const [trouble, setTrouble] = useState<string | null>(null);
	const [forwarding, setForwarding] = useState(false);
	const id = useId();
	const Chevron = open ? ChevronDown : ChevronRight;

	const toggle = async () => {
		if (open) {
			setOpen(false);
			return;
		}
		setOpen(true);
		if (!message) await load();
	};

	async function load() {
		setTrouble(null);
		try {
			const read = await getMessage({ data: { workspace: slug, mailbox, message: listed.id } });
			if (read) setLoaded(read);
			else setTrouble("This message is gone.");
		} catch {
			setTrouble("It didn't load. Close it and try again.");
		}
	}

	return (
		<li>
			<article aria-labelledby={`${id}-heading`} className="rounded-lg border">
				<h2 id={`${id}-heading`} className="text-sm">
					<button
						type="button"
						aria-expanded={open}
						aria-controls={`${id}-body`}
						onClick={toggle}
						className="flex w-full items-baseline gap-3 rounded-lg px-4 py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
					>
						<Chevron className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden />
						<span className="min-w-0 flex-1 truncate font-medium">{senderName(listed.from)}</span>
						{listed.sent &&
							sentLabel(listed.sent.status, listed.sent.deliveries, listed.sent.recipients) && (
								<span
									className={`shrink-0 self-center rounded-full border px-2 text-xs ${
										canSendAgain(listed.sent.status) || deliveryTrouble(listed.sent.deliveries)
											? "border-destructive/50 text-foreground"
											: "text-muted-foreground"
									}`}
								>
									{sentLabel(listed.sent.status, listed.sent.deliveries, listed.sent.recipients)}
								</span>
							)}
						{listed.verifiedDomain && (
							<span
								className="flex max-w-[40%] shrink-0 items-center gap-1 self-center text-xs text-muted-foreground"
								title={`Proved to come from ${listed.verifiedDomain}`}
							>
								<ShieldCheck className="size-3.5 shrink-0" aria-hidden />
								<span className="sr-only">Sent from </span>
								<span className="truncate">{listed.verifiedDomain}</span>
							</span>
						)}
						<time
							className="shrink-0 text-xs text-muted-foreground"
							dateTime={new Date(listed.arrivedAt).toISOString()}
							title={formatDateTime(listed.arrivedAt)}
						>
							{formatShortDate(listed.arrivedAt)}
						</time>
					</button>
				</h2>
				{open && (
					<div id={`${id}-body`} className="space-y-4 border-t px-4 py-4">
						{listed.sent && (
							<SentNotice
								workspace={slug}
								mailbox={mailbox}
								id={listed.id}
								status={listed.sent.status}
								mine={listed.sent.mine}
								reached={listed.sent.deliveries.some((one) => one.state === "delivered")}
								onChanged={async () => {
									await onChanged();
									if (!opened && loaded) await load();
								}}
								onDiscarded={onDeleted}
							/>
						)}
						{listed.sent && <DeliveryList deliveries={listed.sent.deliveries} />}
						{message ? (
							<>
								<MessageView
									workspace={slug}
									mailbox={mailbox}
									message={message}
									onDeleted={onDeleted}
									onForward={senders.length > 0 ? () => setForwarding(true) : undefined}
									level={3}
								/>
								{forwarding && (
									<ForwardMessage
										message={message}
										senders={senders}
										onDone={() => setForwarding(false)}
									/>
								)}
							</>
						) : trouble ? (
							<p role="alert" className="text-sm text-destructive">
								{trouble}
							</p>
						) : (
							<p className="text-sm text-muted-foreground">Opening…</p>
						)}
					</div>
				)}
			</article>
		</li>
	);
}

/**
 * A forward of one message, from the mailbox: to nobody yet, with "Fwd:" on its subject, the
 * message quoted below who wrote it, and its files, read again from the mailbox through the same
 * downloads its page links. Once sent, its copy opens in a thread of its own.
 */
function ForwardMessage({
	message,
	senders,
	onDone,
}: {
	message: OpenedMessage;
	senders: string[];
	onDone: () => void;
}) {
	const { slug } = useWorkspace();
	const { mailbox, thread } = Route.useParams();
	const router = useRouter();
	const navigate = useNavigate();
	const [files, setFiles] = useState<File[] | null>(null);
	const [trouble, setTrouble] = useState<string | null>(null);

	useEffect(() => {
		let current = true;
		Promise.all(
			message.attachments.map(async (attachment, index) => {
				const answer = await fetch(attachmentUrl(slug, mailbox, message.id, index));
				if (!answer.ok) throw new Error(`attachment ${index}: ${answer.status}`);
				// As the download is saved, so the file goes on under the name the reader saw.
				const name = attachment.name ? fileName(attachment.name) : "attachment";
				return new File([await answer.blob()], name, { type: attachment.type });
			}),
		).then(
			(read) => current && setFiles(read),
			() => current && setTrouble("Its files didn't load. Close this and forward it again."),
		);
		return () => {
			current = false;
		};
	}, [slug, mailbox, message]);

	const sent = async (copy: Sent) => {
		onDone();
		if (copy.threadId !== thread) {
			await navigate({
				to: "/$workspace/mailboxes/$mailbox/threads/$thread",
				params: { workspace: slug, mailbox, thread: copy.threadId },
			});
		} else {
			await router.invalidate();
		}
	};

	return (
		<section aria-label="Forward" className="rounded-lg border p-4">
			{trouble ? (
				<div className="flex flex-wrap items-center gap-3">
					<p role="alert" className="text-sm text-destructive">
						{trouble}
					</p>
					<Button size="sm" variant="outline" onClick={onDone}>
						Close
					</Button>
				</div>
			) : files === null ? (
				<p role="status" className="text-sm text-muted-foreground">
					Getting its files…
				</p>
			) : (
				<Composer
					workspace={slug}
					mailbox={mailbox}
					senders={senders}
					draft={{
						to: [],
						cc: [],
						subject: forwardedSubject(message.subject),
						text: forwardedText(message.text, {
							from: message.from ? person(message.from) : "(none)",
							date: formatDateTime(message.arrivedAt),
							subject: message.subject,
							to: message.to.map(person),
							cc: message.cc.map(person),
						}),
						from: message.reply.from ?? senders[0] ?? "",
						files,
					}}
					onSent={sent}
					onCancel={onDone}
				/>
			)}
		</section>
	);
}
