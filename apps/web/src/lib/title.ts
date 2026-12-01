import { useEffect } from "react";

/**
 * Names the browser tab after what is on screen, e.g. "Repositories · Gateweave Mail".
 * Only for a title the router's `head` cannot know: one decided in the browser after the page
 * has loaded, such as an invitation preview fetched from a fragment or an account page's
 * post-action state. Everything else belongs in the route's `head`, which the router applies
 * on every navigation — a page without one falls back to the product's, instead of keeping the
 * page before it's.
 */
export function useDocumentTitle(title: string | undefined): void {
	useEffect(() => {
		if (title) document.title = `${title} · Gateweave Mail`;
	}, [title]);
}
