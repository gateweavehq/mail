import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { LegalLinks } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient } from "#/lib/auth-client";
import { getConsentRequest, redirectHost } from "#/lib/oauth";
import { signedOAuthQuery } from "#/lib/oauth-query";
import { getLegalLinks } from "#/lib/session";

// Better Auth sends people here with the signed authorization request in the query. Loose, so
// every signed OAuth parameter stays available; unsigned analytics parameters are filtered later.
const consentSearch = z.looseObject({
	client_id: z.string().catch(""),
	redirect_uri: z.string().optional().catch(undefined),
});

interface WorkspaceOptions {
	id: string;
	slug: string;
	name: string;
	mailboxes: { id: string; name: string }[];
}

interface SetupView {
	id: string;
	agentUserId: string;
	memberId: string;
	organizationId: string;
	name: string;
	mailboxes: { id: string; name: string; send: boolean }[];
	sendPerDay: number;
	approvalRequired: boolean;
	workspace: { id: string; name: string; slug: string } | null;
}

function signedQuery(searchStr: string): string | null {
	// TanStack re-serializes repeated authorization parameters in the browser. The address bar
	// still carries the exact request Better Auth issued; keep only the parameters it signed.
	const exact = typeof window === "undefined" ? searchStr : window.location.search;
	return signedOAuthQuery(exact);
}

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
	const searchStr = useLocation({ select: (location) => location.searchStr });
	const actionQuery = signedQuery(searchStr);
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
			actionQuery={actionQuery}
			clientName={request.clientName}
			clientHost={request.clientHost}
			redirectUri={search.redirect_uri}
			viewerEmail={request.viewer.email}
		/>
	) : (
		<AgentSetup
			actionQuery={actionQuery}
			clientName={request.clientName}
			clientHost={request.clientHost}
			redirectUri={search.redirect_uri}
		/>
	);
}

function ClientWarning({
	clientName,
	clientHost,
	redirectUri,
}: {
	clientName: string;
	clientHost: string | null;
	redirectUri: string | undefined;
}) {
	return (
		<p className="text-sm text-muted-foreground">
			<span className="font-medium text-foreground">{clientName}</span> sends you back to{" "}
			<span className="break-all font-medium text-foreground">{redirectHost(redirectUri)}</span>
			{clientHost && (
				<>
					{" "}
					and identifies itself at{" "}
					<span className="break-all font-medium text-foreground">{clientHost}</span>
				</>
			)}
			. Any app can give itself any name, so continue only if you just connected it yourself.
		</p>
	);
}

