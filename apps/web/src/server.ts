import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { finishAudienceRemovals } from "./server/audience";
import { db, handleAuthRequest } from "./server/auth";
import { pruneExpired } from "./server/db/prune";
import { directoryIn, receiveDeliveryEvents, replayEvents } from "./server/delivery-events";
import { findAddress } from "./server/directory";
import { finishAnswer } from "./server/finish-answer";
import { receiveMail } from "./server/inbound";
import {
	healthJobsResponse,
	inboundMailKey,
	keepDeliveryEvents,
	recordInboundFailure,
	replayKeptEvents,
	runSteps,
} from "./server/jobs";
import { finishRemovals, mailboxStub, resealMailboxes, storeMail } from "./server/mailbox";
import { resealSecrets } from "./server/reseal-secrets";
import { checkWebhooks, dropUnusedWebhooks } from "./server/resend-inbound";
import { searchFile } from "./server/search";
import { newNonce, withSecurityHeaders } from "./server/security-headers";
import { finishWebhooksRemovals, resealWebhooks } from "./server/webhooks";

export { Audience } from "./server/audience";
export { Backup } from "./server/backup";
export { Mailbox } from "./server/mailbox";
export { RateLimiter } from "./server/rate-limit";
export { Webhooks } from "./server/webhooks";

/** OAuth discovery documents for MCP clients. Better Auth serves them at the root. */
const OAUTH_DISCOVERY =
	/^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/|$)/;

/**
 * A branch's Preview gets none of the Worker's bindings or secrets, and accounts can't be run safely
 * without the database and the secret. So such a deployment serves nothing else.
 */
