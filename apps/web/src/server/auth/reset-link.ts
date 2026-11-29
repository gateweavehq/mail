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
	const callback = generated.searchParams.get("callbackURL") ?? "/reset-password";
	const page = new URL(callback, generated.origin);
	if (page.origin !== generated.origin) throw new Error("A reset link may not leave this server");
	page.hash = token;
	return page.href;
}
