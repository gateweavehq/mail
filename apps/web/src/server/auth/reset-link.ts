const BETTER_AUTH_RESET = "/api/auth/reset-password/";

/**
 * The reset page's own link for Better Auth's generated one. Better Auth's link carries the
 * bearer token in its path; the fragment keeps it out of the request the page makes.
 */
export function passwordResetLink(url: string): string {
	const generated = new URL(url);
	if (!generated.pathname.startsWith(BETTER_AUTH_RESET)) {
		throw new Error("Better Auth's reset link changed shape");
	}
	const token = decodeURIComponent(generated.pathname.slice(BETTER_AUTH_RESET.length));
	if (!token || token.includes("/")) throw new Error("Better Auth's reset link changed shape");
	const page = new URL("/reset-password", generated.origin);
	page.hash = token;
	return page.href;
}
