import { Link } from "@tanstack/react-router";
import { ArrowLeft, Bot, Clock, ShieldCheck } from "lucide-react";
import { type ReactNode, useState } from "react";
import { senderName } from "#/components/mail/message-view";
import { SentFor } from "#/components/mail/sent-context";
import { sentLabel } from "#/components/mail/sent-status";
import { AgentLog } from "#/components/settings/agent-log";
import { PauseButton, PausedNote, PolicyDialog } from "#/components/settings/agents-settings";
import { DraftReplyKey } from "#/components/settings/draft-reply-key";
import { Button } from "#/components/ui/button";
import { useWorkspace } from "#/components/workspace/context";
import { addressPolicySummary } from "#/lib/agent-addresses";
import type { AgentLogPage } from "#/lib/agent-log";
import { DEFAULT_SEND_PER_DAY, policySummary } from "#/lib/agent-policy";
import { AGENT_PAGE_LISTED, type AgentActivity, type AgentMessage } from "#/lib/agents";
import { formatDateTime, formatRelative, formatShortDate } from "#/lib/dates";

/** How many addresses a line names before saying how many more. */
const NAMED_RECIPIENTS = 2;

/**
 * One agent, for an owner or admin: what it may do and holds, what it wrote, what of that waits
 * for a person, what came to its addresses, and its log. Each message opens its thread.
 */
