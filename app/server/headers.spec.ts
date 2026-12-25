import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { cspDirectives } from './csp.js';
import { addOnWrite, originOf, securityHeaders } from './headers.js';

describe('security headers', () => {
	it('sends HSTS only for an https origin', () => {
		expect(securityHeaders('https://a.example')['strict-transport-security']).toBeDefined();
		expect(securityHeaders('http://localhost:3000')['strict-transport-security']).toBeUndefined();
	});

	it('reads PUBLIC_ORIGIN as a browser would before deciding', () => {
		for (const raw of ['HTTPS://A.Example/', ' https://a.example ', 'https://a.example:443']) {
			expect(originOf(raw), raw).toBe('https://a.example');
			expect(securityHeaders(originOf(raw))['strict-transport-security']).toBeDefined();
		}
		expect(originOf('nonsense')).toBeUndefined();
		expect(originOf(undefined)).toBeUndefined();
	});

	it('allows scripts from the app itself and from nowhere else', () => {
		expect(cspDirectives['script-src']).toEqual(['self']);
		expect(cspDirectives['default-src']).toEqual(['self']);
		expect(cspDirectives['object-src']).toEqual(['none']);
		expect(cspDirectives).not.toHaveProperty('script-src-elem');
		expect(cspDirectives).not.toHaveProperty('script-src-attr');
	});

	it('adds what a response lacks and leaves what it set', async () => {
		const headers = securityHeaders('https://a.example');
		const server = createServer((req, res) => {
			addOnWrite(res, headers);
			if (req.url === '/own') res.setHeader('content-security-policy', "default-src 'self'");
			if (req.url === '/redirect') return res.writeHead(308, { location: '/' }).end();
			res.statusCode = 403;
			res.end('no');
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		try {
			for (const path of ['/', '/redirect']) {
				const res = await fetch(base + path, { redirect: 'manual' });
				for (const [name, value] of Object.entries(headers)) {
					expect(res.headers.get(name), `${path} ${name}`).toBe(value);
				}
			}
			const own = await fetch(`${base}/own`);
			expect(own.headers.get('content-security-policy')).toBe("default-src 'self'");
		} finally {
			server.closeAllConnections();
			server.close();
		}
	});
});
