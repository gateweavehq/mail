import { createFileRoute, redirect } from "@tanstack/react-router";
import { Notice } from "#/components/workspace/notice";
import { getInboxes } from "#/lib/mailbox";
import { isAdminRole } from "#/lib/roles";
import { getWorkspace } from "#/lib/workspace";

// The workspace's home is its mail: the first mailbox the person may read. Setting mailboxes up
// lives in Settings, so nobody looking for their mail lands on a form for making one.
export const Route = createFileRoute("/$workspace/")({
	head: () => ({ meta: [{ title: "Mail · Gateweave Mail" }] }),
	loader: async ({ params }) => {
		const [inboxes, workspace] = await Promise.all([
			getInboxes({ data: params.workspace }),
			getWorkspace({ data: params.workspace }),
		]);
		const [first] = inboxes ?? [];
		if (first) {
			throw redirect({
				to: "/$workspace/mailboxes/$mailbox",
				params: { workspace: params.workspace, mailbox: first.id },
				replace: true,
			});
		}
		// An owner or admin with no mailbox yet has one thing to do here: make one.
		if (workspace && isAdminRole(workspace.role)) {
			throw redirect({
				to: "/$workspace/settings/mailboxes",
				params: { workspace: params.workspace },
				replace: true,
			});
		}
		return null;
	},
	component: NoMailbox,
});

function NoMailbox() {
	return (
		<div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
			<Notice title="No mailboxes you can read">
				Nobody has shared a mailbox with you yet. An owner or admin of the workspace can.
			</Notice>
		</div>
	);
}
