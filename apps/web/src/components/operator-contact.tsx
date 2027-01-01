import { useRouterState } from "@tanstack/react-router";
import type { LegalLinks } from "#/lib/legal";

/**
 * A way to a person: the deployment's legal notice, which names whoever runs it. Nothing when it
 * has none, so a server somebody runs alone shows what it showed before.
 */
export function OperatorContact({
	links,
	lead = "Need a person?",
}: {
	links: LegalLinks | undefined;
	lead?: string;
}) {
	if (!links?.notice) return null;
	return (
		<p className="text-sm text-muted-foreground">
			{lead}{" "}
			<a
				href={links.notice}
				target="_blank"
				rel="noreferrer"
				className="underline underline-offset-4 hover:text-foreground"
			>
				Reach whoever runs this server
			</a>
			.
		</p>
	);
}

/** The legal links the root route loaded, for screens that have no page data of their own. */
export function useRootLegal(): LegalLinks | undefined {
	return useRouterState({
		select: (state) => state.matches[0]?.loaderData as LegalLinks | undefined,
	});
}