function AgentSetup({
	actionQuery,
	clientName,
	clientHost,
	redirectUri,
}: {
	actionQuery: string;
	clientName: string;
	clientHost: string | null;
	redirectUri: string | undefined;
}) {
	const [workspaces, setWorkspaces] = useState<WorkspaceOptions[] | null>(null);
	const [workspaceId, setWorkspaceId] = useState("");
	const [name, setName] = useState(clientName === "An unnamed app" ? "" : clientName);
	const [grants, setGrants] = useState<Record<string, { read: boolean; send: boolean }>>({});
	const [sendPerDay, setSendPerDay] = useState("0");
	const [approvalRequired, setApprovalRequired] = useState(true);
	const [pending, setPending] = useState(false);

	useEffect(() => {
		let active = true;
		void authClient
			.$fetch("/oauth2/agent-setup-options", {
				method: "POST",
				body: { oauth_query: actionQuery },
			})
			.then((result) => {
				if (!active) return;
				if (result.error) {
					toast.error("Something went wrong", { description: result.error.message });
					setWorkspaces([]);
					return;
				}
				const data = result.data as { workspaces?: WorkspaceOptions[] } | undefined;
				const found = data?.workspaces ?? [];
				setWorkspaces(found);
				const first = found[0];
				if (first) setWorkspaceId((current) => current || first.id);
			});
		return () => {
			active = false;
		};
	}, [actionQuery]);

	const workspace = useMemo(
		() => workspaces?.find((one) => one.id === workspaceId) ?? null,
		[workspaces, workspaceId],
	);

	function changeWorkspace(id: string) {
		setWorkspaceId(id);
		setGrants({});
	}

	function changeGrant(mailboxId: string, field: "read" | "send", checked: boolean) {
		setGrants((current) => {
			const before = current[mailboxId] ?? { read: false, send: false };
			const next = { ...before, [field]: checked };
			if (field === "send" && checked) next.read = true;
			if (field === "read" && !checked) next.send = false;
			return { ...current, [mailboxId]: next };
		});
	}

	async function continueSetup() {
		if (!workspace) return;
		const limit = Number(sendPerDay);
		if (!Number.isInteger(limit) || limit < 0 || limit > 1000) {
			toast.error("Check the daily limit", {
				description: "Enter a whole number from 0 to 1000.",
			});
			return;
		}
		if (!name.trim()) {
			toast.error("Name the agent", {
				description: "This is the name people see in Settings → Agents.",
			});
			return;
		}
		setPending(true);
		const choice = await authClient.$fetch("/oauth2/choose-agent-setup", {
			method: "POST",
			body: {
				organizationId: workspace.id,
				name: name.trim(),
				mailboxes: Object.entries(grants)
					.filter(([, grant]) => grant.read)
					.map(([id, grant]) => ({ id, send: grant.send })),
				sendPerDay: limit,
				approvalRequired,
				oauth_query: actionQuery,
			},
		});
		const oauthQuery = (choice.data as { oauthQuery?: string } | undefined)?.oauthQuery;
		if (choice.error || !oauthQuery) {
			setPending(false);
			toast.error("Something went wrong", {
				description: choice.error?.message ?? "The agent could not be prepared.",
			});
			return;
		}
		window.history.replaceState(null, "", `${window.location.pathname}?${oauthQuery}`);
		const { error } = await authClient.$fetch("/oauth2/continue", {
			method: "POST",
			body: { postLogin: true, oauth_query: oauthQuery },
		});
		if (error) {
			setPending(false);
			toast.error("Something went wrong", { description: error.message });
		}
	}

	return (
		<Card title={`Connect ${clientName} as an agent`} wide>
			<ClientWarning clientName={clientName} clientHost={clientHost} redirectUri={redirectUri} />
			<p className="text-sm text-muted-foreground">
				The app never becomes you and never receives your own access. You are creating a separate
				agent whose mailbox access, sending limit, approval policy, pause and revocation stay in
				Settings → Agents.
			</p>
			{workspaces === null ? (
				<p className="text-sm text-muted-foreground">Reading your workspaces…</p>
			) : workspaces.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					You are not an owner or admin of a workspace, so you cannot connect an agent.
				</p>
			) : (
				<div className="space-y-4">
					<div className="space-y-2">
						<Label htmlFor="workspace">Workspace</Label>
						<select
							id="workspace"
							className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
							value={workspaceId}
							onChange={(event) => changeWorkspace(event.target.value)}
							disabled={pending}
						>
							{workspaces.map((one) => (
								<option key={one.id} value={one.id}>
									{one.name}
								</option>
							))}
						</select>
					</div>
					<div className="space-y-2">
						<Label htmlFor="agent-name">Agent name</Label>
						<Input
							id="agent-name"
							value={name}
							maxLength={80}
							onChange={(event) => setName(event.target.value)}
							disabled={pending}
						/>
					</div>
					<div className="space-y-2">
						<Label>Mailboxes it may use</Label>
						{workspace?.mailboxes.length ? (
							<div className="space-y-2 rounded-lg border p-3">
								{workspace.mailboxes.map((mailbox) => {
									const grant = grants[mailbox.id] ?? { read: false, send: false };
									return (
										<div
											key={mailbox.id}
											className="grid grid-cols-[1fr_auto_auto] items-center gap-3 text-sm"
										>
											<span className="min-w-0 truncate">{mailbox.name}</span>
											<span className="flex items-center gap-1.5">
												<Checkbox
													aria-label={`Read ${mailbox.name}`}
													checked={grant.read}
													onCheckedChange={(checked) =>
														changeGrant(mailbox.id, "read", checked === true)
													}
													disabled={pending}
												/>
												Read
											</span>
											<span className="flex items-center gap-1.5">
												<Checkbox
													aria-label={`Send from ${mailbox.name}`}
													checked={grant.send}
													onCheckedChange={(checked) =>
														changeGrant(mailbox.id, "send", checked === true)
													}
													disabled={pending}
												/>
												Send
											</span>
										</div>
									);
								})}
							</div>
						) : (
							<p className="text-sm text-muted-foreground">This workspace has no mailboxes yet.</p>
						)}
					</div>
					<div className="grid grid-cols-[1fr_auto] items-end gap-3">
						<div className="space-y-2">
							<Label htmlFor="send-per-day">Messages it may write a day</Label>
							<Input
								id="send-per-day"
								inputMode="numeric"
								value={sendPerDay}
								onChange={(event) => setSendPerDay(event.target.value)}
								disabled={pending}
							/>
						</div>
						<span className="flex h-9 items-center gap-2 text-sm">
							<Checkbox
								aria-label="Require approval"
								checked={approvalRequired}
								onCheckedChange={(checked) => setApprovalRequired(checked === true)}
								disabled={pending}
							/>
							Require approval
						</span>
					</div>
					<Button className="w-full" onClick={continueSetup} disabled={pending || !workspace}>
						Continue
					</Button>
				</div>
			)}
		</Card>
	);
}

