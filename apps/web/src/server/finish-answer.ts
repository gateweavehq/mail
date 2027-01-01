import { waitUntil } from "cloudflare:workers";

const settled = () => {};

/**
 * Lets TanStack Start finish its answer even when the visitor leaves first. Start and its router keep
 * the loading of their entries, manifest and route chunks at module level, and Workers settles a
 * promise only in the request that made it: one cancelled request would fail every later one.
 * `waitUntil` keeps the request for up to 30 seconds more. Every request does this, as each page has
 * a chunk of its own.
 */
export function finishAnswer(answer: Response | Promise<Response>): Promise<Response> {
	const finished = Promise.resolve(answer);
	waitUntil(finished.then(settled, settled));
	return finished;
}
