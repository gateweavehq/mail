import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/mail/$workspace/$mailbox/trash")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				const { trashAnswer } = await import("#/server/mailbox/read");
				return trashAnswer(params.workspace, params.mailbox);
			},
			POST: async ({ request, params }) => {
				const { changeTrashAnswer } = await import("#/server/mailbox/read");
				return changeTrashAnswer(request, params.workspace, params.mailbox);
			},
		},
	},
});
