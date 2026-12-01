import { createFileRoute } from "@tanstack/react-router";
import { AgentsSettings } from "#/components/settings/agents-settings";
import { Notice } from "#/components/workspace/notice";
import { getWorkspaceAgents } from "#/lib/agents";

export const Route = createFileRoute("/$workspace/settings/agents")({
	head: () => ({ meta: [{ title: "Agents · Gateweave Mail" }] }),
	loader: ({ params }) => getWorkspaceAgents({ data: params.workspace }),
	component: AgentsPage,
});

function AgentsPage() {
	const data = Route.useLoaderData();

	if (!data) {
		return (
			<Notice title="Agents unavailable">You are no longer a member of this workspace.</Notice>
		);
	}
	return (
		<AgentsSettings
			admin={data.admin}
			agents={data.agents}
			apiUrl={data.apiUrl}
			domains={data.domains}
		/>
	);
}
