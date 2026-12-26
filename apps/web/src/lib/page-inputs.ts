import * as v from "valibot";
import { AGENT_LOG_KINDS, type AgentLogKind } from "./agent-log";
import { zodObject } from "./zod-words";

// What the pages' server functions take. Functions, so that the pages, where the validators are
// taken out, keep none of them. server/page-parity.test.ts holds them to zod's recorded answers.

/** The most of a query that is sent. Search itself looks at less. */
export const MAX_QUERY_SENT = 1000;

/** Text of `min` to `max` code points, as zod counted it. */
const text = (min: number, max = Number.POSITIVE_INFINITY) =>
	v.pipe(v.string(), v.minCodePoints(min), v.maxCodePoints(max));
/** A whole number, as zod's `.int().nonnegative()`. */
const count = () => v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const Id = () => text(1, 100);
const Slug = () => text(1, 100);

/** A workspace's slug, as most pages send it. */
export const slugInput = () => text(1);
export const invitationInput = () => text(1, 128);
export const consentInput = () => zodObject({ clientId: text(1, 256) });

export const agentInput = () => zodObject({ slug: text(1), agentId: text(1) });
export const agentLogInput = () =>
	zodObject({
		slug: text(1),
		agentId: text(1),
		kind: v.nullable(v.picklist(Object.keys(AGENT_LOG_KINDS) as AgentLogKind[])),
		before: v.nullable(zodObject({ at: count(), id: text(1, 100) })),
	});

export const mailboxPageInput = () =>
	zodObject({
		workspace: Slug(),
		mailbox: Id(),
		before: v.nullable(zodObject({ arrivedAt: count(), id: Id() })),
	});
export const mailboxInput = () => zodObject({ workspace: Slug(), mailbox: Id() });
export const trashInput = () => zodObject({ workspace: text(1), mailbox: text(1) });
export const threadsInput = () =>
	zodObject({
		workspace: Slug(),
		mailbox: Id(),
		before: v.nullable(zodObject({ latestAt: count(), id: Id() })),
		query: v.nullable(text(0, MAX_QUERY_SENT)),
	});
export const threadInput = () =>
	zodObject({
		workspace: Slug(),
		mailbox: Id(),
		thread: Id(),
		before: v.nullable(zodObject({ arrivedAt: count(), id: Id() })),
	});
export const messageInput = () => zodObject({ workspace: Slug(), mailbox: Id(), message: Id() });
