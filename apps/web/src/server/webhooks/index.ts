import { env } from "cloudflare:workers";
import { asc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";
import { ownObjects } from "../jurisdiction";
import { keysDone } from "../reseal-state";
import { type SecretsKeySettings, secretsKeys } from "../secrets-key";

export { type Asker, type MailEvent, type Refused, Webhooks } from "./durable-object";

/** How many workspaces one daily run asks about webhook secrets under the previous key. */
export const RESEAL_WEBHOOKS_PER_RUN = 200;

/** The workspace's webhook object. Only the Worker reaches it, after checking who is asking. */
export function webhooksStub(workspaceId: string) {
	return ownObjects(env.WEBHOOKS).getByName(workspaceId);
}

/** Removes a deleted workspace's webhooks, with their secrets and what they had not delivered. */
export async function removeWebhooks(workspaceId: string): Promise<void> {
	try {
		await webhooksStub(workspaceId).destroy();
	} catch (error) {
		console.error("webhooks: removing a deleted workspace's failed; the daily run will", {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** How many removals of a workspace's webhooks one daily run finishes. The rest wait for the next. */
const WEBHOOKS_REMOVALS_PER_RUN = 100;

/**
 * Empties the webhook objects of workspaces that have gone, from D1's records (WEB-363). An object
 * with nothing left to send never wakes by itself, so nothing else would. Each record is forgotten
 * only after the object answers; a failure keeps it for the next run.
 */
export async function finishWebhooksRemovals(db: Database): Promise<number> {
	const { webhooksRemoval } = schema;
	const due = await db
		.select()
		.from(webhooksRemoval)
		.orderBy(asc(webhooksRemoval.attempts), asc(webhooksRemoval.removedAt))
		.limit(WEBHOOKS_REMOVALS_PER_RUN)
		.all();
	let failed = 0;
	for (const { organizationId, attempts } of due) {
		const row = eq(webhooksRemoval.organizationId, organizationId);
		try {
			await webhooksStub(organizationId).destroy();
			await db.delete(webhooksRemoval).where(row).run();
		} catch (error) {
			failed++;
			await db
				.update(webhooksRemoval)
				.set({ attempts: attempts + 1 })
				.where(row)
				.run();
			console.error("webhooks: finishing a removal failed; the next run will", {
				name: error instanceof Error ? error.name : "unknown",
			});
		}
	}
	// The rest went on; the step still ends as failed, so /health/jobs shows it.
	if (failed > 0) throw new Error(`webhook removals: ${failed} of ${due.length} failed`);
	return due.length;
}

/** Removes the webhooks an agent made with a key that was revoked, and what they had not delivered. */
export async function removeKeyWebhooks(workspaceId: string, keyId: string): Promise<void> {
	try {
		await webhooksStub(workspaceId).removeKey(keyId);
	} catch (error) {
		// The object also removes them when it finds the key gone, as does the webhooks page.
		console.error("webhooks: removing a revoked key's failed", {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** Removes the webhooks a deleted agent made for itself, and what they had not delivered. */
export async function removeAgentWebhooks(workspaceId: string, memberId: string): Promise<void> {
	try {
		await webhooksStub(workspaceId).removeAgent(memberId);
	} catch (error) {
		// The object also removes them when it finds the agent's keys gone, as does the webhooks page.
		console.error("webhooks: removing a deleted agent's failed", {
			name: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** What one daily run found of webhook secrets after `SECRETS_KEY` changed. */
export interface WebhooksResealed {
	/** Workspaces whose webhooks object answered. */
	asked: number;
	/** Secrets they hold that open with neither key. */
	unopened: number;
	/** Workspaces whose webhooks may still need the previous key, after this run. */
	left: number;
	/**
	 * Secrets the objects asked had under another key when they woke: sealed again since, still under
	 * the previous key, or unopened, each once (AGT-420).
	 */
	due: number;
	/** Objects that have a current key and could not make a sealer from it. */
	unsealable: number;
	/** Objects that could not be asked; each fails the step (AGT-420). */
	failed: number;
}

/**
 * Asks workspaces' webhooks objects to seal their secrets under the current `SECRETS_KEY`, which
 * each also does as it wakes, and notes in D1 each that holds none that needs the previous key
 * (`webhooks_sealed`, see `keysDone`), so that the previous key may go once no workspace is left.
 * Null when the deployment has no previous key. Those asked are picked at random from the rest, so
 * that one that keeps failing doesn't keep others from their turn. Asking wakes the object, which
 * makes an empty one for a workspace that never had webhooks, as a backup's read does.
 */
export async function resealWebhooks(
	db: Database,
	settings: SecretsKeySettings,
): Promise<WebhooksResealed | null> {
	const { current, previous } = await secretsKeys(settings);
	if (!current || !previous) return null;
	const { organization, webhooksSealed } = schema;
	const doneWith = keysDone(current.id, previous.id);
	const notDone = or(isNull(webhooksSealed.sealedUnder), ne(webhooksSealed.sealedUnder, doneWith));
	const due = await db
		.select({ id: organization.id })
		.from(organization)
		.leftJoin(webhooksSealed, eq(webhooksSealed.organizationId, organization.id))
		.where(notDone)
		.orderBy(sql`random()`)
		.limit(RESEAL_WEBHOOKS_PER_RUN)
		.all();
	const done: WebhooksResealed = {
		asked: 0,
		unopened: 0,
		left: 0,
		failed: 0,
		due: 0,
		unsealable: 0,
	};
	// A few at once: each is a call to the workspace's object.
	for (let at = 0; at < due.length; at += 10) {
		await Promise.all(
			due.slice(at, at + 10).map(async ({ id }) => {
				try {
					const status = await webhooksStub(id).secretsStatus();
					done.asked++;
					done.unopened += status.unopened;
					done.due += status.resealed + status.left + status.unopened;
					if (status.unsealable) done.unsealable++;
					// Only an object that judged by these same keys is done with the previous one: one
					// still running with others, as during a deploy, is asked again another day.
					if (status.left === 0 && status.keys === doneWith) {
						await db
							.insert(webhooksSealed)
							.values({ organizationId: id, sealedUnder: doneWith })
							.onConflictDoUpdate({
								target: webhooksSealed.organizationId,
								set: { sealedUnder: doneWith },
							})
							.run();
					}
				} catch (error) {
					done.failed++;
					console.error("webhooks: asking about secrets under the previous key failed", {
						name: error instanceof Error ? error.name : "unknown",
					});
				}
			}),
		);
	}
	const left = await db
		.select({ count: sql<number>`count(*)` })
		.from(organization)
		.leftJoin(webhooksSealed, eq(webhooksSealed.organizationId, organization.id))
		.where(notDone)
		.get();
	done.left = left?.count ?? 0;
	return done;
}
