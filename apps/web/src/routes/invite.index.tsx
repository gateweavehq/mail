import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
	InvitationCard,
	type InvitationPreviewResult,
	InvitationResult,
} from "#/components/invitation-page";
import { Button } from "#/components/ui/button";
import { previewInvitation } from "#/lib/members";
import {
	clearPendingInvitation,
	invitationIdFromHash,
	readPendingInvitation,
	rememberPendingInvitation,
} from "#/lib/pending-invitation";
import { getLegalLinks } from "#/lib/session";

export const Route = createFileRoute("/invite/")({
	// A verification link that failed sends the browser back here with an error code.
	validateSearch: z.object({ error: z.string().optional().catch(undefined) }),
	loader: () => getLegalLinks(),
	component: FragmentInvitePage,
});

type State = {
	invitationId?: string;
	preview?: InvitationPreviewResult;
	missing?: boolean;
};

/**
 * The fragment never reaches the server, so the browser first keeps it locally, then deliberately
 * posts it to the preview and invitation endpoints after any sign-in or verification detour.
 */
function FragmentInvitePage() {
	const legal = Route.useLoaderData();
	const { error } = Route.useSearch();
	const [state, setState] = useState<State>({});

	useEffect(() => {
		let cancelled = false;
		let attempt = 0;
		const openInvitation = () => {
			const current = ++attempt;
			const hash = window.location.hash;
			const fromHash = invitationIdFromHash(hash);
			if (hash.length > 1 && !fromHash) {
				clearPendingInvitation();
				window.history.replaceState(null, "", window.location.pathname + window.location.search);
				setState({ missing: true });
				return;
			}
			if (fromHash) {
				rememberPendingInvitation(fromHash);
				// The handoff is in storage now; leave no bearer token in history or a copied address.
				window.history.replaceState(null, "", window.location.pathname + window.location.search);
			}
			const invitationId = fromHash ?? readPendingInvitation();
			if (!invitationId) {
				setState({ missing: true });
				return;
			}
			setState({ invitationId });
			previewInvitation({ data: invitationId })
				.then((preview) => {
					if (cancelled || current !== attempt) return;
					if (!preview.invitation) clearPendingInvitation();
					setState({ invitationId, preview });
				})
				.catch(() => {
					if (cancelled || current !== attempt) return;
					setState({
						invitationId,
						preview: {
							invitation: null,
							viewer: null,
							verificationRequired: false,
							signUpClosed: false,
						},
					});
				});
		};
		openInvitation();
		window.addEventListener("hashchange", openInvitation);
		return () => {
			cancelled = true;
			window.removeEventListener("hashchange", openInvitation);
		};
	}, []);

	if (state.missing || !state.invitationId) {
		return (
			<InvitationCard legal={legal} title="This invitation is no longer valid">
				<p className="text-sm text-muted-foreground">
					It may have expired, been revoked or already been used. Ask whoever invited you for a new
					link.
				</p>
				<Button asChild variant="outline" className="w-full">
					<Link to="/">Go to Gateweave Mail</Link>
				</Button>
			</InvitationCard>
		);
	}

	if (!state.preview) {
		return (
			<InvitationCard legal={legal} title="Invitation">
				<p className="text-sm text-muted-foreground">Opening the invitation…</p>
			</InvitationCard>
		);
	}

	return (
		<InvitationResult
			invitationId={state.invitationId}
			preview={state.preview}
			legal={legal}
			linkError={error}
			returnTo="/invite"
			onFinished={clearPendingInvitation}
		/>
	);
}
