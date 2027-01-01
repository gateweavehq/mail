import { env } from "cloudflare:workers";
import type { BetterAuthRateLimitOptions } from "better-auth";
import {
	DEFAULT_AUTH_LIMIT,
	INVITATION_EMAILS_PER_DAY,
	NEW_ACCOUNT_INVITATION_EMAILS,
} from "../auth/config";
import type { Mailer } from "../email/mailer";
import { ownObjects } from "../jurisdiction";
import { plainAddress } from "./address";
import { type Decision, LocalLimiter, type Rule } from "./gcra";

export { RateLimiter } from "./durable-object";

/**
 * Each auth rule also gets an hourly allowance of this many times its burst, so a client cannot
 * keep going by pacing itself to the short window: sign-in attempts are held to 60 an hour
 * instead of 3 every 10 seconds, which would be 1,080.
 */
export const HOURLY_MULTIPLE = 20;

/**
 * Emails one address can be sent, apart from password resets and notices: 5 at once, refilling over
 * an hour, within 10 that refill over a day.
 */
export const EMAILS_PER_RECIPIENT: Rule[] = [
	{ window: 60 * 60, max: 5 },
	{ window: 24 * 60 * 60, max: 10 },
];

/**
 * Password resets one address can be sent, counted apart from `EMAILS_PER_RECIPIENT`: neither uses up
 * what the other needs.
 */
export const RESETS_PER_RECIPIENT: Rule[] = [
	{ window: 60 * 60, max: 5 },
	{ window: 24 * 60 * 60, max: 10 },
];

/**
 * Notices one address can be sent, counted apart from `EMAILS_PER_RECIPIENT`: mail anyone can ask for
 * (a reset, a verification) never uses up what an account's own notices need.
 */
export const NOTICES_PER_RECIPIENT: Rule[] = [
	{ window: 60 * 60, max: 5 },
	{ window: 24 * 60 * 60, max: 10 },
];

/** A notice over its address's limit: thrown, so whoever claimed it gives the claim back. */
export class NoticeLimitError extends Error {
	override name = "NoticeLimitError";
}

/**
 * Passwords one person's sessions can offer, from however many addresses: 10 at once, refilling over
 * an hour, within 30 that refill over a day. Someone who has forgotten theirs will have gone for a
 * reset long before this.
 */
export const PASSWORD_TRIES_PER_PERSON: Rule[] = [
	{ window: 60 * 60, max: 10 },
	{ window: 24 * 60 * 60, max: 30 },
];

/** DNS questions one workspace can have this server ask: 10 at once, refilling over a minute. */
const DOMAIN_CHECKS_PER_WORKSPACE: Rule[] = [{ window: 60, max: 10 }];

export async function allowDomainCheck(workspaceId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(
		`domain-check:${workspaceId}`,
		DOMAIN_CHECKS_PER_WORKSPACE,
	);
	return allowed;
}

/** Whether someone signed in as this person may offer another password, wherever from. */
export async function allowPasswordTry(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(`password-try:${userId}`, PASSWORD_TRIES_PER_PERSON);
	return allowed;
}

/** Emails one person gets about those tries running out: one a day, since each says the same. */
export const SPENT_TRIES_EMAILS_PER_PERSON: Rule[] = [{ window: 24 * 60 * 60, max: 1 }];

/** Whether this person may be emailed about those tries running out. Counts this one if so. */
export async function allowSpentTriesEmail(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(
		`password-tries-told:${userId}`,
		SPENT_TRIES_EMAILS_PER_PERSON,
	);
	return allowed;
}

/** How long an account counts as new: long enough for a person's own first invitations. */
const NEW_ACCOUNT_MS = 24 * 60 * 60 * 1000;

/** Invitation emails one person can send, refilling over a day: fewer while their account is new. */
export function invitationEmailRules(accountMadeAt: Date, now = Date.now()): Rule[] {
	const isNew = now - accountMadeAt.getTime() < NEW_ACCOUNT_MS;
	const max = isNew ? NEW_ACCOUNT_INVITATION_EMAILS : INVITATION_EMAILS_PER_DAY;
	return [{ window: 24 * 60 * 60, max, name: "day" }];
}

const invitationKey = (userId: string) => `invitation-email:${userId}`;

/** Whether this person may send another invitation by email. Counts this one if so. */
export async function allowInvitationEmail(userId: string, accountMadeAt: Date): Promise<boolean> {
	const rules = invitationEmailRules(accountMadeAt);
	const { allowed } = await consumeDurably(invitationKey(userId), rules);
	return allowed;
}

/**
 * Whether this person has used up the day's invitation emails, using none, so that the members page
 * offers the link rather than saying an email is on its way. When that can't be asked, it says no.
 */
export async function invitationEmailsSpent(userId: string, accountMadeAt: Date): Promise<boolean> {
	try {
		const limiter = await limiterFor(invitationKey(userId));
		return !(await limiter.peek(invitationEmailRules(accountMadeAt))).allowed;
	} catch (error) {
		console.error("rate limit: couldn't say what invitation emails are left", error);
		return false;
	}
}

