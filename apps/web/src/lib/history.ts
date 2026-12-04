import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const historySearch = z.object({
	folder: z.string().min(1).max(512).optional().catch(undefined),
	query: z.string().max(200).optional().catch(undefined),
	page: z.number().int().min(1).max(11).optional().catch(undefined),
	message: z.string().min(1).max(512).optional().catch(undefined),
});

export const getHistory = createServerFn({ method: "GET" })
	.validator(
		z.object({
			workspace: z.string().min(1).max(128),
			mailbox: z.string().min(1).max(128),
			filter: historySearch,
		}),
	)
	.handler(async ({ data }) => {
		const { viewHistory } = await import("#/server/mailbox/history-view");
		return viewHistory(data.workspace, data.mailbox, data.filter);
	});
