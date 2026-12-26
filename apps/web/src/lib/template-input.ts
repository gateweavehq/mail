import { z } from "zod";
import { MAX_SUBJECT, MAX_TEXT } from "./outbox";
import {
	MAX_TEMPLATE_NAME,
	MAX_VARIABLES,
	renderTemplate,
	sampleValues,
	UNSAFE,
} from "./templates";

// The server reads a template with these. They live apart from templates.ts, which the pages
// import, so that zod stays out of the browser.

/** A template's name: what people and agents call it, kept in the case it was written in. */
export const templateName = z
	.string()
	.trim()
	.min(1, "Give the template a name.")
	.max(MAX_TEMPLATE_NAME, `A name takes ${MAX_TEMPLATE_NAME} characters at most.`)
	.refine((name) => !UNSAFE.test(name), "A name can't hold a line break or another control.");

/**
 * A template as it may be saved, or why not: its subject and body read, its variables declared and
 * used, and the whole of it renderable, which it is tried with short values to see.
 */
export const templateInput = z
	.object({
		name: templateName,
		subject: z.string().trim().min(1, "Write a subject.").max(MAX_SUBJECT),
		body: z
			.string()
			.max(MAX_TEXT, `The body takes ${MAX_TEXT} characters at most.`)
			.refine((body) => body.trim().length > 0, "Write a body.")
			.transform((body) => body.replace(/\r\n?/g, "\n")),
		variables: z
			.array(z.string().max(64))
			.max(MAX_VARIABLES, `A template can have ${MAX_VARIABLES} variables at most.`),
	})
	.superRefine((input, context) => {
		const tried = renderTemplate(input, sampleValues(input.variables));
		if (!tried.ok) context.addIssue({ code: "custom", message: tried.error });
	});
export type TemplateInput = z.input<typeof templateInput>;