export function AgentPage({ activity, log }: { activity: AgentActivity; log: AgentLogPage }) {
	const { slug } = useWorkspace();
	const { agent, mailboxes, addresses, held, wrote, received, unread } = activity;
	const lastUsed = Math.max(0, ...agent.keys.map((key) => key.lastUsedAt ?? 0));
	const [changing, setChanging] = useState(false);
	return (
		<div className="space-y-8">
			<div className="space-y-3">
				<Link
					to="/$workspace/settings/agents"
					params={{ workspace: slug }}
					className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
				>
					<ArrowLeft className="size-4" aria-hidden />
					Agents
				</Link>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<Bot
						aria-hidden
						className="size-8 shrink-0 rounded-full border p-1.5 text-muted-foreground"
					/>
					<div className="min-w-0 flex-1 basis-48">
						<h2 className="truncate text-base font-medium">{agent.name}</h2>
						<p className="text-xs text-muted-foreground">
							Created {formatShortDate(agent.createdAt)}.{" "}
							{agent.keys.length === 0
								? "No keys."
								: lastUsed === 0
									? "Its keys were never used."
									: `Its keys were last used ${formatRelative(lastUsed)}.`}
						</p>
					</div>
					<PauseButton agent={agent} />
				</div>
				{agent.paused && <PausedNote paused={agent.paused} />}
				<p className="text-sm text-muted-foreground">{addressPolicySummary(agent.addressPolicy)}</p>
				{unread.length > 0 && (
					<p role="status" className="text-sm text-destructive">
						{unread.map((box) => box.name).join(", ")} didn't answer just now, so what it did there
						may be missing below. The page asks again in a moment.
					</p>
				)}
			</div>

			<Section title="Sending" id="agent-sending">
				<div className="flex flex-wrap items-start gap-x-3 gap-y-2">
					<p className="min-w-0 flex-1 basis-64 text-sm">
						{policySummary(agent.policy)}
						{agent.policy.insideWaits && (
							<span className="text-muted-foreground">
								{" "}
								Its settings are from before agents could send on their own, so its mail to this
								workspace's own addresses waits like the rest until someone saves them.
							</span>
						)}
					</p>
					<Button variant="outline" size="sm" onClick={() => setChanging(true)}>
						Change
					</Button>
				</div>
				<div className="space-y-1 text-sm text-muted-foreground">
					<p>What bounds it, with nobody reading its mail first:</p>
					<ul className="list-disc space-y-1 pl-5">
						<li>
							Its {agent.policy.sendPerDay} {agent.policy.sendPerDay === 1 ? "message" : "messages"}{" "}
							a day, counted as it writes them, waiting or not. A new agent gets{" "}
							{DEFAULT_SEND_PER_DAY}.
						</li>
						<li>The workspace's own limit of messages a day, which its mail counts against.</li>
						<li>
							The workspace's suppression list: mail to an address that bounced or complained is
							refused.
						</li>
						<li>
							Pause, above: its keys stop at once, and what it wrote that waits to be tried again is
							held for a person, mail inside this workspace too.
						</li>
						<li>
							Activity, below, which records every message it sent on its own, with the addresses it
							went to.
						</li>
					</ul>
					<dl className="space-y-1">
						{agent.policy.approval !== "always" && (
							<div>
								<dt className="font-medium">Allowed addresses and domains</dt>
								<dd className="wrap-anywhere">{agent.policy.allowed.join(", ") || "None"}</dd>
							</div>
						)}
						<div>
							<dt className="font-medium">Allowed webhook hosts</dt>
							<dd className="wrap-anywhere">
								{agent.policy.webhookHostsPending
									? "Not loaded yet"
									: agent.policy.webhookHosts.join(", ") || "None"}
							</dd>
						</div>
					</dl>
					<p>
						{agent.policy.anyRecipient
							? "This agent may choose any recipient and webhook host."
							: "When sending on its own under Never, this agent can write to workspace addresses, allowed recipients and senders in mailboxes it can read. A sender can still ask the agent to reply with sensitive information."}
					</p>
				</div>
				{changing && <PolicyDialog agent={agent} onClose={() => setChanging(false)} />}
			</Section>

			<Section title="Mailboxes" id="agent-mailboxes">
				{mailboxes.length === 0 ? (
					<Empty>
						It was given no mailbox, so it reads nothing. A mailbox's “Choose who” gives it one.
					</Empty>
				) : (
					<ul className="divide-y rounded-lg border text-sm">
						{mailboxes.map((box) => (
							<li key={box.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
								<Link
									to="/$workspace/mailboxes/$mailbox"
									params={{ workspace: slug, mailbox: box.id }}
									className="min-w-0 flex-1 truncate hover:underline hover:underline-offset-4"
								>
									{box.name}
								</Link>
								<span className="shrink-0 text-xs text-muted-foreground">
									{box.send ? "Reads and sends" : "Reads"}
								</span>
								<DraftReplyKey agentId={agent.id} mailbox={box} />
							</li>
						))}
					</ul>
				)}
			</Section>

			{agent.liveAddresses > 0 && (
				<Section title="Addresses it holds" id="agent-addresses">
					<ul className="divide-y rounded-lg border text-sm">
						{addresses.map((address) => (
							<li
								key={address.address}
								className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2"
							>
								<span className="min-w-0 flex-1 truncate font-mono text-xs">{address.address}</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{address.mailbox.name}
									{address.expiresAt !== null && (
										<>
											{" · "}
											<span title={formatDateTime(address.expiresAt)}>
												ends {formatRelative(address.expiresAt)}
											</span>
										</>
									)}
								</span>
							</li>
						))}
					</ul>
					{agent.liveAddresses > addresses.length && (
						<p className="text-xs text-muted-foreground">
							It holds {agent.liveAddresses}; these are the {addresses.length} that end soonest.
						</p>
					)}
				</Section>
			)}

			{held.length > 0 && (
				<Section
					title={
						<span className="flex items-center gap-2">
							<Clock className="size-4 shrink-0" aria-hidden />
							Waiting for approval
						</span>
					}
					id="agent-held"
				>
					<p className="text-sm text-muted-foreground">
						{held.length === 1 ? "It waits" : "They wait"} for a person to approve or reject{" "}
						{held.length === 1 ? "it" : "them"}, from {held.length === 1 ? "its" : "each one's"}{" "}
						thread.
					</p>
					<Messages messages={held} kind="wrote" />
				</Section>
			)}

			<Section title="What it wrote" id="agent-wrote">
				{wrote.length === 0 ? (
					<Empty>Nothing yet.</Empty>
				) : (
					<Messages messages={wrote} kind="wrote" />
				)}
			</Section>

			<Section title="What came to its addresses" id="agent-received">
				{received.length === 0 ? (
					<Empty>
						Nothing yet. Mail to a mailbox's own addresses isn't counted here, only to those it
						made.
					</Empty>
				) : (
					<Messages messages={received} kind="received" />
				)}
			</Section>

			<Section title="Activity" id="agent-activity">
				<p className="text-sm text-muted-foreground">
					What it did with its keys, such as each message it read, and what people changed about it.
					A message's subject is kept here, never what it says.
				</p>
				<AgentLog agent={agent} newest={log} />
			</Section>
		</div>
	);
}

function Section({ title, id, children }: { title: ReactNode; id: string; children: ReactNode }) {
	return (
		<section aria-labelledby={id} className="space-y-3">
			<h3 id={id} className="text-sm font-medium">
				{title}
			</h3>
			{children}
		</section>
	);
}

function Empty({ children }: { children: ReactNode }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}

/** Addresses, the first few named and the rest counted. */
function named(addresses: string[]): string {
	const shown = addresses.slice(0, NAMED_RECIPIENTS).join(", ");
	const more = addresses.length - NAMED_RECIPIENTS;
	return more > 0 ? `${shown} +${more}` : shown;
}

function Messages({ messages, kind }: { messages: AgentMessage[]; kind: "wrote" | "received" }) {
	const { slug } = useWorkspace();
	return (
		<>
			<ul className="divide-y rounded-lg border">
				{messages.map((message) => {
					const status =
						kind === "wrote" && message.sent
							? sentLabel(message.sent.status, message.sent.deliveries, message.sent.recipients)
							: null;
					const who =
						kind === "wrote"
							? message.to.length > 0
								? `To ${named(message.to)}`
								: null
							: `From ${senderName(message.from)}${message.to.length > 0 ? ` to ${named(message.to)}` : ""}`;
					return (
						<li key={`${message.mailbox.id}/${message.id}`}>
							<Link
								to="/$workspace/mailboxes/$mailbox/threads/$thread"
								params={{ workspace: slug, mailbox: message.mailbox.id, thread: message.threadId }}
								className="flex flex-col gap-0.5 px-4 py-2.5 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
							>
								<span className="flex min-w-0 items-baseline gap-3">
									<span className="min-w-0 flex-1 truncate text-sm">
										{message.subject || <span className="text-muted-foreground">(no subject)</span>}
									</span>
									<time
										className="shrink-0 text-xs text-muted-foreground"
										dateTime={new Date(message.arrivedAt).toISOString()}
										title={formatDateTime(message.arrivedAt)}
									>
										{formatShortDate(message.arrivedAt)}
									</time>
								</span>
								<span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
									{who && <span className="min-w-0 truncate">{who}</span>}
									{kind === "received" && message.verifiedDomain && (
										// The domain, not only a mark: the name beside it is the sender's to write.
										<span
											className="flex min-w-0 items-center gap-1 self-center"
											title={`Proved to come from ${message.verifiedDomain}`}
										>
											<ShieldCheck className="size-3.5 shrink-0" aria-hidden />
											<span className="sr-only">Sent from </span>
											<span className="truncate">{message.verifiedDomain}</span>
										</span>
									)}
									<span className="shrink-0">in {message.mailbox.name}</span>
									{kind === "wrote" && message.sent?.context && (
										// Wrapped, not cut, so the link's host after its label always shows.
										<span className="min-w-0 break-words">
											for <SentFor context={message.sent.context} link={false} />
										</span>
									)}
									{status && <span className="shrink-0 font-medium text-foreground">{status}</span>}
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
			{messages.length === AGENT_PAGE_LISTED && (
				<p className="text-xs text-muted-foreground">The newest {AGENT_PAGE_LISTED}.</p>
			)}
		</>
	);
}
