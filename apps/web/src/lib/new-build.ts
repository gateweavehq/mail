/**
 * After a release the files an open page was built from are gone, so the next page it opens fails
 * to load its code. The router reloads once per error message, and Safari gives every release the
 * same message: the second release left the tab on an error page. The page now loads itself new
 * once per build it runs: a reload that lands on the same build does not reload again.
 */

const KEY = "mail:reloaded-for-build";

const MISSING_CODE = [
	"Failed to fetch dynamically imported module",
	"Importing a module script failed",
	"error loading dynamically imported module",
	"Unable to preload CSS",
	"Failed to load module script",
];

/** Whether an error is a page's code that could not be fetched. */
export function isMissingCode(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	if (error.name === "ChunkLoadError") return true;
	return MISSING_CODE.some((text) => error.message.includes(text));
}

/** The build this page runs: its entry script changes name with every build. */
export function currentBuild(
	doc: Pick<Document, "querySelectorAll"> | undefined = globalThis.document,
): string {
	if (!doc) return "unknown";
	const scripts = [...doc.querySelectorAll<HTMLScriptElement>("script[type='module'][src]")];
	return scripts.map((script) => script.getAttribute("src") ?? "").join(" ") || "unknown";
}

/**
 * Loads the page new unless it did so already for this build. Returns whether it did.
 * Storage that cannot be used means no reload, so there is never a loop.
 */
export function reloadOncePerBuild(
	build = currentBuild(),
	storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.sessionStorage,
	reload: () => void = () => globalThis.location.reload(),
): boolean {
	try {
		if (!storage || storage.getItem(KEY) === build) return false;
		storage.setItem(KEY, build);
	} catch {
		return false;
	}
	reload();
	return true;
}

let listening = false;

/** Vite tells the page when it could not preload code; the page then loads itself new, once per build. */
export function reloadOnMissingCode(
	target: Pick<Window, "addEventListener"> | undefined = globalThis.window,
): void {
	if (!target || listening) return;
	listening = true;
	target.addEventListener("vite:preloadError", (event) => {
		if (reloadOncePerBuild()) event.preventDefault();
	});
}
