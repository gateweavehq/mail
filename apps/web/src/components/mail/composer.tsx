import {
	Bold,
	ImagePlus,
	Italic,
	Link,
	List,
	ListOrdered,
	type LucideIcon,
	Paperclip,
	Quote,
	X,
} from "lucide-react";
import {
	type ClipboardEvent,
	type DragEvent,
	type FormEvent,
	type KeyboardEvent,
	type MouseEvent,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import {
	formatted,
	insertLink,
	insertPictures,
	type LineKind,
	type Pictures,
	type TextEdit,
	toggleEmphasis,
	toggleLines,
	withoutPicture,
} from "#/lib/formatting";
import { draftKey, dropKeptDraft, keepDraft, readKeptDraft } from "#/lib/kept-draft";
import {
	addedFilesRefusal,
	changeOutbox,
	isAddress,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS,
	MAX_RECIPIENTS,
	MAX_SUBJECT,
	MAX_TEXT,
	PICTURE_TYPES,
	type Sent,
	sendableType,
	typedAddresses,
} from "#/lib/outbox";
import { dataUrl, type Picture, readPictures, shownPicturesRefusal } from "#/lib/pictures";
import { formatSize } from "./message-view";

const LOST_ANSWER =
	"No answer came back, so it may have gone. Press Send again to find out: it won't go twice. Until then it can't be changed.";

/** After a reload the text is back, the files are not: it says which to add again. */
const filesNotKept = (names: string[]) =>
	`The page was loaded again and these files were not kept: ${names.join(", ")}. Add them again before sending.`;

/** What a message starts with. */
export interface Draft {
	to: string[];
	cc: string[];
	subject: string;
	text: string;
	/** Which of the mailbox's addresses it goes from. */
	from: string;
	/** Files it carries from the start, as a forward carries the message's own. */
	files?: File[];
}

/**
 * A message to write from a mailbox: who it goes to, its subject, its text with any formatting,
 * and its files, and, where the mailbox has more than one address it may send from, which. The
 * server checks all of it again.
 */
export function Composer({
	workspace,
	mailbox,
	senders,
	draft,
	replyTo = null,
	onSent,
	onCancel,
	onPendingChange,
}: {
	workspace: string;
	mailbox: string;
	/** The addresses the mailbox may send from. */
	senders: string[];
	draft: Draft;
	/** The message this answers, in the mailbox. */
	replyTo?: string | null;
	onSent: (sent: Sent) => Promise<void> | void;
	onCancel: () => void;
	/** While it is being sent, so that what holds it stays open until the answer comes. */
	onPendingChange?: (pending: boolean) => void;
}) {
	const id = useId();
	// What was typed here before the page was loaded again (a release, or a reload after a lost
	// answer): the same message under the same id, so that it still goes once.
	const keptKey = draftKey(workspace, mailbox, replyTo);
	const [kept] = useState(() => readKeptDraft(keptKey));
	// The draft's own id: sending it again, as after a lost answer, never sends it twice. A changed
	// text under the same id is refused (WEB-342); the composer then makes it a new message, keeping
	// what was typed.
	const [draftId, setDraftId] = useState(() => kept?.draftId ?? crypto.randomUUID());
	const toField = useRef<HTMLInputElement>(null);
	const textField = useRef<HTMLTextAreaElement>(null);
	const fileField = useRef<HTMLInputElement>(null);
	const pictureField = useRef<HTMLInputElement>(null);
	const attachButton = useRef<HTMLButtonElement>(null);
	const closeButton = useRef<HTMLButtonElement>(null);
	const [from, setFrom] = useState(kept && senders.includes(kept.from) ? kept.from : draft.from);
	const [to, setTo] = useState(kept?.to ?? draft.to.join(", "));
	const [cc, setCc] = useState(kept?.cc ?? draft.cc.join(", "));
	const [subject, setSubject] = useState(kept?.subject ?? draft.subject);
	const [text, setText] = useState(kept?.text ?? draft.text);
	const [added, setAdded] = useState<File[]>(draft.files ?? []);
	// The files among them that were put into the text. Each goes only while the text names it, and
	// is kept all the same, so that undoing brings it back.
	const [pictures, setPictures] = useState<Picture[]>([]);
	// While pictures are read, so that the message doesn't go without them.
	const [reading, setReading] = useState(false);
	const [preview, setPreview] = useState(false);
	// Files it starts with are checked as any added ones are, so one Mail won't send says so at once.
	const [error, setError] = useState<string | null>(() => {
		if (kept?.locked) return LOST_ANSWER;
		if (kept?.files.length) return filesNotKept(kept.files);
		return draft.files?.length ? addedFilesRefusal([], draft.files) : null;
	});
	const [pending, setPending] = useState(false);
	// Once an answer is lost the message may have gone as it was, and sending it again only says
	// what became of it, so a change made then would be dropped without a word: it can't be made.
	const [locked, setLocked] = useState(kept?.locked ?? false);

	// Kept in this tab while it differs from what the composer opened with, or may have gone.
	const changed =
		locked ||
		to !== draft.to.join(", ") ||
		cc !== draft.cc.join(", ") ||
		subject !== draft.subject ||
		text !== draft.text ||
		added.length > (draft.files?.length ?? 0);
	useEffect(() => {
		if (!changed) {
			// Put back to how it opened: nothing of it comes again.
			dropKeptDraft(keptKey);
			return;
		}
		keepDraft(keptKey, {
			draftId,
			from,
			to,
			cc,
			subject,
			text,
			files: added.map((file) => file.name),
			locked,
		});
	}, [changed, keptKey, draftId, from, to, cc, subject, text, added, locked]);
	// Leaving the page with a changed or unanswered message asks first.
	useEffect(() => {
		if (!changed) return;
		const ask = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", ask);
		return () => window.removeEventListener("beforeunload", ask);
	}, [changed]);
	const close = () => {
		dropKeptDraft(keptKey);
		onCancel();
	};

	// Where writing starts: a reply's text, above the quote, or a new message's first address, or
	// Close when there is nothing to write.
	useEffect(() => {
		if (senders.length === 0) {
			closeButton.current?.focus();
		} else if (replyTo && textField.current) {
			textField.current.focus();
			textField.current.setSelectionRange(0, 0);
			textField.current.scrollTop = 0;
		} else {
			toField.current?.focus();
		}
	}, [replyTo, senders.length]);

	/** The pictures as the text names them, each at the address `src` gives it. */
	const picturesBy = (src: (picture: Picture) => string) =>
		new Map(
			pictures.map((picture) => [picture.file.name, { src: src(picture), width: picture.width }]),
		);

	const inText = new Set(
		formatted(
			text,
			picturesBy(() => ""),
		).shown,
	);
	const isPicture = (file: File) => pictures.some((picture) => picture.file === file);
	/** The files the message goes with. */
	const files = added.filter((file) => !isPicture(file) || inText.has(file.name));

	/** What the HTML names a picture's file by: the draft's id keeps it apart from other mail's. */
	const idOf = (picture: Picture) => `picture${pictures.indexOf(picture) + 1}.${draftId}@mail`;

	const busy = (now: boolean) => {
		setPending(now);
		onPendingChange?.(now);
	};

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (pending || reading) return;
		const message = { to: typedAddresses(to), cc: typedAddresses(cc), subject, text };
		const made = formatted(
			text,
			picturesBy((picture) => `cid:${idOf(picture)}`),
		);
		const problem =
			problemWith(message) ??
			// Undoing can bring a picture back beside files added since.
			addedFilesRefusal([], files) ??
			shownPicturesRefusal(
				made.shown,
				(name) => pictures.find((picture) => picture.file.name === name)?.src ?? "",
			);
		if (problem) {
			setError(problem);
			return;
		}
		busy(true);
		setError(null);
		let result: Awaited<ReturnType<typeof changeOutbox<Sent>>>;
		try {
			const attachments = await readFiles(files, (file) => {
				const picture = pictures.find((one) => one.file === file);
				return picture ? idOf(picture) : null;
			});
			if (typeof attachments === "string") {
				setError(attachments);
				return;
			}
			result = await changeOutbox<Sent>(workspace, mailbox, {
				action: "send",
				...message,
				subject: subject.trim(),
				html: made.formatting ? made.html : null,
				attachments,
				replyTo,
				from,
				draft: draftId,
			});
		} finally {
			// Whatever happens, it can be written on or closed again.
			busy(false);
		}
		if (result.ok) {
			dropKeptDraft(keptKey);
			await onSent(result);
		} else if (result.lost) {
			setLocked(true);
			setError(LOST_ANSWER);
		} else {
			if (result.code === "draft_changed") {
				setDraftId(crypto.randomUUID());
				setLocked(false);
			}
			setError(result.error);
		}
	}

	// Ctrl or Cmd and Enter sends, as in most mail programs.
	function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
		if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
	}

	/** Changes the text as a toolbar button or its keys say, keeping what was typed undoable. */
	function edit(change: (value: string, start: number, end: number) => TextEdit) {
		const field = textField.current;
		if (!field || locked || pending) return;
		const made = change(field.value, field.selectionStart, field.selectionEnd);
		field.focus();
		field.setSelectionRange(made.from, made.to);
		// Typing it in keeps it in the field's own undo history, which setting the value would lose;
		// where a browser can't, the value is set instead.
		if (!document.execCommand("insertText", false, made.insert)) {
			const value = field.value.slice(0, made.from) + made.insert + field.value.slice(made.to);
			setText(value);
			requestAnimationFrame(() => field.setSelectionRange(made.selectFrom, made.selectTo));
			return;
		}
		field.setSelectionRange(made.selectFrom, made.selectTo);
	}

	const bold = () => edit((v, s, e) => toggleEmphasis(v, s, e, 2));
	const italic = () => edit((v, s, e) => toggleEmphasis(v, s, e, 1));
	const link = () => edit(insertLink);
	const tools: { label: string; keys?: string; icon: LucideIcon; run: () => void }[] = [
		{ label: "Bold", keys: "Ctrl+B", icon: Bold, run: bold },
		{ label: "Italic", keys: "Ctrl+I", icon: Italic, run: italic },
		{ label: "Link", keys: "Ctrl+K", icon: Link, run: link },
		...(
			[
				["Bulleted list", List, "bullet"],
				["Numbered list", ListOrdered, "number"],
				["Quote", Quote, "quote"],
			] as const
		).map(([label, icon, kind]: readonly [string, LucideIcon, LineKind]) => ({
			label,
			icon,
			run: () => edit((v, s, e) => toggleLines(v, s, e, kind)),
		})),
		{ label: "Picture", icon: ImagePlus, run: () => pictureField.current?.click() },
	];

	// The keys for bold, italic and a link, in the text.
	function onTextKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
		const run = ({ b: bold, i: italic, k: link } as Record<string, () => void>)[
			event.key.toLowerCase()
		];
		if (!run) return;
		event.preventDefault();
		run();
	}

	/** Adds files, unless one can't go; then none of them are added, and it says why. */
	function addFiles(more: File[]) {
		if (locked || pending || reading || more.length === 0) return;
		const refusal = addedFilesRefusal(files, more);
		setError(refusal);
		if (!refusal) setAdded([...added, ...more]);
	}

	/** Puts pictures into the text at the caret, unless one can't go; then none, and it says why. */
	async function addPictures(more: File[]) {
		if (locked || pending || reading || more.length === 0) return;
		setReading(true);
		setError(null);
		try {
			const made = await readPictures(
				more,
				added.map((file) => file.name),
			);
			const refusal =
				typeof made === "string"
					? made
					: addedFilesRefusal(
							files,
							made.map((picture) => picture.file),
						);
			if (typeof made === "string" || refusal) {
				setError(refusal);
				return;
			}
			const names = made.map((picture) => picture.file.name);
			setAdded([...added, ...made.map((picture) => picture.file)]);
			setPictures([...pictures, ...made]);
			edit((value, _start, end) => insertPictures(value, end, names));
		} finally {
			setReading(false);
		}
	}

	function onDragOver(event: DragEvent) {
		if (event.dataTransfer.types.includes("Files")) event.preventDefault();
	}

	function onDrop(event: DragEvent) {
		if (event.dataTransfer.files.length === 0) return;
		event.preventDefault();
		addFiles([...event.dataTransfer.files]);
	}

	// A picture pasted into the text goes there, and any other file with the message. What a
	// document or a sheet copies holds a picture of itself beside its text, and the text is meant.
	function onPaste(event: ClipboardEvent) {
		const { files: pasted, types } = event.clipboardData;
		if (pasted.length === 0 || types.includes("text/plain")) return;
		event.preventDefault();
		const all = [...pasted];
		if (all.every((file) => PICTURE_TYPES.includes(file.type))) void addPictures(all);
		else addFiles(all);
	}

	function removeFile(file: File) {
		setAdded(added.filter((one) => one !== file));
		if (isPicture(file)) {
			setPictures(pictures.filter((picture) => picture.file !== file));
			setText(withoutPicture(text, file.name));
		}
		// Its button goes with it, so the focus goes to where files are added.
		attachButton.current?.focus();
	}

	if (senders.length === 0) {
		return (
			<div className="space-y-3">
				<p className="text-sm text-muted-foreground">
					This mailbox can't send yet: none of its addresses is on a domain the workspace has
					proved. An owner or admin can add one on the Mailboxes page.
				</p>
				<Button ref={closeButton} type="button" size="sm" variant="outline" onClick={close}>
					Close
				</Button>
			</div>
		);
	}

	const addressProps = {
		autoComplete: "off",
		autoCapitalize: "none",
		spellCheck: false,
		inputMode: "email",
	} as const;
	const fixed = locked || pending || reading;
	const bytes = files.reduce((sum, file) => sum + file.size, 0);

	return (
		<form
			onSubmit={(event) => void onSubmit(event)}
			onKeyDown={onKeyDown}
			onDragOver={onDragOver}
			onDrop={onDrop}
			className="space-y-3"
			noValidate
		>
			<div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
				{senders.length > 1 ? (
					<>
						<Label htmlFor={`${id}-from`}>From</Label>
						<select
							id={`${id}-from`}
							value={from}
							disabled={locked}
							onChange={(event) => setFrom(event.target.value)}
							className="h-9 min-w-0 rounded-md border border-input bg-transparent px-3 text-base md:text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
						>
							{senders.map((address) => (
								<option key={address} value={address}>
									{address}
								</option>
							))}
						</select>
					</>
				) : (
					// Nothing to choose, so only said.
					<>
						<span className="text-sm font-medium">From</span>
						<span className="min-w-0 break-all text-sm">{from}</span>
					</>
				)}
				<Label htmlFor={`${id}-to`}>To</Label>
				<Input
					ref={toField}
					id={`${id}-to`}
					{...addressProps}
					value={to}
					readOnly={locked}
					onChange={(event) => setTo(event.target.value)}
					aria-describedby={`${id}-addresses`}
				/>
				<Label htmlFor={`${id}-cc`}>Cc</Label>
				<Input
					id={`${id}-cc`}
					{...addressProps}
					value={cc}
					readOnly={locked}
					onChange={(event) => setCc(event.target.value)}
					aria-describedby={`${id}-addresses`}
				/>
				<span />
				<p id={`${id}-addresses`} className="text-xs text-muted-foreground">
					Addresses only, separated by commas. Up to {MAX_RECIPIENTS} people in all.
				</p>
				<Label htmlFor={`${id}-subject`}>Subject</Label>
				<Input
					id={`${id}-subject`}
					autoComplete="off"
					maxLength={MAX_SUBJECT}
					value={subject}
					readOnly={locked}
					onChange={(event) => setSubject(event.target.value)}
				/>
			</div>
			<div className="rounded-md border border-input shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
				<div className="flex flex-wrap items-center gap-0.5 border-b border-input p-1">
					<fieldset
						disabled={fixed || preview}
						className="m-0 flex min-w-0 flex-wrap gap-0.5 border-0 p-0"
					>
						<legend className="sr-only">Formatting</legend>
						{tools.map(({ label, keys, icon: Icon, run }) => (
							<Button
								key={label}
								type="button"
								size="icon"
								variant="ghost"
								className="size-8"
								aria-label={label}
								title={keys ? `${label} (${keys})` : label}
								aria-keyshortcuts={keys?.replace("Ctrl", "Control")}
								onClick={run}
							>
								<Icon aria-hidden />
							</Button>
						))}
					</fieldset>
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="ml-auto aria-pressed:bg-accent aria-pressed:text-accent-foreground"
						aria-pressed={preview}
						onClick={() => setPreview(!preview)}
					>
						Preview
					</Button>
				</div>
				<Label htmlFor={`${id}-text`} className="sr-only">
					Message
				</Label>
				<Textarea
					ref={textField}
					id={`${id}-text`}
					rows={12}
					maxLength={MAX_TEXT}
					value={text}
					readOnly={locked}
					hidden={preview}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={onTextKeyDown}
					onPaste={onPaste}
					aria-describedby={`${id}-formatting`}
					className="rounded-none border-0 shadow-none focus-visible:ring-0"
				/>
				{preview && <Preview text={text} pictures={picturesBy((picture) => picture.src)} />}
			</div>
			<p id={`${id}-formatting`} className="text-xs text-muted-foreground">
				Marks such as **bold**, *italic* or &gt; for a quote format the text. With any, it goes as
				HTML too, beside the text as written.
			</p>
			<div className="space-y-2">
				<input
					ref={fileField}
					type="file"
					multiple
					hidden
					tabIndex={-1}
					aria-hidden
					onChange={(event) => {
						addFiles([...(event.target.files ?? [])]);
						event.target.value = "";
					}}
				/>
				<input
					ref={pictureField}
					type="file"
					accept={PICTURE_TYPES.join(",")}
					multiple
					hidden
					tabIndex={-1}
					aria-hidden
					onChange={(event) => {
						void addPictures([...(event.target.files ?? [])]);
						event.target.value = "";
					}}
				/>
				{files.length > 0 && (
					<ul aria-label="Files" className="flex flex-wrap gap-2">
						{files.map((file, index) => (
							<li
								// A file has no id of its own, and two may share a name.
								// biome-ignore lint/suspicious/noArrayIndexKey: a file's row holds nothing of its own to mix up.
								key={index}
								className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border py-1 pr-1 pl-2 text-sm"
							>
								{isPicture(file) ? (
									<ImagePlus className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
								) : (
									<Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
								)}
								<span className="min-w-0 truncate" title={file.name}>
									{file.name}
								</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{formatSize(file.size)}
									{isPicture(file) && ", in the text"}
								</span>
								<Button
									type="button"
									size="icon"
									variant="ghost"
									className="size-6"
									aria-label={`Remove ${file.name}`}
									disabled={fixed}
									onClick={() => removeFile(file)}
								>
									<X aria-hidden />
								</Button>
							</li>
						))}
					</ul>
				)}
				<div className="flex flex-wrap items-center gap-2">
					<Button
						ref={attachButton}
						type="button"
						size="sm"
						variant="outline"
						disabled={fixed}
						onClick={() => fileField.current?.click()}
					>
						<Paperclip aria-hidden />
						Attach files
					</Button>
					<span className="text-xs text-muted-foreground">
						{files.length > 0
							? `${files.length} of ${MAX_ATTACHMENTS} files, ${formatSize(bytes)} of ${formatSize(MAX_ATTACHMENT_BYTES)}.`
							: `Or drop them here. Up to ${MAX_ATTACHMENTS} files, ${formatSize(MAX_ATTACHMENT_BYTES)} together.`}
					</span>
				</div>
			</div>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<LiveButton type="submit" size="sm" disabled={pending || reading}>
					{pending ? "Sending…" : reading ? "Adding a picture…" : "Send"}
				</LiveButton>
				<Button type="button" size="sm" variant="ghost" onClick={close} disabled={pending}>
					Cancel
				</Button>
				<span className="text-xs text-muted-foreground">Ctrl+Enter sends.</span>
			</div>
		</form>
	);
}