/**
 * Template saves one workspace can make: 300 an hour within 1,000 a day, which is past filling all its
 * templates at once and far past writing by hand. Each save keeps another version.
 */
export const TEMPLATE_SAVES_PER_WORKSPACE: Rule[] = [
	{ window: 60 * 60, max: 300 },
	{ window: 24 * 60 * 60, max: 1000 },
];

/** Whether this workspace may save a template, counting it if so. */
export function allowTemplateSave(workspaceId: string): Promise<Decision> {
	return consumeDurably(`template-save:${workspaceId}`, TEMPLATE_SAVES_PER_WORKSPACE);
}

/** Messages one workspace sends a day unless `SEND_PER_DAY` says otherwise; 0 there stops sending. */
export const SEND_PER_DAY = 200;

/**
 * Whether this workspace may send another message, counting it if so, with how many seconds until
 * it may when not. A whole day's allowance at once, which comes back over the day: it keeps one
 * workspace from using up what the account may send, and a stolen session from sending much.
 * Refused with no time to wait when the server sends none.
 */
export async function allowSend(workspaceId: string): Promise<Decision> {
	const set = Number(env.SEND_PER_DAY?.trim() || Number.NaN);
	const max = Number.isSafeInteger(set) && set >= 0 ? set : SEND_PER_DAY;
	if (max === 0) return { allowed: false, retryAfter: null };
	return consumeDurably(`send:${workspaceId}`, [{ window: 24 * 60 * 60, max }]);
}

/**
 * Whether this agent may write another message, counting it if so: as many a day as its policy
 * says, a whole day's at once. It counts what waits for approval too, so a runaway agent can't fill
 * the queue people approve from either. A changed policy doesn't start the day again: what the agent
 * wrote still counts, against the new number.
 */
export async function allowAgentSend(memberId: string, perDay: number): Promise<Decision> {
	return consumeDurably(`agent-send:${memberId}`, [
		{ window: 24 * 60 * 60, max: perDay, name: "day" },
	]);
}

/**
 * Waits for mail one agent may start, over MCP and REST together: 30 at once, refilling over 10
 * minutes. A wait looks at the mailbox for up to 50 seconds, so one call does the work of many
 * reads; this keeps a key from running a crowd of them.
 */
export const WAITS_PER_AGENT: Rule[] = [{ window: 10 * 60, max: 30 }];

/** Whether this agent may start another wait for mail, counting it if so. */
export function allowAgentWait(memberId: string) {
	return consumeDurably(`agent-wait:${memberId}`, WAITS_PER_AGENT);
}

const local = new LocalLimiter();

/**
 * Better Auth's rate limit storage. Better Auth counts per client address and path. Paths with
 * a rule of their own (sign-in, sign-up, password reset, invitations, OAuth) are counted in a
 * Durable Object, so their limits hold across every isolate and location; in memory, each
 * isolate would give an attacker a fresh allowance. Everything else, mostly session checks,
 * keeps the default limit in this isolate, which costs nothing per request.
 */
export const authRateLimits: NonNullable<BetterAuthRateLimitOptions["customStorage"]> = {
	async consume(key, rule) {
		if (rule.window === DEFAULT_AUTH_LIMIT.window && rule.max === DEFAULT_AUTH_LIMIT.max) {
			return local.consume(key, [rule], Date.now());
		}
		return consumeDurably(`auth:${key}`, [
			rule,
			{ window: 60 * 60, max: rule.max * HOURLY_MULTIPLE },
		]);
	},
};

/**
 * Caps how many emails any one address gets, however many clients ask for them. Over the cap,
 * an email is dropped without telling the requester, as a reset for an unknown address is. Notices
 * have an allowance of their own, and one over it throws instead, so it is not taken as sent.
 */
export function limitRecipients(mailer: Mailer | undefined): Mailer | undefined {
	if (!mailer) return undefined;
	return {
		async send({ notice, reset, ...email }) {
			const address = plainAddress(email.to);
			const { allowed } = notice
				? await consumeDurably(`email-notice:${address}`, NOTICES_PER_RECIPIENT)
				: reset
					? await consumeDurably(`email-reset:${address}`, RESETS_PER_RECIPIENT)
					: await consumeDurably(`email:${address}`, EMAILS_PER_RECIPIENT);
			if (!allowed) {
				console.warn("email: not sent, this address got too many emails recently");
				if (notice) throw new NoticeLimitError("This address got too many notices recently.");
				return;
			}
			await mailer.send(email);
		},
	};
}

/**
 * The object that counts a key. Keys hold addresses, so they are hashed before they become Durable
 * Object names, which the dashboard can show. In the deployment's jurisdiction: counts in objects
 * from before it was set start again there.
 */
async function limiterFor(key: string) {
	return ownObjects(env.RATE_LIMITER).getByName(await sha256(key));
}

async function consumeDurably(key: string, rules: Rule[]): Promise<Decision> {
	try {
		return await (await limiterFor(key)).consume(rules);
	} catch (error) {
		// Counting in this isolate alone is weaker, but better than refusing everyone or no one.
		console.error("rate limit: Durable Object unavailable, counting in this isolate", error);
		return local.consume(key, rules, Date.now());
	}
}

async function sha256(text: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
