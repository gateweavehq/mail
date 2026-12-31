import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import * as v from "valibot";
import { AuthPage } from "#/components/auth-page";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient } from "#/lib/auth-client";
import { getLegalLinks } from "#/lib/session";
import { optionalOrDropped } from "#/lib/zod-words";

// Old emailed links went through Better Auth with the token in the query; new ones carry it after
// the #, which a browser sends to nobody. The error is from a link Better Auth already checked.
const resetSearch = v.object({
	token: optionalOrDropped(v.string()),
	error: optionalOrDropped(v.string()),
});

export const Route = createFileRoute("/reset-password")({
	validateSearch: resetSearch,
	// The token is in this page's URL, so it must not travel on as a referrer.
	head: () => ({
		meta: [
			{ title: "Choose a new password · Gateweave Mail" },
			{ name: "referrer", content: "no-referrer" },
		],
	}),
	loader: () => getLegalLinks(),
	component: ResetPasswordPage,
});

function ResetPasswordPage() {
	const { token: emailed, error: linkError } = Route.useSearch();
	const legal = Route.useLoaderData();
	// Only the browser can read the fragment, so until this has run there is nothing to say.
	const [passedOn, setPassedOn] = useState<string | null | undefined>(undefined);
	const token = passedOn ?? emailed;
	const [expired, setExpired] = useState(false);
	const [done, setDone] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	useEffect(() => {
		const readFragment = () => {
			setPassedOn(window.location.hash.slice(1) || null);
			// A replacement link in the same tab must not inherit the last link's outcome.
			setExpired(false);
			setError(null);
			setDone(false);
			setPending(false);
		};
		readFragment();
		window.addEventListener("hashchange", readFragment);
		return () => window.removeEventListener("hashchange", readFragment);
	}, []);

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = new FormData(event.currentTarget);
		const password = String(form.get("password"));
		if (password !== String(form.get("confirm"))) {
			setError("The passwords do not match");
			return;
		}
		// The fragment can move on before React re-renders, and even before its listener has
		// run; what the browser shows now is the only token worth submitting. Read it before
		// anything that locks the form, so a missing one leaves the form usable.
		const submittedToken = window.location.hash.slice(1) || emailed;
		if (!submittedToken) return;
		setPending(true);
		setError(null);
		const result = await authClient.resetPassword({ newPassword: password, token: submittedToken });
		if ((window.location.hash.slice(1) || emailed) !== submittedToken) return;
		setPending(false);
		if (result.error) {
			if (result.error.code === "INVALID_TOKEN") setExpired(true);
			else setError(result.error.message ?? "Something went wrong");
			return;
		}
		setDone(true);
	}

	if (done) {
		return (
			<AuthPage
				legal={legal}
				title="Password changed"
				description="You were signed out on every device. Sign in with your new password."
			>
				<Button asChild className="w-full">
					<Link to="/login">Sign in</Link>
				</Button>
			</AuthPage>
		);
	}

	if (passedOn === undefined && !emailed && !linkError) {
		return (
			<AuthPage legal={legal} title="Choose a new password">
				<p className="text-sm text-muted-foreground">Reading your link…</p>
			</AuthPage>
		);
	}

	if (!token || linkError || expired) {
		return (
			<AuthPage
				legal={legal}
				title="This link no longer works"
				description="A reset link works once, for one hour. Ask for a new one."
			>
				<Button asChild className="w-full">
					<Link to="/forgot-password">Send a new link</Link>
				</Button>
			</AuthPage>
		);
	}

	return (
		<AuthPage legal={legal} title="Choose a new password">
			<form key={token} onSubmit={(event) => void onSubmit(event)} className="space-y-4">
				<div className="space-y-2">
					<Label htmlFor="password">New password</Label>
					<Input
						id="password"
						name="password"
						type="password"
						minLength={8}
						autoComplete="new-password"
						autoFocus
						required
					/>
				</div>
				<div className="space-y-2">
					<Label htmlFor="confirm">Repeat it</Label>
					<Input
						id="confirm"
						name="confirm"
						type="password"
						minLength={8}
						autoComplete="new-password"
						required
					/>
				</div>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<LiveButton type="submit" className="w-full" disabled={pending}>
					Change password
				</LiveButton>
			</form>
		</AuthPage>
	);
}
