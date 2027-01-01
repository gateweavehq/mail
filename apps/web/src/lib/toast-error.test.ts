import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toast } from "sonner";
import { expect, it } from "vitest";
import { toastError } from "./toast-error";

it("keeps an error longer than other notices, with a button to close it", () => {
	const id = toastError("Could not sign out", { description: "Try again." });
	expect(toast.getToasts().find((one) => one.id === id)).toMatchObject({
		type: "error",
		description: "Try again.",
		closeButton: true,
		duration: 20_000,
	});
});

it("every error notice of the app is one of these", () => {
	const src = join(import.meta.dirname, "..");
	const direct = readdirSync(src, { recursive: true, encoding: "utf8" })
		.filter((file) => /\.tsx?$/.test(file) && !/toast-error/.test(file))
		.filter((file) => readFileSync(join(src, file), "utf8").includes("toast.error("));
	expect(direct).toEqual([]);
});
