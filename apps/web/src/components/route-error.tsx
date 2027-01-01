import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { OperatorContact, useRootLegal } from "#/components/operator-contact";
import { Button } from "#/components/ui/button";
import { Notice } from "#/components/workspace/notice";
import { isMissingCode, reloadOncePerBuild } from "#/lib/new-build";

/** What a page shows when it fails to load, with a retry. */
export function RouteError({ error }: ErrorComponentProps) {
	const router = useRouter();
	const missingCode = isMissingCode(error);
	const legal = useRootLegal();
	// A newer version was released while this page was open: load it, once for this build.
	useEffect(() => {
		if (missingCode) reloadOncePerBuild();
	}, [missingCode]);
	if (missingCode) {
		return (
			<Notice
				title="A newer version of Mail is available"
				action={
					<Button variant="outline" onClick={() => window.location.reload()}>
						Reload the page
					</Button>
				}
			>
				This page was opened before the update. Reload it to continue.
			</Notice>
		);
	}
	return (
		<Notice
			title="Something went wrong"
			action={
				<Button variant="outline" onClick={() => void router.invalidate()}>
					Try again
				</Button>
			}
		>
			<div className="space-y-2">
				<p>
					{error instanceof Error && error.message
						? error.message
						: "This page could not be loaded."}
				</p>
				<OperatorContact links={legal} />
			</div>
		</Notice>
	);
}
