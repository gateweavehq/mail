import type { PersonRole } from "./roles";

interface Answer {
	data?: { id: string; email: string; role: string } | null;
	error?: { message?: string } | null;
}

/** The invitation calls of the auth client that {@link inviteWithRole} makes. */
export interface InvitationApi {
	invite(args: { email: string; role: PersonRole }): Promise<Answer>;
	cancel(invitationId: string): Promise<{ error?: { message?: string } | null }>;
}

/**
 * Invites an address with the picked role. Asking again for a pending invitation only renews it,
 * role and all, so one with another role is cancelled first, which also stops its link.
 */
export async function inviteWithRole(
	api: InvitationApi,
	pending: readonly { id: string; email: string; role: PersonRole }[],
	email: string,
	role: PersonRole,
): Promise<Answer> {
	const address = email.toLowerCase();
	for (const invitation of pending) {
		if (invitation.email.toLowerCase() !== address || invitation.role === role) continue;
		const { error } = await api.cancel(invitation.id);
		if (error) return { error };
	}
	const answer = await api.invite({ email, role });
	if (!answer.data || answer.data.role === role) return answer;
	// The page's list was behind: the address was pending with another role after all.
	const { error } = await api.cancel(answer.data.id);
	if (error) return { error };
	const again = await api.invite({ email, role });
	if (!again.data || again.data.role === role) return again;
	// Somebody else is inviting this address at the same moment: their choice is not overruled.
	return { error: { message: "Someone else just invited this address with another role." } };
}
