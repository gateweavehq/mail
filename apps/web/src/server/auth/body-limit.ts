/**
 * The most an auth request holds: a client registering itself or a form of the sign-in pages takes a
 * few kilobytes, so 16 KiB is far past any of them, and what is kept from one stays small.
 */
export const MAX_AUTH_BODY_BYTES = 16 * 1024;

/**
 * The request with its body read, or null when that is over the limit. Counted as it arrives, so a
 * length the sender states, or leaves out, changes nothing.
 */
export async function withinBodyLimit(request: Request): Promise<Request | null> {
	if (!request.body) return request;
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	const reader = request.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_AUTH_BODY_BYTES) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(new Uint8Array(value));
	}
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body: await new Blob(chunks).arrayBuffer(),
		signal: request.signal,
	});
}
