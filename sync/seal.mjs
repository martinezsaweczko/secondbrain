/**
 * How the web app talks to this container. A message is encrypted and signed with SYNC_KEY, which
 * only the two of them have: it can hold passwords, and the cluster's network is not encrypted.
 * The same few lines are in app/src/lib/server/sync/seal.ts, and a test there runs both.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const MAX_AGE_MS = 60_000;

export function sealer(secret) {
	if (!secret || secret.length < 32) throw new Error('SYNC_KEY must be at least 32 characters.');
	const key = Buffer.from(hkdfSync('sha256', secret, '', 'secondbrain-sync', 32));
	const used = new Map();
	return {
		seal(message, now = Date.now()) {
			const iv = randomBytes(12);
			const cipher = createCipheriv('aes-256-gcm', key, iv);
			const text = JSON.stringify({ ...message, at: now });
			const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
			return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
		},
		/** The message, or null if it is not ours, too old, or was used before. */
		open(sealed, now = Date.now()) {
			try {
				const data = Buffer.from(sealed, 'base64');
				const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), {
					authTagLength: 16
				});
				decipher.setAuthTag(data.subarray(12, 28));
				const text = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
				const message = JSON.parse(text.toString('utf8'));
				if (!(Math.abs(now - message.at) <= MAX_AGE_MS)) return null;
				const id = data.subarray(0, 12).toString('hex');
				for (const [old, at] of used) if (now - at > 2 * MAX_AGE_MS) used.delete(old);
				if (used.has(id)) return null;
				used.set(id, now);
				return message;
			} catch {
				return null;
			}
		}
	};
}
