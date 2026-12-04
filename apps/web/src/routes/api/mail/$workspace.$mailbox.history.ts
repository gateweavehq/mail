import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/mail/$workspace/$mailbox/history")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				const { historyStatus } = await import("#/server/mailbox/history-import");
				return historyStatus(params.workspace, params.mailbox);
			},
			POST: async ({ request, params }) => {
				const { importHistory } = await import("#/server/mailbox/history-import");
				return importHistory(request, params.workspace, params.mailbox);
			},
		},
	},
});
