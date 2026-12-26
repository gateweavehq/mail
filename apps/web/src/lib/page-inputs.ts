import { z } from "zod";
import { AGENT_LOG_KINDS, type AgentLogKind } from "./agent-log";

// What the pages' server functions take. Functions, so that the pages, where the validators are
// taken out, keep none of them.

/** The most of a query that is sent. Search itself looks at less. */
export const MAX_QUERY_SENT = 1000;

const Id = () => z.string().min(1).max(100);
const Slug = () => z.string().min(1).max(100);

/** A workspace's slug, as most pages send it. */
export const slugInput = () => z.string().min(1);
export const invitationInput = () => z.string().min(1).max(128);
export const consentInput = () => z.object({ clientId: z.string().min(1).max(256) });

export const agentInput = () => z.object({ slug: z.string().min(1), agentId: z.string().min(1) });
export const agentLogInput = () =>
	z.object({
		slug: z.string().min(1),
		agentId: z.string().min(1),
		kind: z.enum(Object.keys(AGENT_LOG_KINDS) as [AgentLogKind, ...AgentLogKind[]]).nullable(),
		before: z.object({ at: z.number().int().min(0), id: z.string().min(1).max(100) }).nullable(),
	});

export const mailboxPageInput = () =>
	z.object({
		workspace: Slug(),
		mailbox: Id(),
		before: z.object({ arrivedAt: z.number().int().nonnegative(), id: Id() }).nullable(),
	});
export const mailboxInput = () => z.object({ workspace: Slug(), mailbox: Id() });
export const trashInput = () =>
	z.object({ workspace: z.string().min(1), mailbox: z.string().min(1) });
export const threadsInput = () =>
	z.object({
		workspace: Slug(),
		mailbox: Id(),
		before: z.object({ latestAt: z.number().int().nonnegative(), id: Id() }).nullable(),
		query: z.string().max(MAX_QUERY_SENT).nullable(),
	});
export const threadInput = () =>
	z.object({
		workspace: Slug(),
		mailbox: Id(),
		thread: Id(),
		before: z.object({ arrivedAt: z.number().int().nonnegative(), id: Id() }).nullable(),
	});
export const messageInput = () => z.object({ workspace: Slug(), mailbox: Id(), message: Id() });
