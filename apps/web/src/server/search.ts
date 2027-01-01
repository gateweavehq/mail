/**
 * What search engines may list. Only the pages anybody may open stay findable: the start page and
 * signing in. Every other answer says `noindex`: pages for signed-in people, and those with a
 * token in their address (a reset, an invitation, a confirmation), which a posted link could
 * otherwise put in search. A robots.txt rule would not do: a page it closes is never fetched, so
 * its `noindex` is never read, and its address can still be listed.
 */
const FINDABLE = new Set(["/", "/login", "/forgot-password"]);

/**
 * The X-Robots-Tag an answer gets, or none. `everywhere`: this deployment is not for searchers at
 * all (staging), which sets SEARCH_NOINDEX.
 */
export function robotsTag(pathname: string, everywhere: boolean): string | undefined {
	return everywhere || !FINDABLE.has(pathname) ? "noindex" : undefined;
}

/**
 * /robots.txt and /sitemap.xml, which would otherwise look like a workspace's name and be sent to
 * sign in. Robots may fetch everything, so that they read each page's own answer.
 */
export function searchFile(pathname: string): Response | undefined {
	if (pathname === "/robots.txt") {
		return new Response("User-agent: *\nAllow: /\n", {
			headers: {
				"content-type": "text/plain; charset=utf-8",
				"cache-control": "public, max-age=3600",
			},
		});
	}
	if (pathname === "/sitemap.xml") return new Response("Not found", { status: 404 });
	return undefined;
}
