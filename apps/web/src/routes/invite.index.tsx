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
	invitationForPage,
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

type State =
	| { status: "loading" }
	| { status: "missing"; verification: boolean }
	| { status: "network-error"; invitationId: string }
	| {
			status: "ready";
			invitationId: string;
			preview: InvitationPreviewResult;
			handoffFailed: boolean;
	  };

/**
 * The fragment never reaches the server, so the browser first keeps it locally, then deliberately
 * posts it to the preview and invitation endpoints after any sign-in or verification detour.
 */
function FragmentInvitePage() {
	const legal = Route.useLoaderData();
	const { error } = Route.useSearch();
	const [state, setState] = useState<State>({ status: "loading" });
	const [retryCount, setRetryCount] = useState(0);

	useEffect(() => {
		let cancelled = false;
		// A retry starts a later generation, so an older preview cannot win even across cleanup races.
		let attempt = retryCount * 1_000_000;
		const openInvitation = () => {
			const current = ++attempt;
			setState({ status: "loading" });
			const hash = window.location.hash;
			const link = invitationForPage(hash, readPendingInvitation());
			if (link.kind === "malformed") {
				clearPendingInvitation();
				window.history.replaceState(null, "", window.location.pathname + window.location.search);
				setState({ status: "missing", verification: false });
				return;
			}
			if (link.kind === "missing") {
				setState({ status: "missing", verification: Boolean(error) });
				return;
			}
			let handoffFailed = false;
			if (link.fromHash) {
				handoffFailed = !rememberPendingInvitation(link.fromHash);
				// The handoff is in storage now when the browser allows it; leave no bearer token in
				// history or a copied address either way.
				window.history.replaceState(null, "", window.location.pathname + window.location.search);
			}
			const invitationId = link.invitationId;
			previewInvitation({ data: invitationId })
				.then((preview) => {
					if (cancelled || current !== attempt) return;
					if (!preview.invitation) clearPendingInvitation();
					setState({ status: "ready", invitationId, preview, handoffFailed });
				})
				.catch(() => {
					if (cancelled || current !== attempt) return;
					setState({ status: "network-error", invitationId });
				});
		};
		openInvitation();
		window.addEventListener("hashchange", openInvitation);
		return () => {
			cancelled = true;
			window.removeEventListener("hashchange", openInvitation);
		};
	}, [error, retryCount]);

	if (state.status === "loading") {
		return (
			<InvitationCard legal={legal} title="Invitation">
				<p className="text-sm text-muted-foreground">Opening the invitation…</p>
			</InvitationCard>
		);
	}

	if (state.status === "network-error") {
		return (
			<InvitationCard legal={legal} title="The invitation could not be opened">
				<p className="text-sm text-muted-foreground">
					Check your connection and try again. The invitation itself has not been answered.
				</p>
				<Button className="w-full" onClick={() => setRetryCount((count) => count + 1)}>
					Try again
				</Button>
			</InvitationCard>
		);
	}

	if (state.status === "missing") {
		if (state.verification) {
			return (
				<InvitationCard legal={legal} title="Open your invitation link again">
					<p className="text-sm text-muted-foreground">
						This browser does not have the invitation that the email link belongs to. Open your
						invitation link again in this browser, then sign in or create your account.
					</p>
				</InvitationCard>
			);
		}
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

	return (
		<InvitationResult
			invitationId={state.invitationId}
			preview={state.preview}
			legal={legal}
			linkError={error}
			returnTo="/invite"
			handoffFailed={state.handoffFailed}
			onFinished={clearPendingInvitation}
		/>
	);
}
