import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Paperclip } from "lucide-react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Notice } from "#/components/workspace/notice";
import { formatShortDate } from "#/lib/dates";
import { getHistory, historySearch } from "#/lib/history";

export const Route = createFileRoute("/$workspace/mailboxes/$mailbox/history")({
	validateSearch: historySearch,
	loaderDeps: ({ search }) => search,
	loader: ({ params, deps }) => getHistory({ data: { ...params, filter: deps } }),
	head: () => ({ meta: [{ title: "Imported history · Gateweave Mail" }] }),
	component: HistoryPage,
});

function DateLabel({ value }: { value: string | null }) {
	const at = value === null ? Number.NaN : Date.parse(value);
	if (!value || !Number.isFinite(at)) return null;
	return <time dateTime={value}>{formatShortDate(at)}</time>;
}

function HistoryPage() {
	const params = Route.useParams();
	const search = Route.useSearch();
	const page = Route.useLoaderData();
	const navigate = useNavigate({ from: Route.fullPath });

	const inbox = (
		<Link
			to="/$workspace/mailboxes/$mailbox"
			params={params}
			className="text-sm text-muted-foreground underline-offset-4 hover:underline"
		>
			Back to mailbox
		</Link>
	);
	if (!page) {
		return (
			<div className="mx-auto max-w-4xl space-y-4 px-4 py-10 sm:px-6">
				{inbox}
				<Notice title="No imported history available" />
			</div>
		);
	}

	const number = search.page ?? 1;
	const selection = page.selected;
	const folders = new Map(page.folders.map((folder) => [folder.id, folder.name]));
	const find = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const data = new FormData(event.currentTarget);
		void navigate({
			search: {
				folder: String(data.get("folder") ?? "") || undefined,
				query: String(data.get("query") ?? "").trim() || undefined,
			},
		});
	};

	return (
		<div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				{inbox}
				<h1 className="text-xl font-semibold tracking-tight">Imported history</h1>
				<p className="text-sm text-muted-foreground">{page.name}</p>
			</header>
			{selection ? (
				<article className="space-y-4 rounded-lg border p-4 sm:p-6">
					<Link
						to={Route.fullPath}
						params={params}
						search={{ ...search, message: undefined }}
						className="text-sm text-muted-foreground underline underline-offset-4"
					>
						Archive results
					</Link>
					<header className="space-y-2 break-words">
						<h2 className="text-lg font-semibold">{selection.subject || "(no subject)"}</h2>
						<dl className="grid gap-1 text-sm">
							{[
								["From", selection.sender],
								["To", selection.recipient],
								["Cc", selection.cc],
								["Bcc", selection.bcc],
							].map(([label, value]) =>
								value ? (
									<div key={label} className="flex flex-wrap gap-2">
										<dt className="text-muted-foreground">{label}</dt>
										<dd>{value}</dd>
									</div>
								) : null,
							)}
						</dl>
						<p className="text-sm text-muted-foreground">
							<DateLabel value={selection.date} />
						</p>
					</header>
					<div className="wrap-break-word whitespace-pre-wrap text-sm">
						{selection.body.text || "No message body"}
					</div>
					{selection.body.cut && (
						<p className="text-sm text-muted-foreground">
							Only the beginning of this message is shown.
						</p>
					)}
					{selection.files.length > 0 && (
						<ul aria-label="Attachments" className="space-y-2">
							{selection.files.map((file) => (
								<li key={file.id}>
									<Button variant="outline" size="sm" asChild>
										<a
											href={`/api/mail/${encodeURIComponent(params.workspace)}/${encodeURIComponent(params.mailbox)}/history/${encodeURIComponent(selection.id)}/${encodeURIComponent(file.id)}`}
										>
											<Paperclip aria-hidden />
											<span className="max-w-56 truncate">{file.filename || "Attachment"}</span>
										</a>
									</Button>
								</li>
							))}
						</ul>
					)}
					{selection.thread.length > 0 && (
						<section className="space-y-2 border-t pt-4" aria-labelledby="archive-thread">
							<h3 id="archive-thread" className="text-sm font-medium">
								In this conversation
							</h3>
							<ul className="space-y-2">
								{selection.thread.map((item) => (
									<li key={item.id}>
										<Link
											to={Route.fullPath}
											params={params}
											search={{ ...search, message: item.id }}
											className="break-words text-sm underline underline-offset-4"
										>
											{item.subject || "(no subject)"}
											<span className="ml-2 text-muted-foreground">
												<DateLabel value={item.date} />
											</span>
										</Link>
									</li>
								))}
							</ul>
						</section>
					)}
				</article>
			) : (
				<>
					{page.requestedMessage && (
						<p role="status" className="text-sm">
							This message is unavailable.
						</p>
					)}
					<search>
						<form onSubmit={find} className="flex flex-wrap gap-2">
							<Input
								key={search.query ?? ""}
								type="search"
								name="query"
								defaultValue={search.query}
								placeholder="Search imported mail"
								aria-label="Search imported mail"
								maxLength={200}
								className="min-w-40 flex-1"
							/>
							<select
								key={search.folder ?? ""}
								name="folder"
								defaultValue={search.folder ?? ""}
								aria-label="Folder"
								className="max-w-40 rounded-md border bg-background px-2 text-sm"
							>
								<option value="">All folders</option>
								{page.folders.map((folder) => (
									<option value={folder.id} key={folder.id}>
										{folder.name}
									</option>
								))}
							</select>
							<Button variant="outline" type="submit">
								Search
							</Button>
						</form>
					</search>
					{page.messages.length === 0 ? (
						<p className="rounded-lg border p-5 text-sm text-muted-foreground">
							No archived messages match.
						</p>
					) : (
						<ul className="divide-y rounded-lg border">
							{page.messages.map((item) => (
								<li key={item.id}>
									<Link
										to={Route.fullPath}
										params={params}
										search={{ ...search, message: item.id }}
										className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-4 py-3 hover:bg-muted/40"
									>
										<span className="truncate text-sm font-medium">
											{item.subject || "(no subject)"}
										</span>
										<span className="text-right text-xs text-muted-foreground">
											<DateLabel value={item.date} />
										</span>
										<span className="truncate text-xs text-muted-foreground">
											{item.sender ?? ""}
										</span>
										<span className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
											{item.attachments > 0 && (
												<Paperclip className="size-3" aria-label="Has attachments" />
											)}
											<span className="max-w-24 truncate">{folders.get(item.folder) ?? ""}</span>
										</span>
									</Link>
								</li>
							))}
						</ul>
					)}
					<nav aria-label="Archive pages" className="flex justify-between">
						{number > 1 && (
							<Button asChild size="sm" variant="outline">
								<Link to={Route.fullPath} params={params} search={{ ...search, page: number - 1 }}>
									Newer
								</Link>
							</Button>
						)}
						{page.next && (
							<Button asChild size="sm" variant="outline" className="ml-auto">
								<Link to={Route.fullPath} params={params} search={{ ...search, page: number + 1 }}>
									Older
								</Link>
							</Button>
						)}
					</nav>
				</>
			)}
		</div>
	);
}
