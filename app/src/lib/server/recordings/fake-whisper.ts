/** Test only: a stand-in for the Whisper service, on this machine. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isModel } from '../../speech.ts';

export interface FakeWhisper {
	url: string;
	/** What the next transcriptions answer; `hang` never does. */
	reply: { status: number; body?: unknown } | 'hang';
	up: boolean;
	requests: Buffer[];
	/** The `model` field of each request; null without one. */
	models: (string | null)[];
	/** False: like a service from before there was a choice, which ignores the field. */
	knowsModels: boolean;
	close(): Promise<void>;
}

export const heard = (text: string) => ({
	status: 200,
	body: { text, language: 'es', duration: 12.4, processing_seconds: 1 }
});

/** The field must come before the file, or a real service would learn of it too late. */
function modelIn(request: Buffer): string | null {
	const head = request.subarray(0, request.indexOf('name="file"')).toString('latin1');
	return /name="model"\r\n\r\n([^\r]*)\r\n/.exec(head)?.[1] ?? null;
}

export async function startFakeWhisper(): Promise<FakeWhisper> {
	const server = http.createServer((req, res) => {
		if (req.url === '/healthz') return void res.writeHead(fake.up ? 200 : 503).end('{}');
		const chunks: Buffer[] = [];
		req.on('data', (c: Buffer) => chunks.push(c));
		req.on('end', () => {
			const request = Buffer.concat(chunks);
			fake.requests.push(request);
			const model = modelIn(request);
			fake.models.push(model);
			let reply = fake.reply;
			if (reply === 'hang') return;
			if (fake.knowsModels && reply.status === 200) {
				const used = model ?? 'whisper';
				// Parakeet does not say which language it heard
				const more = used === 'parakeet' ? { model: used, language: null } : { model: used };
				reply = isModel(used)
					? { status: 200, body: { ...Object(reply.body), ...more } }
					: { status: 400 };
			}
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
		models: [],
		knowsModels: true,
		close: () =>
			new Promise<void>((done) => {
				server.closeAllConnections();
				server.close(() => done());
			})
	};
	return fake;
}
