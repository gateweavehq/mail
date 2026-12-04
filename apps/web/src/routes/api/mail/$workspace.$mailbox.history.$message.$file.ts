import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/mail/$workspace/$mailbox/history/$message/$file")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				const { historyAttachment } = await import("#/server/mailbox/history-view");
				return historyAttachment(params.workspace, params.mailbox, params.message, params.file);
			},
		},
	},
});
