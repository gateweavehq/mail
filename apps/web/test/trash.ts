/** What a test asks the Worker through. */
interface Fetches {
	fetch(url: string, init?: RequestInit): Promise<Response>;
}

/**
 * Deletes a stored message for good, as a person does: Delete puts it in the Trash, and an owner or
 * admin then deletes it from there. The answer is the second step's, or the first's when that failed.
 */
export async function deleteForGood(
	app: Fetches,
	mailbox: string,
	id: string,
	headers: Record<string, string>,
): Promise<Response> {
	const trashed = await app.fetch(`${mailbox}/${id}`, { method: "DELETE", headers });
	if (trashed.status !== 200) return trashed;
	return app.fetch(`${mailbox}/trash`, {
		method: "POST",
		headers: { ...headers, "content-type": "application/json" },
		body: JSON.stringify({ action: "delete-forever", id }),
	});
}
