/**
 * Test only: a TCP proxy in front of MySQL that can stop forwarding while keeping its
 * connections open, which is what a stalled server or a dead network path looks like.
 */
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export async function startProxy(target: { host: string; port: number }) {
	let stalled = false;
	let trigger: string | null = null;
	const sockets = new Set<Socket>();
	const held: (() => void)[] = [];
	const lost = new Set<Socket>();

	const server = createServer((client) => {
		const upstream = connect(target.port, target.host);
		const pipe = (from: Socket, to: Socket, outgoing: boolean) => {
			sockets.add(from);
			from.on('data', (chunk) => {
				if (outgoing && trigger && chunk.includes(trigger)) stalled = true;
				if (lost.has(from) || lost.has(to)) return;
				const send = () => to.destroyed || to.write(chunk);
				if (stalled) held.push(send);
				else send();
			});
			from.on('error', () => {});
			from.on('close', () => {
				sockets.delete(from);
				// a stalled path does not pass the close on either
				const end = () => to.destroy();
				if (stalled) held.push(end);
				else end();
			});
		};
		pipe(client, upstream, true);
		pipe(upstream, client, false);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

	return {
		port: (server.address() as AddressInfo).port,
		/** `url` pointed at the proxy. */
		url(url: string) {
			const through = new URL(url);
			through.hostname = '127.0.0.1';
			through.port = String(this.port);
			return through.toString();
		},
		stall() {
			stalled = true;
		},
		/** Stall as soon as the client sends a statement containing this text. */
		stallOn(text: string) {
			trigger = text;
		},
		/** The connections open now stay silent for ever; new ones work. */
		abandon() {
			for (const socket of sockets) lost.add(socket);
			stalled = false;
			held.splice(0);
		},
		resume() {
			stalled = false;
			trigger = null;
			for (const send of held.splice(0)) send();
		},
		close() {
			for (const socket of sockets) socket.destroy();
			return new Promise<void>((resolve) => server.close(() => resolve()));
		}
	};
}

export type Proxy = Awaited<ReturnType<typeof startProxy>>;
