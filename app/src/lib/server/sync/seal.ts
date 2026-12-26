/**
 * How the app talks to the sync container. A message is encrypted and signed with SYNC_KEY, which
 * only the two of them have: it can hold passwords, and the cluster's network is not encrypted.
 * The other end is sync/seal.mjs.
 */
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';

export function seal(message: object, secret: string, now = Date.now()): string {
	const key = Buffer.from(hkdfSync('sha256', secret, '', 'secondbrain-sync', 32));
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const text = JSON.stringify({ ...message, at: now });
	const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
	return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
