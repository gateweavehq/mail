import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { optionalOrDropped, wholeNumber } from "#/lib/search-schema";

export const historySearch = v.object({
	folder: optionalOrDropped(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(512))),
	query: optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(200))),
	page: optionalOrDropped(v.pipe(wholeNumber(), v.minValue(1), v.maxValue(11))),
	message: optionalOrDropped(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(512))),
});

export const getHistory = createServerFn({ method: "GET" })
	.validator(
		v.object({
			workspace: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(128)),
			mailbox: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(128)),
			filter: historySearch,
		}),
	)
	.handler(async ({ data }) => {
		const { viewHistory } = await import("#/server/mailbox/history-view");
		return viewHistory(data.workspace, data.mailbox, data.filter);
	});
