/**
 * The address that names whoever runs this server, for account mail: the deployment's legal notice.
 * Nothing when it has none, or where the configuration can't be read, so a mail never fails for it.
 */
export async function operatorReach(): Promise<string | undefined> {
	try {
		const { legalLinks } = await import("../legal");
		return legalLinks()?.notice;
	} catch {
		return undefined;
	}
}