function notSetUp() {
	return new Response(
		"This deployment has no database or no BETTER_AUTH_SECRET, so it serves nothing. A Preview of a branch gets neither by itself: see Preview builds in docs/self-hosting.md.\n",
		{ status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
	);
}

function route(request: Request, nonce: string): Response | Promise<Response> {
	// Public and read only, before anything else, so our Status can watch the jobs from outside
	// (AGT-420). Without a database it answers 503 with no jobs.
	if (
		new URL(request.url).pathname === "/health/jobs" &&
		(request.method === "GET" || request.method === "HEAD")
	) {
		return healthJobsResponse(env.DB ? db : null);
	}
	if (request.method === "GET" || request.method === "HEAD") {
		const file = searchFile(new URL(request.url).pathname);
		if (file) return file;
	}
	if (!env.DB || !env.BETTER_AUTH_SECRET) return notSetUp();
	if (OAUTH_DISCOVERY.test(new URL(request.url).pathname)) return handleAuthRequest(request);
	return finishAnswer(handler.fetch(request, { context: { nonce } }));
}

/** A reseal's counts as logged: `failed` only when some did (AGT-420), so the usual line is as before. */
function shown<T extends { failed: number; due?: number; unsealable?: number }>(counts: T): object {
	const { failed, due: _due, unsealable, ...rest } = counts;
	return {
		...rest,
		...(failed > 0 ? { failed } : {}),
		...(unsealable ? { unsealable } : {}),
	};
}

/**
 * A reseal step fails when something was due and none of it could be opened, as after a wrong
 * SECRETS_KEY_PREVIOUS, where the rotation would otherwise never finish unseen (AGT-420).
 */
function nothingOpened(due: number, unopened: number): boolean {
	return due > 0 && unopened >= due;
}

export default {
	async fetch(request) {
		const nonce = newNonce();
		const response = await route(request, nonce);
		// Vite's dev server adds inline scripts of its own for hot reload, which have no nonce.
		if (import.meta.env.DEV) return response;
		return withSecurityHeaders(request, response, {
			nonce,
			oidcIssuer: env.OIDC_ISSUER,
			noindexAll: Boolean(env.SEARCH_NOINDEX),
		});
	},
	// With no database this throws, and the sender tries again later: not knowing an address is our
	// trouble, not a refusal.
	async email(message) {
		try {
			await receiveMail(
				message,
				(recipient) => findAddress(db, recipient, new Date()),
				(found) => storeMail(found, message),
			);
		} catch (error) {
			// The sender tries again later, then bounces: noted, so /health/jobs shows it (AGT-420). A
			// full mailbox is its owners' to empty, and told to them, not a fault of the service.
			// By a hash of the message: one that fails each time its sender tries again counts once.
			if (env.DB && !(error instanceof Error && error.name === "MailboxFullError"))
				await recordInboundFailure(db, await inboundMailKey(message));
			throw error;
		}
	},
	// Email Service's delivery events, from the queue each sending domain's subscription publishes to.
	// The log has counts, and what failed without addresses: the events name people's addresses.
	async queue(batch) {
		// The events queue and its dead-letter one both land here: a batch from the dead-letter
		// queue is the same events after their last try, run through the same keeping. Its name
		// goes into the line so the two can be told apart.
		if (!env.DB) {
			batch.retryAll();
			return;
		}
		const handled = await receiveDeliveryEvents(
			batch,
			directoryIn(db),
			mailboxStub,
			Date.now(),
			(events) => keepDeliveryEvents(db, events),
			batch.queue.endsWith("-dlq"),
		);
		const line = { queue: batch.queue, ...handled };
		(handled.failed ? console.error : console.log)(`delivery events: ${JSON.stringify(line)}`);
	},
	// Clears what is past its time, once a day, finishes the removal of mailboxes' mail, and, after
	// SECRETS_KEY changed, seals workspaces' secrets again under it and wakes mailboxes and webhooks
	// objects to do the same with their mail and signing secrets.
	// Each step on its own (AGT-420): one that fails stops none after it, and the run is recorded
	// with the names of the steps that failed, then ends as failed.
	async scheduled() {
		await runSteps(db, "daily", [
			["prune", () => pruneExpired(db)],
			["mailbox-removals", () => finishRemovals(db)],
			["audience-removals", () => finishAudienceRemovals(db)],
			["webhooks-removals", () => finishWebhooksRemovals(db)],
			["unused-webhooks", () => dropUnusedWebhooks(db)],
			["resend-webhooks", () => checkWebhooks(db)],
			// Delivery events the queue gave up on, or could not read, run again once a day (AGT-420).
			[
				"kept-delivery-events",
				async () => {
					const { failed } = await replayKeptEvents(db, (events) =>
						replayEvents(events, directoryIn(db), mailboxStub),
					);
					if (failed > 0) throw new Error(`kept delivery events: ${failed} failed again`);
				},
			],
			[
				"reseal-secrets",
				async () => {
					const secrets = await resealSecrets(db, env);
					// Counts only. While any of the three `left`s isn't 0, SECRETS_KEY_PREVIOUS is still needed.
					if (secrets && (secrets.resealed > 0 || secrets.left > 0)) {
						const { unsealable, ...counts } = secrets;
						(secrets.unopened > 0 || unsealable > 0 ? console.error : console.log)(
							`secrets: ${JSON.stringify(unsealable > 0 ? secrets : counts)}`,
						);
					}
					if (secrets && secrets.unsealable > 0)
						throw new Error(`reseal secrets: ${secrets.unsealable} without a sealer`);
					if (secrets && secrets.resealed === 0 && secrets.unopened > 0)
						throw new Error("reseal secrets: nothing due could be opened");
				},
			],
			[
				"reseal-mail",
				async () => {
					const mail = await resealMailboxes(db, env);
					if (mail)
						(mail.unopened > 0 || mail.failed > 0 ? console.error : console.log)(
							`raw mail: ${JSON.stringify(shown(mail))}`,
						);
					if (mail && mail.failed > 0) throw new Error(`reseal mail: ${mail.failed} not asked`);
					if (mail && nothingOpened(mail.due, mail.unopened))
						throw new Error("reseal mail: nothing due could be opened");
				},
			],
			[
				"reseal-webhooks",
				async () => {
					const hooks = await resealWebhooks(db, env);
					if (hooks)
						(hooks.unopened > 0 || hooks.failed > 0 ? console.error : console.log)(
							`webhooks: ${JSON.stringify(shown(hooks))}`,
						);
					if (hooks && hooks.failed > 0)
						throw new Error(`reseal webhooks: ${hooks.failed} not asked`);
					if (hooks && nothingOpened(hooks.due, hooks.unopened))
						throw new Error("reseal webhooks: nothing due could be opened");
					if (hooks && hooks.unsealable > 0)
						throw new Error(`reseal webhooks: ${hooks.unsealable} without a sealer`);
				},
			],
		]);
	},
} satisfies ExportedHandler<Cloudflare.Env>;
