import { createFileRoute } from "@tanstack/react-router";
import * as v from "valibot";
import { InvitationResult } from "#/components/invitation-page";
import { previewInvitation } from "#/lib/members";
import { clearPendingInvitation } from "#/lib/pending-invitation";
import { optionalOrDropped } from "#/lib/search-schema";
import { getLegalLinks } from "#/lib/session";

export const Route = createFileRoute("/invite/$invitationId")({
	// A verification link that failed sends the browser back here with an error code.
	validateSearch: v.object({ error: optionalOrDropped(v.string()) }),
	loader: async ({ params }) => {
		const [preview, legal] = await Promise.all([
			previewInvitation({ data: params.invitationId }),
			getLegalLinks(),
		]);
		return { ...preview, legal };
	},
	head: ({ loaderData }) => ({
		meta: [
			{
				title: `${loaderData?.invitation ? `Join ${loaderData.invitation.workspaceName}` : "Invitation"} · Gateweave Mail`,
			},
		],
	}),
	component: LegacyInvitePage,
});

/** Existing invitation links keep working until their invitations expire. New links use `/invite#id`. */
function LegacyInvitePage() {
	const { invitationId } = Route.useParams();
	const { error } = Route.useSearch();
	const { legal, ...preview } = Route.useLoaderData();
	return (
		<InvitationResult
			invitationId={invitationId}
			preview={preview}
			legal={legal}
			linkError={error}
			returnTo={`/invite/${invitationId}`}
			onFinished={() => clearPendingInvitation(invitationId)}
		/>
	);
}
