import { ChevronDown, Eye, Search, Send, Undo2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { MAX_CHOSEN_MAILBOXES } from "#/lib/agent-policy";
import { cn } from "#/lib/utils";

export type Mailbox = { id: string; name: string };
export type Grant = Mailbox & { send: boolean; removed?: boolean };

// Membership grants read access. Only the value "send" grants both permissions.
export type Access = ReadonlyMap<string, "read" | "send">;

export function selectedMailboxes(mailboxes: Mailbox[], access: Access) {
	return mailboxes
		.filter(({ id }) => access.has(id))
		.map(({ id }) => ({ id, send: access.get(id) === "send" }));
}

export function MailboxAccess({
	mailboxes,
	access,
	onChange,
	disabled,
}: {
	mailboxes: Mailbox[];
	access: Access;
	onChange: (access: Access) => void;
	disabled: boolean;
}) {
	const [filter, setFilter] = useState("");
	const [expanded, setExpanded] = useState(false);
	const [beforeBulk, setBeforeBulk] = useState<Access | null>(null);
	const term = filter.trim().toLowerCase();
	const visible = term
		? mailboxes.filter((box) => box.name.toLowerCase().includes(term))
		: mailboxes;
	const preview = 4;
	const rows = expanded || term ? visible : visible.slice(0, preview);
	const readers = mailboxes.filter((box) => access.has(box.id)).length;
	const senders = mailboxes.filter((box) => access.get(box.id) === "send").length;
	const visibleSelected = visible.filter((box) => access.has(box.id)).length;
	const tooMany = readers + visible.length - visibleSelected > MAX_CHOSEN_MAILBOXES;
	const unavailable = disabled || !visible.length || tooMany;

	function apply(boxes: Mailbox[], permission: "read" | "send" | "none", bulk = false) {
		const next = new Map(access);
		for (const { id } of boxes) {
			if (permission === "none") next.delete(id);
			else next.set(id, permission);
		}
		if (boxes.every(({ id }) => next.get(id) === access.get(id))) return;
		// A later manual choice must never be undone with an earlier bulk action.
		setBeforeBulk(bulk ? access : null);
		onChange(next);
	}

	return (
		<section className="space-y-2.5" aria-labelledby="mailboxes-title">
			<div className="flex flex-wrap items-center justify-between gap-1">
				<h2 id="mailboxes-title" className="text-sm font-semibold">
					Mailbox access
				</h2>
				<span
					className="text-xs tabular-nums text-muted-foreground"
					aria-live="polite"
					aria-atomic="true"
				>
					{readers} read · {senders} send
				</span>
			</div>
			{mailboxes.length === 0 ? (
				<p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
					This workspace has no mailboxes yet. You can grant access later in Settings → Agents.
				</p>
			) : (
				<div className="overflow-hidden rounded-xl border">
					<div className="space-y-2 bg-muted/40 p-3">
						{mailboxes.length > 6 && (
							<div className="relative">
								<Search
									aria-hidden="true"
									className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
								/>
								<Input
									type="search"
									aria-label="Filter mailboxes"
									placeholder="Find a mailbox"
									className="bg-background pl-9"
									value={filter}
									onChange={(event) => setFilter(event.target.value)}
									disabled={disabled}
								/>
							</div>
						)}
						<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
							<span className="text-xs font-medium text-muted-foreground">
								{term
									? `Apply to ${visible.length} matching ${visible.length === 1 ? "mailbox" : "mailboxes"}`
									: `Apply to all ${mailboxes.length}`}
							</span>
							<div className="ml-auto flex flex-wrap items-center gap-2">
								{beforeBulk && (
									<Button
										type="button"
										size="sm"
										variant="ghost"
										aria-label="Undo last bulk change"
										className="h-8 px-1 text-xs"
										disabled={disabled}
										onClick={() => {
											onChange(beforeBulk);
											setBeforeBulk(null);
										}}
									>
										<Undo2 aria-hidden="true" /> Undo
									</Button>
								)}
								<Button
									type="button"
									size="sm"
									variant="ghost"
									className="h-8 px-1 text-xs text-muted-foreground"
									disabled={disabled || !visibleSelected}
									onClick={() => apply(visible, "none", true)}
								>
									<X aria-hidden="true" /> {term ? "Clear matches" : "Clear all"}
								</Button>
							</div>
						</div>
						<div className="grid grid-cols-2 gap-2">
							{(["read", "send"] as const).map((mode) => {
								const selected =
									visible.length > 0 && visible.every((box) => access.get(box.id) === mode);
								return (
									// Selecting inverts the colours; a fade would pass through unreadable text.
									<Button
										key={mode}
										type="button"
										variant={selected ? "default" : "outline"}
										className="h-10 gap-1.5 px-1 text-xs transition-none sm:text-sm"
										aria-pressed={selected}
										disabled={unavailable}
										onClick={() => apply(visible, mode, true)}
									>
										{mode === "read" ? <Eye aria-hidden="true" /> : <Send aria-hidden="true" />}
										{mode === "read" ? "Read only" : "Read & send"}
									</Button>
								);
							})}
						</div>
						{tooMany && (
							<p className="text-xs text-muted-foreground">
								Choose up to {MAX_CHOSEN_MAILBOXES} mailboxes. Filter the list or select individual
								rows.
							</p>
						)}
					</div>
					<div className="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center border-y px-3 py-2 text-center text-xs font-medium text-muted-foreground">
						<span className="text-left">Mailbox</span>
						<span>Read</span>
						<span>Send</span>
					</div>
					<div className="divide-y">
						{rows.map((box) => {
							const permission = access.get(box.id);
							const blocked = disabled || (!permission && readers >= MAX_CHOSEN_MAILBOXES);
							return (
								<div
									key={box.id}
									className={cn(
										"grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center px-3 text-sm hover:bg-muted/50",
										permission && "bg-muted/25",
									)}
								>
									<bdi className="min-w-0 py-2 pr-2 [overflow-wrap:anywhere]">{box.name}</bdi>
									<label
										htmlFor={`mailbox-read-${box.id}`}
										className="flex min-h-11 cursor-pointer items-center justify-center"
									>
										<Checkbox
											id={`mailbox-read-${box.id}`}
											aria-label={`Read ${box.name}`}
											checked={!!permission}
											disabled={blocked}
											onCheckedChange={(checked) =>
												apply([box], checked === true ? "read" : "none")
											}
										/>
									</label>
									<label
										htmlFor={`mailbox-send-${box.id}`}
										className="flex min-h-11 cursor-pointer items-center justify-center"
									>
										<Checkbox
											id={`mailbox-send-${box.id}`}
											aria-label={`Send from ${box.name}`}
											checked={permission === "send"}
											disabled={blocked}
											onCheckedChange={(checked) =>
												apply([box], checked === true ? "send" : "read")
											}
										/>
									</label>
								</div>
							);
						})}
						{!visible.length && (
							<p className="p-4 text-center text-sm text-muted-foreground">
								No matching mailboxes.
							</p>
						)}
					</div>
					{!term && visible.length > preview && (
						<button
							type="button"
							aria-expanded={expanded}
							disabled={disabled}
							onClick={() => setExpanded(!expanded)}
							className="flex min-h-10 w-full items-center justify-center gap-1.5 border-t text-xs font-medium text-muted-foreground hover:bg-muted/40 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
						>
							{expanded ? "Show fewer mailboxes" : `Show all ${visible.length} mailboxes`}
							<ChevronDown
								aria-hidden="true"
								className={cn(
									"size-4 transition-transform motion-reduce:transition-none",
									expanded && "rotate-180",
								)}
							/>
						</button>
					)}
				</div>
			)}
		</section>
	);
}
