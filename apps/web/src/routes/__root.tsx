import { TanStackDevtools } from "@tanstack/react-devtools";
import { createRootRoute, HeadContent, Link, Scripts } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import type { ReactNode } from "react";
import { OperatorContact } from "#/components/operator-contact";
import { Button } from "#/components/ui/button";
import { Toaster } from "#/components/ui/sonner";
import { Notice } from "#/components/workspace/notice";
import { getLegalLinks } from "#/lib/session";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
	head: ({ match }) => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			// An unmatched address renders the root's notFoundComponent with a successful root match.
			{ title: match._notFound ? "Page not found · Gateweave Mail" : "Gateweave Mail" },
			{
				name: "description",
				content:
					"Mailboxes for people and AI agents on Cloudflare. Receive, read and send mail; agents work over MCP or an API, with webhooks.",
			},
			// What a shared link shows. Words only: there is no picture made for it.
			{ property: "og:type", content: "website" },
			{ property: "og:site_name", content: "Gateweave Mail" },
			{ property: "og:title", content: "Gateweave Mail" },
			{
				property: "og:description",
				content:
					"Mailboxes for people and AI agents on Cloudflare. Receive, read and send mail; agents work over MCP or an API, with webhooks.",
			},
			{ name: "twitter:card", content: "summary" },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
			{ rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
		],
	}),
	// The deployment's legal links, once: screens with no page data of their own (not found, a
	// failed page) name whoever runs the server from them.
	loader: () => getLegalLinks(),
	staleTime: Number.POSITIVE_INFINITY,
	shellComponent: RootDocument,
	notFoundComponent: NotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<head>
				<HeadContent />
			</head>
			<body>
				{children}
				<Toaster />
				{import.meta.env.DEV && (
					<TanStackDevtools
						config={{ position: "bottom-right" }}
						plugins={[{ name: "TanStack Router", render: <TanStackRouterDevtoolsPanel /> }]}
					/>
				)}
				<Scripts />
			</body>
		</html>
	);
}

function NotFound() {
	const legal = Route.useLoaderData();
	return (
		<main className="grid min-h-svh place-items-center">
			<Notice
				title="Page not found"
				action={
					<Button asChild variant="outline">
						<Link to="/">Go to Gateweave Mail</Link>
					</Button>
				}
			>
				Check the address, or start from your workspaces.
			</Notice>
			<OperatorContact links={legal} />
		</main>
	);
}
