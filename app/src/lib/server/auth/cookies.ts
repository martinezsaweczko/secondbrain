/** Cookie attributes in one place: a deletion must match how the cookie was set. */
export const cookieOptions = (secure: boolean, path = '/') => ({
	path,
	httpOnly: true,
	sameSite: 'lax' as const,
	secure
});
