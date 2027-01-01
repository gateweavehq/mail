import { expect, it } from "vitest";
import { fieldError, formError } from "#/lib/field-error";

it("calls a field wrong only when the error is about it", () => {
	expect(fieldError("e", true, "help")).toEqual({
		"aria-invalid": true,
		"aria-describedby": "e help",
	});
	expect(fieldError("e", false, "help")).toEqual({
		"aria-invalid": undefined,
		"aria-describedby": "help",
	});
});

it("says a form's error with its field without calling the field wrong", () => {
	expect(formError("e", true)).toEqual({ "aria-describedby": "e" });
	expect(formError("e", false)).toEqual({ "aria-describedby": undefined });
});
