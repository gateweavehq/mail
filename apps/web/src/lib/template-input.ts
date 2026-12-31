import * as v from "valibot";
import { MAX_SUBJECT, MAX_TEXT } from "./outbox";
import {
	MAX_TEMPLATE_NAME,
	MAX_VARIABLES,
	renderTemplate,
	sampleValues,
	UNSAFE,
} from "./templates";
import { list, record, text } from "./zod-words";

// The server reads a template with these. They live apart from templates.ts, which the pages
// import, so that the schemas stay out of the browser. They refuse in the words zod used
// (zod-words.ts).

// oxlint-disable-next-line typescript/no-misused-spread -- counts characters, so an emoji counts once.
const length = (value: string) => [...value].length;

/** A template's name: what people and agents call it, kept in the case it was written in. */
export const templateName = v.pipe(
	text(),
	v.trim(),
	v.check((name) => length(name) >= 1, "Give the template a name."),
	v.check(
		(name) => length(name) <= MAX_TEMPLATE_NAME,
		`A name takes ${MAX_TEMPLATE_NAME} characters at most.`,
	),
	v.check((name) => !UNSAFE.test(name), "A name can't hold a line break or another control."),
);

/**
 * A template as it may be saved, or why not: its subject and body read, its variables declared and
 * used, and the whole of it renderable, which it is tried with short values to see.
 */
export const templateInput = v.pipe(
	record({
		name: templateName,
		subject: v.pipe(
			text(),
			v.trim(),
			v.check((subject) => length(subject) >= 1, "Write a subject."),
			v.check(
				(subject) => length(subject) <= MAX_SUBJECT,
				`Too big: expected string to have <=${MAX_SUBJECT} characters`,
			),
		),
		body: v.pipe(
			text(),
			v.check((body) => length(body) <= MAX_TEXT, `The body takes ${MAX_TEXT} characters at most.`),
			v.check((body) => body.trim().length > 0, "Write a body."),
			v.transform((body) => body.replace(/\r\n?/g, "\n")),
		),
		variables: list(text({ max: 64 }), {
			max: MAX_VARIABLES,
			tooMany: `A template can have ${MAX_VARIABLES} variables at most.`,
		}),
	}),
	v.rawCheck(({ dataset, addIssue }) => {
		if (!dataset.typed) return;
		const tried = renderTemplate(dataset.value, sampleValues(dataset.value.variables));
		if (!tried.ok) addIssue({ message: tried.error });
	}),
);
export type TemplateInput = v.InferInput<typeof templateInput>;
