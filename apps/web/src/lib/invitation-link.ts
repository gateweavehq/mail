/** The link that opens an invitation. The bearer id stays in the fragment, out of the request. */
export function invitationLink(origin: string, invitationId: string): string {
	return new URL(`/invite#${encodeURIComponent(invitationId)}`, origin).href;
}