function Approval({
	actionQuery,
	clientName,
	clientHost,
	redirectUri,
	viewerEmail,
}: {
	actionQuery: string;
	clientName: string;
	clientHost: string | null;
	redirectUri: string | undefined;
	viewerEmail: string;
}) {
	const [setup, setSetup] = useState<SetupView | null>(null);
	const [failed, setFailed] = useState(false);
	const [pending, setPending] = useState(false);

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
			});
		return () => {
			active = false;
		};
	}, [actionQuery]);

	async function decide(accept: boolean) {
		setPending(true);
		const { error } = await authClient.$fetch("/oauth2/consent", {
			method: "POST",
			body: { accept, oauth_query: actionQuery },
		});
		if (error) {
			setPending(false);
			toast.error("Something went wrong", { description: error.message });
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
			<Card title={`Connect ${clientName} as an agent`}>
				<p className="text-sm text-muted-foreground">Reading the agent access you chose…</p>
			</Card>
		);
	}

	const reading = setup.mailboxes.length;
	const sending = setup.mailboxes.filter((mailbox) => mailbox.send).length;
	return (
		<Card title={`Allow ${clientName} as ${setup.name}?`} wide>
			<ClientWarning clientName={clientName} clientHost={clientHost} redirectUri={redirectUri} />
			<div className="space-y-3 rounded-lg border p-3 text-sm">
				<p>
					This creates the agent <span className="font-medium text-foreground">{setup.name}</span>{" "}
					in{" "}
					<span className="font-medium text-foreground">
						{setup.workspace?.name ?? "the workspace you chose"}
					</span>
					. It does not act as you, <span className="text-foreground">{viewerEmail}</span>.
				</p>
				<p className="text-muted-foreground">
					It may read {reading === 1 ? "1 mailbox" : `${reading} mailboxes`}
					{sending > 0 && ` and send from ${sending === 1 ? "1" : sending}`}. It may write up to{" "}
					{setup.sendPerDay} {setup.sendPerDay === 1 ? "message" : "messages"} a day
					{setup.approvalRequired ? ", each waiting for approval" : ", going on its own"}.
				</p>
				{setup.mailboxes.length > 0 && (
					<ul className="space-y-1 text-muted-foreground">
						{setup.mailboxes.map((mailbox) => (
							<li key={mailbox.id}>
								{mailbox.name}: read{mailbox.send ? " and send" : ""}
							</li>
						))}
					</ul>
				)}
			</div>
			<div className="space-y-2">
				<Button className="w-full" onClick={() => decide(true)} disabled={pending}>
					Create agent and allow
				</Button>
				<Button variant="ghost" className="w-full" onClick={() => decide(false)} disabled={pending}>
					Deny
				</Button>
			</div>
		</Card>
	);
}

function Card({
	title,
	children,
	wide = false,
}: {
	title: string;
	children: ReactNode;
	wide?: boolean;
}) {
	const { legal } = Route.useLoaderData();
	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<div className={`w-full space-y-6 ${wide ? "max-w-lg" : "max-w-sm"}`}>
				<h1 className="text-xl font-semibold tracking-tight">{title}</h1>
				{children}
				<LegalLinks links={legal} />
			</div>
		</main>
	);
}
