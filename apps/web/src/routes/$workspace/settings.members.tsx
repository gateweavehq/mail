import { createFileRoute } from "@tanstack/react-router";
import * as v from "valibot";
import { MembersSettings } from "#/components/settings/members-settings";
import { Notice } from "#/components/workspace/notice";
import { getWorkspaceMembers } from "#/lib/members";
import { optionalOrDropped } from "#/lib/zod-words";

export const Route = createFileRoute("/$workspace/settings/members")({
	head: () => ({ meta: [{ title: "Members · Gateweave Mail" }] }),
	validateSearch: v.object({ invite: optionalOrDropped(v.boolean()) }),
	loader: ({ params }) => getWorkspaceMembers({ data: params.workspace }),
	component: MembersPage,
});

function MembersPage() {
	const data = Route.useLoaderData();
	const { invite } = Route.useSearch();

	if (!data) {
		return (
			<Notice title="Members unavailable">You are no longer a member of this workspace.</Notice>
		);
	}
	return (
		<MembersSettings
			members={data.members}
			invitations={data.invitations}
			inviteByEmail={data.inviteByEmail}
			emailEnabled={data.emailEnabled}
			invitationEmailsSpent={data.invitationEmailsSpent}
			focusInvite={invite === true}
		/>
	);
}
