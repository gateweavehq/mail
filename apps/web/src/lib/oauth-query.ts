/**
 * The signed part of a Better Auth authorization query. `ba_param` names what the issuer signed;
 * analytics or router parameters outside that list are not part of the OAuth request.
 */
export function signedOAuthQuery(search: string): string | null {
	const raw = search.startsWith("?") ? search.slice(1) : search;
	if (!raw) return null;
	const params = new URLSearchParams(raw);
	const signedNames = new Set(params.getAll("ba_param"));
	if (!params.get("sig") || signedNames.size === 0) return null;
	const signed = new URLSearchParams();
	for (const [key, value] of params.entries()) {
		if (key === "sig" || key === "ba_param" || signedNames.has(key)) signed.append(key, value);
	}
	return signed.toString();
}
