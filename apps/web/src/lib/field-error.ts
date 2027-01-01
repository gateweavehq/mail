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
