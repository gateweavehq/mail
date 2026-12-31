CREATE INDEX `oauthAccessToken_expiresAt_idx` ON `oauth_access_token` (`expires_at`);--> statement-breakpoint
CREATE INDEX `oauthClientAssertion_expiresAt_idx` ON `oauth_client_assertion` (`expires_at`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_expiresAt_idx` ON `oauth_refresh_token` (`expires_at`);