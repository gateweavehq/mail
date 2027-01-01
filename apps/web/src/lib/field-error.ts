/**
 * What a field carries while the error in the element `id` is about it, so that a screen reader
 * says both on the field itself. `help` is the id of what always describes the field.
 */
export function fieldError(id: string, wrong: boolean, help?: string) {
	return {
		"aria-invalid": wrong || undefined,
		"aria-describedby": [wrong && id, help].filter(Boolean).join(" ") || undefined,
	};
}

/**
 * For the one field of a form whose answer does not say what was wrong: the connection or a limit
 * of the workspace can refuse it too. The error is said with the field, which is not called wrong.
 */
export function formError(id: string, shown: boolean) {
	return { "aria-describedby": shown ? id : undefined };
}
