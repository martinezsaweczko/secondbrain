/**
 * Local testing only (never in the image): runs the fake provider, plus a second port where
 * `?email=` chooses who signs in next. Prints both addresses as one JSON line.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startFakeOidc } from '../src/lib/server/auth/fake-oidc.ts';

const provider = await startFakeOidc({ clientId: 'local-test', clientSecret: 'local-test-secret' });

const control = createServer((req, res) => {
	const email = new URL(req.url ?? '/', 'http://control').searchParams.get('email');
	if (email) provider.setIdentity({ sub: email, email, name: email.split('@')[0] });
	res.end('ok');
});
control.listen(0, '127.0.0.1', () => {
	const { port } = control.address() as AddressInfo;
	console.log(
		JSON.stringify({ issuer: provider.issuer, control: `http://127.0.0.1:${port}/identity` })
	);
});
