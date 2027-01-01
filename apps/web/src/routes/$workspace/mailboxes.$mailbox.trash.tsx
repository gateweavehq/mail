import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { formatSize, senderName } from "#/components/mail/message-view";
import { ShortDate } from "#/components/time";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdminRole, useMyRole, useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { changeTrash, getTrash } from "#/lib/mailbox";

export const Route = createFileRoute("/$workspace/mailboxes/$mailbox/trash")({
	head: () => ({ meta: [{ title: "Trash · Gateweave Mail" }] }),
	loader: ({ params }) =>
		getTrash({ data: { workspace: params.workspace, mailbox: params.mailbox } }),
	component: Trash,
});

function Trash() {
	const { slug } = useWorkspace();
	const { mailbox } = Route.useParams();
	const page = Route.useLoaderData();
	const router = useRouter();
	const admin = isAdminRole(useMyRole());
	const [error, setError] = useState<string | null>(null);
	const [emptying, setEmptying] = useState(false);
	const [forever, setForever] = useState<string | null>(null);

	if (!page) {
		return (
			<Notice title="Mailbox not found">It doesn't exist, or it isn't one you may read.</Notice>
		);
	}

	const change = async (
		what:
			| { action: "restore" | "delete-forever"; id: string }
			| { action: "empty"; listedAt?: number },
	) => {
		setError(null);
		let result = await changeTrash(slug, mailbox, what);
		// Emptied a batch at a time, so a full Trash takes a few asks.
		while (result.ok && result.more) result = await changeTrash(slug, mailbox, what);
		if (!result.ok) setError(result.error);
		await router.invalidate();
	};

	return (
		<div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<Link
					to="/$workspace/mailboxes/$mailbox"
					params={{ workspace: slug, mailbox }}
					aria-label={`Back to ${page.name}`}
					className="-ml-2 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ArrowLeft className="size-4" aria-hidden />
					{page.name}
				</Link>
				<div className="flex flex-wrap items-end justify-between gap-3">
					<h1 className="text-xl font-semibold tracking-tight">Trash</h1>
					{admin && page.count > 0 && (
						<Button variant="outline" onClick={() => setEmptying(true)}>
							Empty trash
						</Button>
					)}
				</div>
				<p className="text-sm text-muted-foreground">
					Deleted for good after {page.keptDays} days. Until then anyone who reads this mailbox can
					restore it, and it still counts toward the mailbox's space
					{page.count > 0 ? ` (${formatSize(page.bytes)})` : ""}.
				</p>
			</header>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{page.count === 0 ? (
				<p className="text-sm text-muted-foreground">The Trash is empty.</p>
			) : (
				<ul aria-label="In the Trash" className="divide-y rounded-lg border">
					{page.messages.map((message) => (
						<li
							key={message.id}
							className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3"
						>
							<div className="min-w-0 flex-1">
								<p className="truncate text-sm font-medium">
									{message.from ? senderName(message.from) : "(no sender)"}
								</p>
								<p className="truncate text-sm">{message.subject || "(no subject)"}</p>
								<p className="text-xs text-muted-foreground">
									{message.purgedAt === null ? (
										"Came with an import: kept until an owner deletes it"
									) : (
										<ShortDate before="Deleted for good on " at={message.purgedAt} />
									)}
								</p>
							</div>
							<div className="flex shrink-0 gap-2">
								<Button
									size="sm"
									variant="outline"
									onClick={() => void change({ action: "restore", id: message.id })}
								>
									Restore
								</Button>
								{admin && (
									<Button size="sm" variant="ghost" onClick={() => setForever(message.id)}>
										Delete forever
									</Button>
								)}
							</div>
						</li>
					))}
				</ul>
			)}
			{forever && (
				<ConfirmDialog
					title="Delete this message for good?"
					confirmLabel="Delete for good"
					onConfirm={async () => {
						await change({ action: "delete-forever", id: forever });
						setForever(null);
					}}
					onClose={() => setForever(null)}
				>
					It goes with its original and files. This can't be undone.
				</ConfirmDialog>
			)}
			{emptying && (
				<ConfirmDialog
					title="Empty the Trash?"
					confirmLabel="Delete everything for good"
					onConfirm={async () => {
						await change({ action: "empty", listedAt: page.listedAt });
						setEmptying(false);
					}}
					onClose={() => setEmptying(false)}
				>
					{page.count === 1 ? "The message" : `All ${page.count} messages`} in the Trash go for
					good, with their originals and files. Mail put in the Trash after this page was shown
					stays. This can't be undone.
				</ConfirmDialog>
			)}
		</div>
	);
}
