/** Test only: a stand-in for the Whisper service, on this machine. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeWhisper {
	url: string;
	/** What the next transcriptions answer; `hang` never does. */
	reply: { status: number; body?: unknown } | 'hang';
	up: boolean;
	requests: Buffer[];
	close(): Promise<void>;
}

export const heard = (text: string) => ({
	status: 200,
	body: { text, language: 'es', duration: 12.4, processing_seconds: 1 }
});

export async function startFakeWhisper(): Promise<FakeWhisper> {
	const server = http.createServer((req, res) => {
		if (req.url === '/healthz') return void res.writeHead(fake.up ? 200 : 503).end('{}');
		const chunks: Buffer[] = [];
		req.on('data', (c: Buffer) => chunks.push(c));
		req.on('end', () => {
			fake.requests.push(Buffer.concat(chunks));
			const reply = fake.reply;
			if (reply === 'hang') return;
			res.writeHead(reply.status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(reply.body ?? {}));
		});
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	const fake: FakeWhisper = {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		reply: heard('hola'),
		up: true,
		requests: [],
		close: () =>
			new Promise<void>((done) => {
				server.closeAllConnections();
				server.close(() => done());
			})
	};
	return fake;
}
