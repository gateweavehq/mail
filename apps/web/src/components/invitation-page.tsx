import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { LegalLinks } from "#/components/legal-links";
import { RelativeTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { VerifyEmailButton } from "#/components/verify-email";
import { authClient } from "#/lib/auth-client";
import type { LegalLinks as LegalLinksType } from "#/lib/legal";
import { useStepHeading } from "#/lib/page-focus";
import { loadAfresh } from "#/lib/session-end";
import { toastError } from "#/lib/toast-error";
import type { InvitationPreview } from "#/server/workspaces";

export interface InvitationPreviewResult {
	invitation: InvitationPreview | null;
	viewer: { email: string; emailVerified: boolean } | null;
	verificationRequired: boolean;
	signUpClosed: boolean;
}

export function InvitationResult({
	invitationId,
	preview,
	legal,
	returnTo,
	handoffFailed = false,
	onFinished,
}: {
	invitationId: string;
	preview: InvitationPreviewResult;
	legal: LegalLinksType | undefined;
	returnTo: string;
	handoffFailed?: boolean;
	onFinished?: () => void;
}) {
	const { invitation, viewer, verificationRequired, signUpClosed } = preview;

	if (!invitation) {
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
		<ValidInvitation
			invitationId={invitationId}
			invitation={invitation}
			viewer={viewer}
			verificationRequired={verificationRequired}
			signUpClosed={signUpClosed}
			legal={legal}
			returnTo={returnTo}
			handoffFailed={handoffFailed}
			onFinished={onFinished}
		/>
	);
}

function ValidInvitation({
	invitationId,
	invitation,
	viewer,
	verificationRequired,
	signUpClosed,
	legal,
	returnTo,
	handoffFailed,
	onFinished,
}: {
	invitationId: string;
	invitation: InvitationPreview;
	viewer: { email: string; emailVerified: boolean } | null;
	verificationRequired: boolean;
	signUpClosed: boolean;
	legal: LegalLinksType | undefined;
	returnTo: string;
	handoffFailed: boolean;
	onFinished?: () => void;
}) {
	const router = useRouter();
	const [pending, setPending] = useState(false);
	const title = `Join ${invitation.workspaceName}`;
	const role = invitation.role === "admin" ? "an admin" : `a ${invitation.role}`;
	const intro = (
		<p className="text-sm text-muted-foreground">
			{invitation.inviterName} invited <span className="text-foreground">{invitation.email}</span>{" "}
			to join as {role}. The invitation expires <RelativeTime at={invitation.expiresAt} />.
		</p>
	);

	const handoffWarning = handoffFailed ? (
		<p className="text-sm text-amber-700 dark:text-amber-400">
			This browser could not keep the invitation for sign-in or verification. Open your invitation
			link again in this browser if you leave this page.
		</p>
	) : null;

	async function switchAccount() {
		setPending(true);
		const result = await authClient.signOut();
		if (result.error) {
			setPending(false);
			toastError("Could not sign out", { description: result.error.message });
			return;
		}
		// A full load of the sign-in page: nothing the last account opened is kept for the next one.
		loadAfresh(
			router.buildLocation({
				to: "/login",
				search: { redirect: returnTo, email: invitation.email },
			}).href,
		);
	}

	async function accept() {
		setPending(true);
		const result = await authClient.organization.acceptInvitation({ invitationId });
		if (result.error) {
			setPending(false);
			toastError("Could not join", { description: result.error.message });
			return;
		}
		onFinished?.();
		await router.navigate({ to: "/$workspace", params: { workspace: invitation.workspaceSlug } });
	}

	async function decline() {
		setPending(true);
		const result = await authClient.organization.rejectInvitation({ invitationId });
		setPending(false);
		if (result.error) {
			toastError("Could not decline", { description: result.error.message });
			return;
		}
		onFinished?.();
		toast.success("Invitation declined");
		await router.navigate({ to: "/" });
	}

	if (!viewer && signUpClosed) {
		// The sign-up form makes no account here, so there is one way in for someone new: the
		// sign-in page's provider, which proves the address. It is the way in for the rest too.
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<p className="text-sm text-muted-foreground">
					To accept, sign in. If you are new here, continue with the sign-in provider on the next
					page, under {invitation.email}.
				</p>
				<Button asChild className="w-full">
					<Link to="/login" search={{ redirect: returnTo, email: invitation.email }}>
						Sign in
					</Link>
				</Button>
			</InvitationCard>
		);
	}

	if (!viewer) {
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<div className="space-y-2">
					<Button asChild className="w-full">
						<Link
							to="/login"
							search={{ redirect: returnTo, email: invitation.email, mode: "sign-up" }}
						>
							Create an account
						</Link>
					</Button>
					<Button asChild variant="outline" className="w-full">
						<Link to="/login" search={{ redirect: returnTo, email: invitation.email }}>
							Sign in
						</Link>
					</Button>
				</div>
			</InvitationCard>
		);
	}

	if (viewer.email.toLowerCase() !== invitation.email.toLowerCase()) {
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<p className="text-sm">
					You are signed in as <span className="font-medium">{viewer.email}</span>. Sign in with{" "}
					{invitation.email} to accept.
				</p>
				<Button className="w-full" onClick={() => void switchAccount()} disabled={pending}>
					Switch account
				</Button>
			</InvitationCard>
		);
	}

	if (verificationRequired && !viewer.emailVerified) {
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<p className="text-sm">
					To join, confirm that {invitation.email} is yours. We email it a link that brings you back
					here.
				</p>
				<VerifyEmailButton email={viewer.email} callbackURL={returnTo} className="w-full" />
			</InvitationCard>
		);
	}

	return (
		<InvitationCard legal={legal} title={title}>
			{intro}
			{handoffWarning}
			<div className="space-y-2">
				<Button className="w-full" onClick={() => void accept()} disabled={pending}>
					Join {invitation.workspaceName}
				</Button>
				<Button
					variant="ghost"
					className="w-full"
					onClick={() => void decline()}
					disabled={pending}
				>
					Decline
				</Button>
			</div>
		</InvitationCard>
	);
}

export function InvitationCard({
	title,
	legal,
	children,
}: {
	title: string;
	legal: LegalLinksType | undefined;
	children: ReactNode;
}) {
	const heading = useStepHeading(title);
	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<div className="w-full max-w-sm space-y-6">
				<h1 ref={heading} className="text-xl font-semibold tracking-tight">
					{title}
				</h1>
				{children}
				<LegalLinks links={legal} />
			</div>
		</main>
	);
}
