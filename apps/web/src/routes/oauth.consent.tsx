import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestUrl } from "@tanstack/react-start/server";
import { ArrowRight, Check, ChevronRight, Mail, Pencil, ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import * as v from "valibot";
import { LegalLinks } from "#/components/legal-links";
import {
	type Access,
	type Grant,
	type Mailbox,
	MailboxAccess,
	selectedMailboxes,
} from "#/components/oauth/mailbox-access";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { MAX_AGENT_NAME, MAX_AGENT_SEND_PER_DAY, NEW_AGENT_REACH } from "#/lib/agent-policy";
import { authClient } from "#/lib/auth-client";
import { fieldError } from "#/lib/field-error";
import { getConsentRequest, redirectHost } from "#/lib/oauth";
import { signedOAuthQuery } from "#/lib/oauth-query";
import { useStepHeading } from "#/lib/page-focus";
import { getLegalLinks } from "#/lib/session";
import { toastError } from "#/lib/toast-error";
import { optionalOrDropped } from "#/lib/zod-words";

// Better Auth sends people here with the signed authorization request in the query. Loose, so
// every signed OAuth parameter stays available; unsigned analytics parameters are filtered later.
const consentSearch = v.looseObject({
	// Missing or not a string, it is empty.
	client_id: v.optional(v.fallback(v.string(), ""), ""),
	redirect_uri: optionalOrDropped(v.string()),
});

interface WorkspaceOptions {
	id: string;
	slug: string;
	name: string;
	mailboxes: Mailbox[];
}

interface SetupView {
	id: string;
	agentUserId: string;
	memberId: string;
	organizationId: string;
	name: string;
	mailboxes: Grant[];
	sendPerDay: number;
	approvalRequired: boolean;
	workspace: { id: string; name: string; slug: string } | null;
}

// TanStack re-serializes repeated authorization parameters, such as the names Better Auth signed.
// The address still carries the exact request, on the server as in the browser, so both show the
// same step.
const exactSearch = createIsomorphicFn()
	.server(() => getRequestUrl().search)
	.client(() => window.location.search);

export const Route = createFileRoute("/oauth/consent")({
	head: () => ({ meta: [{ title: "Connect an agent · Gateweave Mail" }] }),
	validateSearch: consentSearch,
	loaderDeps: ({ search }) => ({ clientId: search.client_id }),
	loader: async ({ deps }) => {
		const [request, legal] = await Promise.all([
			deps.clientId ? getConsentRequest({ data: { clientId: deps.clientId } }) : null,
			getLegalLinks(),
		]);
		return { request, legal };
	},
	component: ConsentPage,
});

function ConsentPage() {
	const { request } = Route.useLoaderData();
	const search = Route.useSearch();
	// Not used itself: it renders the page again when the address changes.
	useLocation({ select: (location) => location.searchStr });
	const actionQuery = signedOAuthQuery(exactSearch());
	const hasSetup = Boolean(actionQuery && new URLSearchParams(actionQuery).get("mail_agent"));

	if (!request || !actionQuery) {
		return (
			<Card title="This request is no longer valid">
				<p className="text-sm text-muted-foreground">
					Start again from the app that wants to connect to Gateweave Mail.
				</p>
				<Button asChild variant="outline" className="w-full">
					<Link to="/">Go to Gateweave Mail</Link>
				</Button>
			</Card>
		);
	}

	if (!request.viewer) {
		return (
			<Card title="Your session has ended">
				<p className="text-sm text-muted-foreground">
					Start again from the app that wants to connect to Gateweave Mail, and sign in when asked.
				</p>
			</Card>
		);
	}

	return hasSetup ? (
		<Approval
			key={actionQuery}
			actionQuery={actionQuery}
			clientName={request.clientName}
			clientHost={request.clientHost}
			redirectUri={search.redirect_uri}
			viewerEmail={request.viewer.email}
		/>
	) : (
		<AgentSetup
			key={actionQuery}
			actionQuery={actionQuery}
			clientName={request.clientName}
			clientHost={request.clientHost}
			redirectUri={search.redirect_uri}
		/>
	);
}

type Connection = {
	actionQuery: string;
	clientName: string;
	clientHost: string | null;
	redirectUri: string | undefined;
};

function ClientWarning({ clientName, clientHost, redirectUri }: Connection) {
	return (
		<div className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
			<ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
			<p className="min-w-0 [overflow-wrap:anywhere]">
				Only continue if you started this connection. Apps choose their own names.{" "}
				<bdi className="font-medium text-foreground">{clientName}</bdi>
				{clientHost && (
					<>
						{" "}
						identifies itself at <bdi className="font-medium text-foreground">{clientHost}</bdi> and
					</>
				)}{" "}
				will return you to{" "}
				<bdi className="font-medium text-foreground">{redirectHost(redirectUri)}</bdi>.
			</p>
		</div>
	);
}

function AgentSetup({
	initial,
	cancelEdit,
	...connection
}: Connection & {
	initial?: SetupView;
	cancelEdit?: () => void;
}) {
	const { actionQuery, clientName } = connection;
	const [workspaces, setWorkspaces] = useState<WorkspaceOptions[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [workspaceId, setWorkspaceId] = useState("");
	const [name, setName] = useState(
		initial?.name ?? (clientName === "An unnamed app" ? "" : clientName),
	);
	const [access, setAccess] = useState<Access>(new Map());
	const [sendPerDay, setSendPerDay] = useState("0");
	const [approvalRequired, setApprovalRequired] = useState(true);
	const [pending, setPending] = useState(false);
	/** The field that has to be put right before the next step. */
	const [wrong, setWrong] = useState<"limit" | "name" | null>(null);

	useEffect(() => {
		let active = true;
		async function load() {
			const result = await authClient.$fetch("/oauth2/agent-setup-options", {
				method: "POST",
				body: { oauth_query: actionQuery },
			});
			if (!active) return;
			const found = (result.data as { workspaces?: WorkspaceOptions[] } | undefined)?.workspaces;
			if (result.error || !found) {
				setFailed(true);
				return;
			}
			setWorkspaces(found);
			// A second connection may be intended for a different workspace. Never infer it from order.
			if (!initial) {
				if (found.length === 1 && found[0]) setWorkspaceId(found[0].id);
				return;
			}
			const previous = found.find((one) => one.id === initial.organizationId);
			if (!previous) return;
			setWorkspaceId(previous.id);
			const ids = new Set(previous.mailboxes.map((box) => box.id));
			setAccess(
				new Map(
					initial.mailboxes
						.filter((box) => ids.has(box.id))
						.map((box) => [box.id, box.send ? "send" : "read"]),
				),
			);
			setSendPerDay(String(initial.sendPerDay));
			setApprovalRequired(initial.approvalRequired);
		}
		void load().catch(() => {
			if (active) setFailed(true);
		});
		return () => {
			active = false;
		};
	}, [actionQuery, initial]);

	const [choosing, setChoosing] = useState(false);
	const workspace = choosing ? undefined : workspaces?.find((one) => one.id === workspaceId);
	const grants = selectedMailboxes(workspace?.mailboxes ?? [], access);
	const maySend = grants.some((grant) => grant.send);

	async function continueSetup() {
		if (!workspace || pending) return;
		setWrong(null);
		const limit = maySend ? Number(sendPerDay) : 0;
		if (
			(maySend && !/^\d+$/.test(sendPerDay)) ||
			!Number.isInteger(limit) ||
			limit < 0 ||
			limit > MAX_AGENT_SEND_PER_DAY
		) {
			setWrong("limit");
			document.getElementById("send-per-day")?.focus();
			return;
		}
		if (!name.trim() || name.trim().length > MAX_AGENT_NAME) {
			setWrong("name");
			document.getElementById("agent-name")?.focus();
			return;
		}
		setPending(true);
		try {
			const choice = await authClient.$fetch("/oauth2/choose-agent-setup", {
				method: "POST",
				body: {
					organizationId: workspace.id,
					name: name.trim(),
					mailboxes: grants,
					sendPerDay: limit,
					approvalRequired: !maySend || approvalRequired,
					oauth_query: actionQuery,
				},
			});
			const oauthQuery = (choice.data as { oauthQuery?: string } | undefined)?.oauthQuery;
			if (choice.error || !oauthQuery) {
				toastError("Couldn’t prepare access", {
					description: choice.error?.message ?? "Try again.",
				});
				setPending(false);
				return;
			}
			window.history.replaceState(null, "", `${window.location.pathname}?${oauthQuery}`);
			const { error } = await authClient.$fetch("/oauth2/continue", {
				method: "POST",
				body: { postLogin: true, oauth_query: oauthQuery },
			});
			if (error) {
				setPending(false);
				toastError("Couldn’t continue", { description: error.message });
			}
		} catch {
			setPending(false);
			toastError("Couldn’t connect to Mail. Try again.");
		}
	}

	return (
		<Card title={`Connect ${clientName}`} step={1}>
			<ClientWarning {...connection} />
			{failed ? (
				<p role="alert" className="text-sm">
					Couldn’t load your workspaces.{" "}
					{cancelEdit
						? "Cancel changes to return to review."
						: "Restart the connection from the app."}
				</p>
			) : workspaces === null ? (
				<p role="status" className="text-sm text-muted-foreground">
					Loading your workspaces…
				</p>
			) : workspaces.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					Only a workspace owner or admin can connect an agent. If you have no workspace yet, create
					one in Mail first, then connect again.
				</p>
			) : (
				<>
					{!workspace ? (
						<fieldset className="min-w-0 space-y-3">
							<legend className="text-sm font-semibold">Choose a workspace</legend>
							{workspaces.map((one) => (
								<button
									type="button"
									className="group flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors hover:border-foreground/30 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
									key={one.id}
									onClick={() => {
										if (workspaceId !== one.id) {
											setAccess(new Map());
											setSendPerDay("0");
											setApprovalRequired(true);
										}
										setWorkspaceId(one.id);
										setChoosing(false);
									}}
								>
									<span
										className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted font-semibold"
										aria-hidden="true"
									>
										{Array.from(one.name)[0]?.toUpperCase()}
									</span>
									<span className="min-w-0 flex-1">
										<bdi className="block text-sm font-medium">{one.name}</bdi>
										<span className="block text-xs text-muted-foreground">
											/{one.slug} · {one.mailboxes.length}{" "}
											{one.mailboxes.length === 1 ? "mailbox" : "mailboxes"}
										</span>
									</span>
									{one.id === workspaceId ? (
										<Check aria-label="Current workspace" className="size-4 shrink-0" />
									) : (
										<ChevronRight
											aria-hidden="true"
											className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
										/>
									)}
								</button>
							))}
						</fieldset>
					) : (
						<>
							<div className="grid items-start gap-3 sm:grid-cols-2">
								<div className="min-w-0 space-y-2">
									<p className="text-sm font-medium">Workspace</p>
									<div className="flex min-h-10 items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-1 text-sm">
										<bdi className="min-w-0 font-semibold">{workspace.name}</bdi>
										{workspaces.length > 1 && (
											<Button
												aria-label="Change workspace"
												type="button"
												size="sm"
												variant="link"
												className="px-0"
												disabled={pending}
												onClick={() => setChoosing(true)}
											>
												Change
											</Button>
										)}
									</div>
								</div>
								<div className="min-w-0 space-y-2">
									<Label htmlFor="agent-name" className="block leading-5">
										Agent name
									</Label>
									<Input
										id="agent-name"
										className="h-10"
										value={name}
										maxLength={MAX_AGENT_NAME}
										{...fieldError("agent-name-error", wrong === "name")}
										onChange={(event) => setName(event.target.value)}
										disabled={pending}
									/>
									{wrong === "name" && (
										<p id="agent-name-error" role="alert" className="text-sm text-destructive">
											Check the agent name: use 1 to {MAX_AGENT_NAME} characters.
										</p>
									)}
								</div>
							</div>
							<MailboxAccess
								key={workspace.id}
								mailboxes={workspace.mailboxes}
								access={access}
								disabled={pending}
								onChange={setAccess}
							/>
							{maySend && (
								<section className="space-y-2" aria-label="Sending policy">
									<div className="grid items-end gap-3 sm:grid-cols-2">
										<div className="space-y-2">
											<Label htmlFor="send-per-day">Messages per day</Label>
											<Input
												id="send-per-day"
												inputMode="numeric"
												className="h-10"
												{...fieldError("send-per-day-error", wrong === "limit", "send-details")}
												value={sendPerDay}
												onChange={(event) => setSendPerDay(event.target.value)}
												disabled={pending}
											/>
										</div>
										<label
											htmlFor="require-approval"
											className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-medium"
										>
											<Checkbox
												id="require-approval"
												aria-label="Require approval"
												checked={approvalRequired}
												onCheckedChange={(checked) => setApprovalRequired(checked === true)}
												disabled={pending}
											/>
											Require approval
										</label>
									</div>
									{wrong === "limit" && (
										<p id="send-per-day-error" role="alert" className="text-sm text-destructive">
											Check the daily limit: enter a whole number from 0 to {MAX_AGENT_SEND_PER_DAY}
											.
										</p>
									)}
									<p id="send-details" className="text-xs leading-5 text-muted-foreground">
										{Number(sendPerDay) === 0
											? `Sending is off at 0. Enter 1–${MAX_AGENT_SEND_PER_DAY} to allow sending.`
											: approvalRequired
												? "Mail to external addresses waits for a person to approve it."
												: `This agent can send without anyone reviewing its messages. ${NEW_AGENT_REACH}`}
									</p>
								</section>
							)}
							{!grants.length && workspace.mailboxes.length > 0 && (
								<p className="text-xs text-muted-foreground">
									No mailboxes selected. This agent will start without access to mail.
								</p>
							)}
							<Button
								className="h-11 w-full"
								onClick={() => void continueSetup()}
								disabled={pending}
							>
								{pending ? "Preparing review…" : "Review access"}
								<ArrowRight aria-hidden="true" />
							</Button>
						</>
					)}
					<p className="text-center text-xs text-muted-foreground">
						You’ll create a separate agent. Manage its access in Settings → Agents.
					</p>
				</>
			)}
			{cancelEdit && (
				<Button variant="ghost" className="w-full" disabled={pending} onClick={cancelEdit}>
					Cancel changes
				</Button>
			)}
		</Card>
	);
}

function Approval({ viewerEmail, ...connection }: Connection & { viewerEmail: string }) {
	const { actionQuery, clientName } = connection;
	const [setup, setSetup] = useState<SetupView | null>(null);
	const [failed, setFailed] = useState(false);
	const [pending, setPending] = useState<"allow" | "deny" | null>(null);
	const [editing, setEditing] = useState(false);

	useEffect(() => {
		let active = true;
		void authClient
			.$fetch("/oauth2/agent-setup", {
				method: "POST",
				body: { oauth_query: actionQuery },
			})
			.then((result) => {
				if (!active) return;
				const found = (result.data as { setup?: SetupView } | undefined)?.setup;
				if (result.error || !found) {
					setFailed(true);
					return;
				}
				setSetup(found);
			})
			.catch(() => {
				if (active) setFailed(true);
			});
		return () => {
			active = false;
		};
	}, [actionQuery]);

	const hasRemovedMailbox = setup?.mailboxes.some((box) => box.removed);
	const canApprove = !!setup?.workspace && !hasRemovedMailbox;

	async function decide(accept: boolean) {
		if (pending || (accept && !canApprove)) return;
		setPending(accept ? "allow" : "deny");
		try {
			const { error } = await authClient.$fetch("/oauth2/consent", {
				method: "POST",
				body: { accept, oauth_query: actionQuery },
			});
			if (error) {
				setPending(null);
				toastError("Couldn’t finish connecting", { description: error.message });
			}
		} catch {
			setPending(null);
			toastError("Couldn’t connect to Mail. Try again.");
		}
	}

	if (failed) {
		return (
			<Card title="This request is no longer valid">
				<p className="text-sm text-muted-foreground">
					The agent setup expired. Start again from the app that wants to connect.
				</p>
			</Card>
		);
	}
	if (!setup) {
		return (
			<Card title="Review access" step={2}>
				<p role="status" className="text-sm text-muted-foreground">
					Loading your choices…
				</p>
			</Card>
		);
	}
	if (editing) {
		return <AgentSetup {...connection} initial={setup} cancelEdit={() => setEditing(false)} />;
	}

	const senders = setup.mailboxes.filter((box) => !box.removed && box.send);
	const readers = setup.mailboxes.filter((box) => !box.removed && !box.send);
	const canSend = senders.length > 0 && setup.sendPerDay > 0;
	return (
		<Card title="Review access" step={2}>
			<ClientWarning {...connection} />
			<div className="space-y-4 rounded-xl border p-4">
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0 [overflow-wrap:anywhere]">
						<p className="text-xs font-medium text-muted-foreground">Workspace</p>
						{setup.workspace ? (
							<>
								<h2 className="mt-1 text-lg font-semibold leading-tight">
									<bdi>{setup.workspace.name}</bdi>
								</h2>
								<p className="mt-0.5 text-xs text-muted-foreground">/{setup.workspace.slug}</p>
							</>
						) : (
							<p role="alert">This workspace is no longer available.</p>
						)}
					</div>
					<Button
						type="button"
						className="shrink-0"
						variant="outline"
						size="sm"
						onClick={() => setEditing(true)}
						disabled={!!pending}
					>
						<Pencil aria-hidden="true" /> Edit<span className="sr-only"> access</span>
					</Button>
				</div>
				<dl className="grid gap-3 border-t pt-3 text-sm [overflow-wrap:anywhere] sm:grid-cols-2">
					<div>
						<dt className="text-xs text-muted-foreground">New agent</dt>
						<dd className="font-medium">
							<bdi>{setup.name}</bdi>
						</dd>
					</div>
					<div>
						<dt className="text-xs text-muted-foreground">Signed in as</dt>
						<dd>
							<bdi>{viewerEmail}</bdi>
						</dd>
					</div>
				</dl>
				<dl className="grid grid-cols-3 divide-x rounded-lg bg-muted/60 py-3 text-center">
					<Metric label="Read" count={senders.length + readers.length} />
					<Metric label="Send from" count={senders.length} />
					<Metric label="Daily limit" count={canSend ? setup.sendPerDay : 0} />
				</dl>
				<div className="space-y-3">
					{hasRemovedMailbox && (
						<p
							role="alert"
							className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/60 dark:text-amber-100"
						>
							<strong>A selected mailbox is no longer available.</strong> Edit access to review the
							remaining mailboxes before connecting.
						</p>
					)}
					<MailboxGroup name="Read & send" boxes={senders} />
					<MailboxGroup name="Read only" boxes={readers} />
					{!setup.mailboxes.length && (
						<p className="text-sm text-muted-foreground">No mailbox access.</p>
					)}
				</div>
				<div className="border-t pt-3 text-sm">
					{!canSend ? (
						<p>
							{senders.length
								? "Sending is off because the daily limit is 0."
								: "This agent cannot send mail."}
						</p>
					) : setup.approvalRequired ? (
						<p>
							<strong>Approval required.</strong> A person reviews messages to external addresses.
							Mail within this workspace goes out directly.
						</p>
					) : (
						<p className="rounded-lg bg-amber-50 p-3 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100">
							<strong>No approval required.</strong> This agent can send up to {setup.sendPerDay}{" "}
							{setup.sendPerDay === 1 ? "message" : "messages"} a day without a person reviewing
							them. {NEW_AGENT_REACH}
						</p>
					)}
				</div>
			</div>
			<div className="space-y-2">
				<Button
					className="h-11 w-full"
					onClick={() => void decide(true)}
					disabled={!!pending || !canApprove}
				>
					{pending === "allow" ? "Connecting…" : "Create agent and allow"}
				</Button>
				<Button
					variant="ghost"
					className="h-10 w-full"
					onClick={() => void decide(false)}
					disabled={!!pending}
				>
					{pending === "deny" ? "Declining…" : "Deny"}
				</Button>
				<p className="text-center text-xs leading-5 text-muted-foreground">
					<bdi>{clientName}</bdi> gets the agent’s permissions only. You can pause or revoke access
					in Settings → Agents.
				</p>
			</div>
		</Card>
	);
}

function Metric({ label, count }: { label: string; count: number }) {
	return (
		<div className="flex flex-col-reverse gap-0.5">
			<dt className="text-xs text-muted-foreground">{label}</dt>
			<dd className="text-lg font-semibold tabular-nums">{count}</dd>
		</div>
	);
}

function MailboxGroup({ name, boxes }: { name: string; boxes: Grant[] }) {
	if (!boxes.length) return null;
	return (
		<div className="space-y-1.5">
			<h3 className="text-xs font-semibold">
				{name} · {boxes.length}
			</h3>
			<ul aria-label={name} className="flex flex-wrap gap-1.5">
				{boxes.map((box) => (
					<li
						key={box.id}
						className="max-w-full rounded-md border px-2 py-1 text-xs [overflow-wrap:anywhere]"
					>
						<bdi>{box.name}</bdi>
					</li>
				))}
			</ul>
		</div>
	);
}

function Card({ title, children, step }: { title: string; children: ReactNode; step?: 1 | 2 }) {
	const { legal } = Route.useLoaderData();
	const heading = useStepHeading(title);
	return (
		<main className="flex min-h-svh items-center justify-center bg-muted/35 px-3 py-6 sm:px-6 sm:py-10">
			<div className="w-full min-w-0 max-w-xl space-y-4">
				<header className="flex flex-wrap items-center justify-between gap-2 px-1 text-sm">
					<div className="flex items-center gap-1.5 font-semibold">
						<span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
							<Mail aria-hidden="true" className="size-4" />
						</span>
						Gateweave Mail
					</div>
					{step && (
						<ol
							className="flex items-center gap-2 text-xs font-medium"
							aria-label="Connection steps"
						>
							<li
								aria-current={step === 1 ? "step" : undefined}
								className="flex items-center gap-1.5"
							>
								{step === 2 ? <Check aria-hidden="true" className="size-3.5" /> : "1"} Access
							</li>
							<li aria-hidden="true" className="h-px w-4 bg-border" />
							<li
								aria-current={step === 2 ? "step" : undefined}
								className={step === 1 ? "text-muted-foreground" : ""}
							>
								2 Review
							</li>
						</ol>
					)}
				</header>
				<div className="space-y-4 rounded-2xl border bg-card p-4 text-card-foreground shadow-sm [overflow-wrap:anywhere] sm:p-6">
					<h1 ref={heading} className="text-xl font-semibold tracking-tight sm:text-2xl">
						{title}
					</h1>
					{children}
				</div>
				<LegalLinks links={legal} />
			</div>
		</main>
	);
}