/**
 * How the text will look formatted, on white as a message shows. The HTML is the formatting's own,
 * which reads no HTML from the text and links only to the web and mail, so it can be shown here.
 */
// A link in the preview opens in a tab of its own, so a click doesn't leave what is being written.
function openLink(event: MouseEvent<HTMLElement>) {
	const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
	if (!link) return;
	event.preventDefault();
	window.open(link.getAttribute("href") ?? "", "_blank", "noopener,noreferrer");
}

function Preview({ text, pictures }: { text: string; pictures: Pictures }) {
	const { html } = formatted(text, pictures);
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: a link's own Enter comes as a click.
		<section
			aria-label="Preview"
			onClick={openLink}
			className="max-h-[60vh] min-h-64 overflow-y-auto rounded-b-md bg-white p-4 text-sm leading-normal break-words text-black [color-scheme:light] [&_a]:text-blue-700 [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-3 [&_blockquote]:text-neutral-600 [&_img]:h-auto [&_img]:max-w-full [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6"
			// biome-ignore lint/security/noDangerouslySetInnerHtml: the formatting escapes all text and makes no tag but its own.
			dangerouslySetInnerHTML={{ __html: html || "<p>(nothing written)</p>" }}
		/>
	);
}

/** The files as a request gives them, in Base64, or why one couldn't be read. */
async function readFiles(
	files: File[],
	/** For a picture the text shows, the id its HTML names it by. */
	contentId: (file: File) => string | null,
): Promise<
	| {
			filename: string;
			contentType: string | null;
			content: string;
			contentId: string | null;
	  }[]
	| string
> {
	const read = [];
	for (const file of files) {
		try {
			read.push({
				filename: file.name,
				contentType: sendableType(file.type),
				content: await base64Of(file),
				contentId: contentId(file),
			});
		} catch {
			return `${file.name} couldn't be read. Remove it and attach it again.`;
		}
	}
	return read;
}

async function base64Of(file: File): Promise<string> {
	const url = await dataUrl(file);
	return url.slice(url.indexOf(",") + 1);
}

/** What's wrong with a message before it goes to the server, in words, or null. */
function problemWith(message: { to: string[]; cc: string[]; subject: string; text: string }) {
	const everyone = [...message.to, ...message.cc];
	if (message.to.length === 0) return "Say who it goes to.";
	const wrong = everyone.find((address) => !isAddress(address));
	if (wrong) return `"${wrong}" isn't an email address.`;
	if (everyone.length > MAX_RECIPIENTS) {
		return `One message can go to at most ${MAX_RECIPIENTS} people.`;
	}
	const lower = everyone.map((address) => address.toLowerCase());
	if (new Set(lower).size !== lower.length) return "An address is there twice.";
	if (!message.subject.trim()) return "Give it a subject.";
	if (!message.text.trim()) return "Write something to send.";
	return null;
}
