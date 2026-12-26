import { defineEnvVars } from '@sveltejs/kit/env';

// Checked at startup by src/lib/server/settings.ts, not here, so the build needs no values.
const optional = (description: string) => ({
	description,
	schema: (value: string | undefined) => value || undefined
});

export const variables = defineEnvVars({
	DATABASE_URL: optional('MySQL connection URL. Required.'),
	PUBLIC_ORIGIN: optional('The one address people use to reach the app. Required.'),
	SESSION_SECRET: optional('HMAC key for the sign-in cookie, 32+ characters. Required.'),
	COOKIE_SECURE: optional('"false" drops the Secure flag, under `pnpm dev` only.'),
	ADMIN_EMAILS: optional('Comma-separated emails that are approved admins at every sign-in.'),
	GOOGLE_CLIENT_ID: optional('Google OAuth client id.'),
	GOOGLE_CLIENT_SECRET: optional('Google OAuth client secret.'),
	GOOGLE_ISSUER: optional('Local testing only: another OpenID issuer on this machine.'),
	RECORDINGS_DIR: optional('Where audio is kept until its transcript is saved.'),
	MAX_AUDIO_MINUTES: optional('Longest recording, 60 unless set. Keep equal to Whisper’s.'),
	VAULT_OWNER_EMAIL: optional('The one person whose texts become notes. Unset: nobody’s.'),
	VAULT_NAME: optional('The vault’s name in Obsidian, once notes sync to it. Unset: no links.'),
	SYNC_URL: optional('The sync container, for the page that connects Obsidian. Unset: no page.'),
	SYNC_KEY: optional('Shared with the sync container only, 32+ characters.'),
	METRICS_PORT: optional('Port for Prometheus, /metrics. Never route it publicly. Unset: off.')
});
