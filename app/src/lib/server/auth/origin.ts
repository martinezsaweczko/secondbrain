const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A state-changing request whose Origin is missing or is not ours. Kit's own check only covers
 * form content types; this one covers every content type, JSON included.
 */
export function isCrossSite(request: Request, publicOrigin: string): boolean {
	return !SAFE_METHODS.has(request.method) && request.headers.get('origin') !== publicOrigin;
}
