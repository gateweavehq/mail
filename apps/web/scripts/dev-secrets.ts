/**
 * Settings Mail runs without (see src/server/env.d.ts). `secrets.required` in wrangler.jsonc
 * stops a deploy that lacks BETTER_AUTH_SECRET, but in local dev it also drops every other key
 * from .dev.vars. So in dev, these are added to the list when .dev.vars sets them.
 */
export const OPTIONAL_SECRETS = [
	"BETTER_AUTH_URL",
	"GITHUB_CLIENT_ID",
	"GITHUB_CLIENT_SECRET",
	"OIDC_ISSUER",
	"OIDC_CLIENT_ID",
	"OIDC_CLIENT_SECRET",
	"OIDC_PROVIDER_NAME",
	"SIGN_UP_ALLOW",
	"SIGN_UP_REQUEST_URL",
	"EMAIL_FROM",
	"LEGAL_NOTICE_URL",
	"PRIVACY_POLICY_URL",
	"TERMS_URL",
	"SEARCH_NOINDEX",
	"DNS_RESOLVER_URL",
	"MAILBOX_BYTES",
	"SEND_PER_DAY",
	"DIRECT_DELIVERY",
	"DURABLE_OBJECT_JURISDICTION",
	"SECRETS_KEY",
	"SECRETS_KEY_PREVIOUS",
	"RESEND_API_URL",
	"EMAIL_SENDING_ACCOUNT_ID",
	"EMAIL_SENDING_API_TOKEN",
] as const;

/** What local dev loads from .dev.vars: the required secrets, and the optional ones it sets. */
export function devSecrets(required: readonly string[], set: ReadonlySet<string>): string[] {
	return [...required, ...OPTIONAL_SECRETS.filter((key) => set.has(key))];
}
