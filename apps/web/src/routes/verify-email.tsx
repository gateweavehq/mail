import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import * as v from "valibot";
import { AuthPage } from "#/components/auth-page";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { VerifyEmailButton } from "#/components/verify-email";
import { authClient } from "#/lib/auth-client";
import { safeRedirect } from "#/lib/redirect";
import { getLegalLinks, getSession } from "#/lib/session";
import { optionalOrDropped } from "#/lib/zod-words";

/**
 * Where the link in a verification email leads. Opening it changes nothing: the address is confirmed
 * by the button, for someone signed in to that account or who knows its password.
 */
export const Route = createFileRoute("/verify-email")({
	/** Where to go once confirmed, such as the invitation that asked for it. */
	validateSearch: v.object({ callbackURL: optionalOrDropped(v.string()) }),
	// The token is in this page's URL, so it must not travel on as a referrer.
	head: () => ({
		meta: [
			{ title: "Confirm your address · Gateweave Mail" },
			{ name: "referrer", content: "no-referrer" },
		],
	}),
	loader: async () => {
		const [session, legal] = await Promise.all([getSession(), getLegalLinks()]);
		const viewer = session && {
			email: session.user.email,
			confirmed: session.user.emailVerified,
		};
		return { viewer, legal };
	},
	component: VerifyEmailPage,
});

const TITLE = "Confirm your address";

/** The link's token, which only the browser can read. */
const tokenInUrl = () => window.location.hash.slice(1);

function VerifyEmailPage() {
	const { legal } = Route.useLoaderData();
	const [token, setToken] = useState<string | null>(null);

	useEffect(() => {
		const readFragment = () => setToken(tokenInUrl());
		readFragment();
		window.addEventListener("hashchange", readFragment);
		return () => window.removeEventListener("hashchange", readFragment);
	}, []);

	if (token === null) {
		return (
			<AuthPage legal={legal} title={TITLE}>
				<p className="text-sm text-muted-foreground">Reading your link…</p>
			</AuthPage>
		);
	}
	if (!token) return <NoLink />;
	// Another link in the same tab starts over, with nothing of the last one's.
	return <OpenedLink key={token} token={token} />;
}

interface LinkedAccount {
	email: string;
	confirmed: boolean;
	signedIn: boolean;
	hasPassword: boolean;
}

function OpenedLink({ token }: { token: string }) {
	const { viewer, legal } = Route.useLoaderData();
	const next = safeRedirect(Route.useSearch().callbackURL) ?? "/";
	const router = useRouter();
	const [account, setAccount] = useState<LinkedAccount | null>(null);
	const [expired, setExpired] = useState(false);
	const [unread, setUnread] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: another attempt reads the link again
	useEffect(() => {
		let left = false;
		void authClient.confirmAddress.link({ token }).then((result) => {
			if (left) return;
			if (result.data) setAccount(result.data);
			else if (result.error.code === "INVALID_TOKEN") setExpired(true);
			else setUnread(result.error.message ?? "Something went wrong");
		});
		return () => {
			left = true;
		};
	}, [token, attempt]);

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!account) return;
		const password = new FormData(event.currentTarget).get("password");
		setPending(true);
		setError(null);
		const result = await authClient.confirmAddress({
			token,
			...(typeof password === "string" && { password }),
		});
		// Another link was opened in this tab meanwhile, and the page is about that one now.
		if (tokenInUrl() !== token) return;
		setPending(false);
		if (result.error) {
			if (result.error.code === "INVALID_TOKEN") setExpired(true);
			else setError(result.error.message ?? "Something went wrong");
			return;
		}
		toast.success("Address confirmed", {
			description: result.data.signedIn ? account.email : `Sign in as ${account.email}.`,
		});
		await router.invalidate();
		if (result.data.signedIn) await router.navigate({ href: next });
		else await router.navigate({ to: "/login", search: { redirect: next, email: account.email } });
	}

	if (expired) return <NoLink />;

	if (unread) {
		return (
			<AuthPage legal={legal} title="The link could not be read" description={unread}>
				<Button
					className="w-full"
					onClick={() => {
						setUnread(null);
						setAttempt((count) => count + 1);
					}}
				>
					Try again
				</Button>
			</AuthPage>
		);
	}

	if (!account) {
		return (
			<AuthPage legal={legal} title={TITLE}>
				<p className="text-sm text-muted-foreground">Reading your link…</p>
			</AuthPage>
		);
	}

	const address = <span className="text-foreground">{account.email}</span>;

	if (account.confirmed) return <Confirmed email={account.email} next={next} />;

	if (!account.signedIn && !account.hasPassword) {
		return (
			<AuthPage
				legal={legal}
				title={TITLE}
				description={<>Sign in as {address} first, then open the link in the email again.</>}
			>
				{viewer ? (
					<Button asChild className="w-full">
						<Link to="/">Go to Gateweave Mail</Link>
					</Button>
				) : (
					<SignIn next={next} email={account.email} />
				)}
			</AuthPage>
		);
	}

	return (
		<AuthPage
			legal={legal}
			title={TITLE}
			description={
				account.signedIn ? (
					<>Press the button to confirm that {address} is yours.</>
				) : (
					<>
						To confirm that {address} is yours, enter the password of that account.
						{viewer && ` You are signed in as ${viewer.email}.`}
					</>
				)
			}
		>
			<form onSubmit={(event) => void onSubmit(event)} className="space-y-4">
				{!account.signedIn && (
					<div className="space-y-2">
						<Label htmlFor="password">Password</Label>
						<Input
							id="password"
							name="password"
							type="password"
							autoComplete="current-password"
							required
						/>
					</div>
				)}
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<LiveButton type="submit" className="w-full" disabled={pending}>
					Confirm my address
				</LiveButton>
			</form>
			<p className="text-sm text-muted-foreground">
				If you did not make this account, do not confirm it:{" "}
				<Link
					to="/forgot-password"
					search={{ email: account.email }}
					className="font-medium text-foreground underline-offset-4 hover:underline"
				>
					reset its password
				</Link>{" "}
				to make it yours.
			</p>
		</AuthPage>
	);
}

/** A link that is too old or damaged, or none at all, and how to get another. */
function NoLink() {
	const { viewer, legal } = Route.useLoaderData();
	const next = safeRedirect(Route.useSearch().callbackURL) ?? "/";

	if (viewer?.confirmed) return <Confirmed email={viewer.email} next={next} />;
	return (
		<AuthPage
			legal={legal}
			title="This link no longer works"
			description={
				viewer
					? `A link to confirm an address works for 24 hours. We can email a new one to ${viewer.email}.`
					: "A link to confirm an address works for 24 hours. Sign in, and we can email you a new one."
			}
		>
			{viewer ? (
				<VerifyEmailButton email={viewer.email} callbackURL={next} className="w-full" />
			) : (
				<SignIn next={next} />
			)}
		</AuthPage>
	);
}

/** To sign in and come back to this page, which then offers a new link. */
function SignIn({ next, email }: { next: string; email?: string }) {
	const back =
		next === "/" ? "/verify-email" : `/verify-email?callbackURL=${encodeURIComponent(next)}`;
	return (
		<Button asChild className="w-full">
			<Link to="/login" search={{ redirect: back, email }}>
				Sign in
			</Link>
		</Button>
	);
}

function Confirmed({ email, next }: { email: string; next: string }) {
	const { legal } = Route.useLoaderData();
	return (
		<AuthPage legal={legal} title="Address confirmed" description={`${email} is confirmed.`}>
			<Button asChild className="w-full">
				<a href={next}>Continue</a>
			</Button>
		</AuthPage>
	);
}
