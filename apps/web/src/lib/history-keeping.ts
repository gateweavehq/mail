import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";

/**
 * Whether this server can keep imported history, which it only keeps sealed, so that the Import
 * page can say so before anyone chooses a file. False for someone who may not import.
 */
export const canKeepHistory = createServerFn({ method: "GET" })
	.validator(v.pipe(v.string(), v.minLength(1)))
	.handler(async ({ data: slug }) => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(slug);
		if (!member) return false;
		const { env } = await import("cloudflare:workers");
		const { rawMail } = await import("#/server/mailbox/sealed");
		return rawMail(env).canSeal();
	});
