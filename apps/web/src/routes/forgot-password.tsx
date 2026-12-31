import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import * as v from "valibot";
import { AuthPage } from "#/components/auth-page";
import { LiveButton } from "#/components/live-button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient } from "#/lib/auth-client";
import { getAuthOptions } from "#/lib/session";
import { optionalOrDropped } from "#/lib/zod-words";

export const Route = createFileRoute("/forgot-password")({
	head: () => ({ meta: [{ title: "Reset your password · Gateweave Mail" }] }),
	validateSearch: v.object({ email: optionalOrDropped(v.string()) }),
	loader: () => getAuthOptions(),
	component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
	const options = Route.useLoaderData();
	const search = Route.useSearch();
	const [sentTo, setSentTo] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const email = String(new FormData(event.currentTarget).get("email")).trim();
		setPending(true);
		setError(null);
		const result = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
		setPending(false);
		if (result.error) {
			setError(result.error.message ?? "Something went wrong");
			return;
		}
		setSentTo(email);
	}

	if (!options.email) {
		return (
			<AuthPage
				legal={options.legal}
				title="Reset your password"
				description="This server does not send email, so it cannot send you a reset link. Ask whoever runs it to help."
			>
				<BackToSignIn />
			</AuthPage>
		);
	}

	if (sentTo) {
		return (
			<AuthPage
				legal={options.legal}
				title="Check your email"
				description={
					<>
						If <span className="text-foreground">{sentTo}</span> has an account, we sent it a link
						to choose a new password. The link works for one hour.
					</>
				}
			>
				<BackToSignIn />
			</AuthPage>
		);
	}

	return (
		<AuthPage
			legal={options.legal}
			title="Reset your password"
			description="Enter the email address you sign in with. We will send it a link to choose a new password."
		>
			<form onSubmit={(event) => void onSubmit(event)} className="space-y-4">
				<div className="space-y-2">
					<Label htmlFor="email">Email</Label>
					<Input
						id="email"
						name="email"
						type="email"
						autoComplete="email"
						defaultValue={search.email}
						autoFocus
						required
					/>
				</div>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<LiveButton type="submit" className="w-full" disabled={pending}>
					Send reset link
				</LiveButton>
			</form>
			<BackToSignIn />
		</AuthPage>
	);
}

function BackToSignIn() {
	return (
		<p className="text-center text-sm text-muted-foreground">
			<Link to="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
				Back to sign in
			</Link>
		</p>
	);
}
