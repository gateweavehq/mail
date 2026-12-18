/** The one scope Mail's MCP OAuth access means: use Mail as the approved agent. */
export const MCP_SCOPE = "mail";

/** What an MCP client may ask for. `offline_access` is the refresh token, not mail access. */
export const MCP_GRANT_SCOPES = ["offline_access", MCP_SCOPE];
