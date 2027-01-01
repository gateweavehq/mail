import { createFileRoute } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import { Label } from "#/components/ui/label";
import { isAdminRole, useMyRole, useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import {
	type Archive,
	type ArchiveMailbox,
	ImportProblem,
	type ImportProblemCode,
	ImportRefused,
	importMailbox,
	type LiveHistory,
	matchingMailbox,
	openArchive,
	type Projection,
	projectMailbox,
	readHistory,
} from "#/lib/agentic-inbox";
import { type Directory, getDirectory } from "#/lib/directory";
import { canKeepHistory } from "#/lib/history-keeping";
import { LIMIT_WORDS, planState, SKIP } from "#/lib/import-plan";

export const Route = createFileRoute("/$workspace/settings/import")({
	head: () => ({ meta: [{ title: "Import mail · Gateweave Mail" }] }),
	loader: async ({ params }) => {
		const [directory, keeps] = await Promise.all([
			getDirectory({ data: params.workspace }),
			canKeepHistory({ data: params.workspace }),
		]);
		return { directory, keeps };
	},
	component: ImportSettings,
});

const PROBLEM_WORDS: Record<ImportProblemCode, string> = {
	ENVELOPE_INVALID: "This file is not an archive made by the Agentic Inbox export.",
	KEY_PKCS1:
		"This key is in the older RSA form. Convert it first: openssl pkcs8 -topk8 -nocrypt -in old.pem -out new.pem",
	KEY_INVALID: "This file is not a private key in PEM form.",
	KEY_TOO_SMALL: "The key is shorter than 3072 bits, which the export never uses.",
	DECRYPT_FAILED: "The key does not open this archive, or the archive was changed after export.",
	ARCHIVE_INVALID: "The archive opened, but what it holds is not in the expected shape.",
};

const MiB = 1024 * 1024;
const megabytes = (bytes: number) => `${(bytes / MiB).toFixed(bytes < MiB ? 2 : 1)} MiB`;

type Outcome = "written" | "matched" | "conflict" | "failed";

interface Row {
	mailbox: ArchiveMailbox;
	target: string;
	projection: Projection | null;
	/** What the target holds now: null for nothing, undefined while unknown or unreadable. */
	live: LiveHistory | null | undefined;
	replace: boolean;
	outcome?: Outcome;
	/** Why the server would not take it. */
	refusal?: string;
}

function ImportSettings() {
	const admin = isAdminRole(useMyRole());
	const { directory, keeps } = Route.useLoaderData();
	return (
		<section aria-labelledby="import-heading" className="space-y-4">
			<div className="space-y-1">
				<h2 id="import-heading" className="text-sm font-semibold">
					Import mail
				</h2>
				<p className="text-sm text-muted-foreground">
					Bring the mail of a Cloudflare Agentic Inbox into this workspace's mailboxes, from an
					archive made by its export. The archive and its key are opened in this page: neither is
					sent anywhere. Each mailbox gets the old mail under "Imported history". Drafts are not in
					the archive, and nothing here changes where new mail goes.
				</p>
			</div>
			{!directory ? (
				<Notice title="Import unavailable">You are no longer a member of this workspace.</Notice>
			) : admin && !keeps ? (
				<Notice title="Import unavailable">
					This server has no SECRETS_KEY of 32 bytes or more, and imported mail is only kept sealed.
					Ask whoever runs the server to set one, then import.
				</Notice>
			) : admin ? (
				<Importer directory={directory} />
			) : (
				<p className="text-sm text-muted-foreground">Only an owner or admin can import mail.</p>
			)}
		</section>
	);
}

function Importer({ directory }: { directory: Directory }) {
	const [archive, setArchive] = useState<Archive | null>(null);
	if (!archive) return <OpenArchive onOpen={setArchive} />;
	return <Plan archive={archive} directory={directory} onClose={() => setArchive(null)} />;
}

function OpenArchive({ onOpen }: { onOpen: (archive: Archive) => void }) {
	const [problem, setProblem] = useState<string | null>(null);
	const [opening, setOpening] = useState(false);

	async function open(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = new FormData(event.currentTarget);
		const archiveFile = form.get("archive");
		const keyFile = form.get("key");
		if (!(archiveFile instanceof File) || !archiveFile.size) {
			setProblem("Choose the archive file.");
			return;
		}
		if (!(keyFile instanceof File) || !keyFile.size) {
			setProblem("Choose the private key.");
			return;
		}
		setOpening(true);
		setProblem(null);
		try {
			onOpen(await openArchive(await archiveFile.text(), await keyFile.text()));
		} catch (error) {
			setProblem(
				error instanceof ImportProblem
					? PROBLEM_WORDS[error.code]
					: "The archive could not be opened.",
			);
		} finally {
			setOpening(false);
		}
	}

	return (
		<form onSubmit={(event) => void open(event)} className="space-y-4">
			<div className="space-y-1.5">
				<Label htmlFor="import-archive">Archive</Label>
				<input
					id="import-archive"
					name="archive"
					type="file"
					accept=".json,application/json"
					className="block w-full text-sm file:mr-3 file:h-9 file:rounded-md file:border file:bg-transparent file:px-3 file:text-sm"
				/>
				<p className="text-xs text-muted-foreground">
					The file the export wrote, such as source-archive.enc.json.
				</p>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor="import-key">Private key</Label>
				<input
					id="import-key"
					name="key"
					type="file"
					accept=".pem,.key,text/plain"
					className="block w-full text-sm file:mr-3 file:h-9 file:rounded-md file:border file:bg-transparent file:px-3 file:text-sm"
				/>
				<p className="text-xs text-muted-foreground">
					The private half of the key the archive was made for, in PEM form. It stays in this page.
				</p>
			</div>
			{problem && (
				<p role="alert" className="text-sm text-destructive">
					{problem}
				</p>
			)}
			<LiveButton type="submit" disabled={opening}>
				{opening ? "Opening…" : "Open archive"}
			</LiveButton>
		</form>
	);
}

function Plan({
	archive,
	directory,
	onClose,
}: {
	archive: Archive;
	directory: Directory;
	onClose: () => void;
}) {
	const { id: workspaceId, slug } = useWorkspace();
	const [rows, setRows] = useState<Row[]>(() =>
		archive.mailboxes.map((mailbox) => ({
			mailbox,
			target: matchingMailbox(directory, mailbox.email) ?? "",
			projection: null,
			live: undefined,
			replace: false,
		})),
	);
	const [running, setRunning] = useState<number | null>(null);
	const targets = rows.map((row) => row.target).join("\n");

	// Each body names its target, so it is built again whenever a mapping changes.
	useEffect(() => {
		let current = true;
		const chosen = targets.split("\n");
		void (async () => {
			const built = await Promise.all(
				archive.mailboxes.map(async (mailbox, index) => {
					const target = chosen[index] ?? "";
					if (!target || target === SKIP) return { projection: null, live: undefined };
					const [projection, live] = await Promise.all([
						projectMailbox(mailbox, workspaceId, target),
						readHistory(slug, target),
					]);
					return { projection, live };
				}),
			);
			if (!current) return;
			setRows((previous) =>
				previous.map((row, index) => ({
					...row,
					...built[index],
					outcome: undefined,
					refusal: undefined,
				})),
			);
		})();
		return () => {
			current = false;
		};
	}, [archive, targets, slug, workspaceId]);

	const plan = planState(rows);
	const { ready, wanted } = plan;
	const canImport = running === null && plan.canImport;
	const totals = rows.reduce(
		(n, row) => ({
			messages: n.messages + (row.projection?.counts.messages ?? 0),
			folders: n.folders + (row.projection?.counts.folders ?? 0),
			attachments: n.attachments + (row.projection?.counts.attachments ?? 0),
		}),
		{ messages: 0, folders: 0, attachments: 0 },
	);

	async function run() {
		for (const [index, row] of rows.entries()) {
			const projection = row.projection;
			if (row.target === SKIP || !projection?.ok || row.live === undefined) continue;
			setRunning(index);
			let outcome: Outcome;
			let refusal: string | undefined;
			try {
				outcome = await importMailbox(slug, row.target, projection, row.live);
			} catch (error) {
				outcome = error instanceof Error && error.message === "conflict" ? "conflict" : "failed";
				refusal = error instanceof ImportRefused ? error.message : undefined;
			}
			const live = await readHistory(slug, row.target);
			setRows((previous) =>
				previous.map((item, i) => (i === index ? { ...item, outcome, refusal, live } : item)),
			);
			// Stop at the first mailbox that went wrong; the ones before it are kept.
			if (outcome === "conflict" || outcome === "failed") break;
		}
		setRunning(null);
	}

	const done = rows.filter((row) => row.outcome === "written" || row.outcome === "matched").length;
	const stopped = rows.some((row) => row.outcome === "conflict" || row.outcome === "failed");

	return (
		<div className="space-y-6">
			<p className="text-sm">
				The archive holds {archive.mailboxes.length}{" "}
				{archive.mailboxes.length === 1 ? "address" : "addresses"}: {totals.messages} messages,{" "}
				{totals.folders} folders and {totals.attachments} files in all. Choose the mailbox each one
				goes to. A mailbox takes at most {LIMIT_WORDS.bytes}, {LIMIT_WORDS.messages},{" "}
				{LIMIT_WORDS.folders} and {LIMIT_WORDS.attachments}.
			</p>
			<ul className="divide-y rounded-md border">
				{rows.map((row, index) => (
					<MailboxRow
						key={row.mailbox.email}
						row={row}
						index={index}
						directory={directory}
						state={ready[index] ?? { ok: false, words: "" }}
						busy={running !== null}
						importing={running === index}
						onTarget={(target) =>
							setRows((previous) =>
								previous.map((item, i) =>
									i === index
										? { ...item, target, projection: null, live: undefined, replace: false }
										: item,
								),
							)
						}
						onReplace={(replace) =>
							setRows((previous) =>
								previous.map((item, i) => (i === index ? { ...item, replace } : item)),
							)
						}
					/>
				))}
			</ul>
			<div aria-live="polite" className="text-sm">
				{running !== null && (
					<p>
						Importing {running + 1} of {rows.length}…
					</p>
				)}
				{running === null && done > 0 && done === wanted && (
					<p>
						Done: every mailbox you chose holds the archive's mail. Running the import again changes
						nothing.
					</p>
				)}
				{running === null && stopped && (
					<p className="text-destructive">
						The import stopped. The mailboxes marked done keep their mail; import again to go on
						from where it stopped.
					</p>
				)}
			</div>
			<div className="flex flex-wrap gap-2">
				<Button type="button" onClick={() => void run()} disabled={!canImport}>
					{done && !stopped ? "Import again" : stopped ? "Go on" : "Import"}
				</Button>
				<Button type="button" variant="outline" onClick={onClose} disabled={running !== null}>
					Choose another archive
				</Button>
			</div>
		</div>
	);
}

function MailboxRow({
	row,
	index,
	directory,
	state,
	busy,
	importing,
	onTarget,
	onReplace,
}: {
	row: Row;
	index: number;
	directory: Directory;
	state: { ok: boolean; words: string };
	busy: boolean;
	importing: boolean;
	onTarget: (target: string) => void;
	onReplace: (replace: boolean) => void;
}) {
	const selectId = `import-target-${index}`;
	const projection = row.projection;
	const same = row.live && projection?.ok && row.live.sha256 === projection.sha256;
	return (
		<li className="space-y-2 p-4 text-sm">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="font-medium break-all">{row.mailbox.email}</span>
				<div className="flex flex-wrap items-center gap-2">
					<Label htmlFor={selectId} className="text-muted-foreground">
						Into
					</Label>
					<select
						id={selectId}
						value={row.target}
						disabled={busy}
						onChange={(event) => onTarget(event.target.value)}
						className="h-9 min-w-0 rounded-md border bg-transparent px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
					>
						<option value="">Choose a mailbox</option>
						<option value={SKIP}>Don't import this address</option>
						{directory.mailboxes.map((mailbox) => (
							<option key={mailbox.id} value={mailbox.id}>
								{mailbox.name}
							</option>
						))}
					</select>
				</div>
			</div>
			{projection && (
				<p className="text-muted-foreground">
					{projection.counts.messages} messages, {projection.counts.folders} folders,{" "}
					{projection.counts.attachments} files, {megabytes(projection.bytes)}.
					{row.live === null && " The mailbox holds no imported history yet."}
					{same && " The mailbox already holds exactly this."}
					{row.live &&
						!same &&
						` The mailbox holds another imported history: ${row.live.messages} messages.`}
				</p>
			)}
			{row.live && projection?.ok && !same && (
				<div className="flex items-center gap-2">
					<input
						id={`import-replace-${index}`}
						type="checkbox"
						checked={row.replace}
						disabled={busy}
						onChange={(event) => onReplace(event.target.checked)}
						className="size-4"
					/>
					<Label htmlFor={`import-replace-${index}`}>Replace the history this mailbox holds</Label>
				</div>
			)}
			{state.words && <p className="text-muted-foreground">{state.words}</p>}
			{importing && <p>Importing…</p>}
			{row.outcome && (
				<p className={outcomeClass(row.outcome)}>
					{row.refusal ? `Stopped: ${row.refusal}.` : OUTCOME_WORDS[row.outcome]}
				</p>
			)}
		</li>
	);
}

const OUTCOME_WORDS: Record<Outcome, string> = {
	written: "Done: imported and read back.",
	matched: "Done: it already held exactly this, read back.",
	conflict:
		"Stopped: the mailbox's history changed since this page read it. Nothing was written to it.",
	failed: "Stopped: the import or its read-back failed. Import again to retry.",
};

const outcomeClass = (outcome: Outcome) =>
	outcome === "written" || outcome === "matched" ? "" : "text-destructive";
