/**
 * The vault belongs to one person (VAULT_OWNER_EMAIL). The web app and the worker read the same
 * setting; without it nobody has a vault and the worker takes nothing.
 */
export function parseVaultOwner(value: string | undefined): string | null {
	const email = value?.trim().toLowerCase();
	if (!email) return null;
	if (!/^[^\s,;@]+@[^\s,;@]+$/.test(email)) {
		throw new Error('VAULT_OWNER_EMAIL must be one email address.');
	}
	return email;
}

/** A time zone name this system knows, or null. */
export function validTimezone(value: unknown): string | null {
	if (typeof value !== 'string' || !value || value.length > 64) return null;
	try {
		new Intl.DateTimeFormat('en', { timeZone: value });
		return value;
	} catch {
		return null;
	}
}
