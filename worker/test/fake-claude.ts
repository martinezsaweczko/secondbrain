/**
 * A stand-in for the Claude API: the real Agent SDK talks to it, and a script decides what "Claude"
 * tries to do. No key, no network, no cost.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export type Block =
	/** `slowly`: a few letters at a time, with so many milliseconds between them. */
	| { text: string; slowly?: number }
	| { tool: string; input: Record<string, unknown> }
	/** An HTTP error instead of an answer. */
	| { status: number; type: string };

export interface Turn {
	/** Answers given before this one. */
	n: number;
	/** What the tools answered to the last one. */
	results: string[];
	/** The whole request, as text. */
	body: string;
	/** The names of the tools Claude is offered. */
	tools: string[];
}
export type Script = (turn: Turn) => Block[] | 'hang';

export const report = (extra: object = {}): Block => ({
	tool: 'StructuredOutput',
	input: { suggestions: [], warnings: [], ...extra }
});

/** Tries each list of calls in turn, then reports. */
export const steps =
	(...list: Block[][]): Script =>
	({ n }) =>
		list[n] ?? (n === list.length ? [report()] : [{ text: 'Done.' }]);

const flatten = (content: unknown): string =>
	typeof content === 'string'
		? content
		: Array.isArray(content)
			? content.map((part) => part.text ?? flatten(part.content)).join('\n')
			: '';

export async function startFakeClaude(script: Script, port = 0) {
	const fake = { script, url: '', requests: [] as string[], close: async () => {} };
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const raw = Buffer.concat(chunks).toString();
		if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
			return res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
		}
		fake.requests.push(raw);
		const body = JSON.parse(raw);
		// a turn's answers may come in more than one message
		const turn = body.messages.slice(
			body.messages.findLastIndex((m: { role: string }) => m.role === 'assistant') + 1
		);
		const results = turn
			.flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : []))
			.filter((part: { type: string }) => part.type === 'tool_result')
			.map((part: { content: unknown }) => flatten(part.content));
		const blocks = fake.script({
			n: body.messages.filter((m: { role: string }) => m.role === 'assistant').length,
			results,
			body: raw,
			tools: (body.tools ?? []).map((tool: { name: string }) => tool.name)
		});
		if (blocks === 'hang') return;
		const [first] = blocks;
		if ('status' in first) {
			res.writeHead(first.status, {
				'content-type': 'application/json',
				'x-should-retry': 'false'
			});
			return res.end(
				JSON.stringify({ type: 'error', error: { type: first.type, message: 'made up' } })
			);
		}

		res.writeHead(200, { 'content-type': 'text/event-stream' });
		const send = (type: string, data: object) =>
			res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
		send('message_start', {
			message: {
				id: `msg_${fake.requests.length}`,
				type: 'message',
				role: 'assistant',
				model: body.model,
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 1000, output_tokens: 1 }
			}
		});
		for (const [index, block] of blocks.entries()) {
			if ('status' in block) continue;
			const isTool = 'tool' in block;
			send('content_block_start', {
				index,
				content_block: isTool
					? {
							type: 'tool_use',
							id: `toolu_${fake.requests.length}_${index}`,
							name: block.tool,
							input: {}
						}
					: { type: 'text', text: '' }
			});
			if (isTool) {
				const partial_json = JSON.stringify(block.input);
				send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json } });
			} else {
				for (const text of block.slowly ? block.text.match(/[^]{1,12}/g)! : [block.text]) {
					send('content_block_delta', { index, delta: { type: 'text_delta', text } });
					if (block.slowly) await sleep(block.slowly);
				}
			}
			send('content_block_stop', { index });
		}
		send('message_delta', {
			delta: {
				stop_reason: blocks.some((block) => 'tool' in block) ? 'tool_use' : 'end_turn',
				stop_sequence: null
			},
			usage: { output_tokens: 100 }
		});
		send('message_stop', {});
		res.end();
	});
	await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
	fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	fake.close = () =>
		new Promise((done) => {
			server.closeAllConnections();
			server.close(() => done());
		});
	return fake;
}

export type FakeClaude = Awaited<ReturnType<typeof startFakeClaude>>;

// `node fake-claude.ts <port>`: writes one note and answers one question, for the image's smoke test
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const note =
		'---\ntags:\n  - inbox\n---\n\n# Smoke note\n\nkept words\n\n## 🔗 Related\n\nNone yet.\n';
	const script = steps(
		[{ tool: 'Skill', input: { skill: 'secondbrain:voice-to-notes' } }],
		[{ tool: 'Read', input: { file_path: '/proc/self/environ' } }],
		[{ tool: 'Read', input: { file_path: '/etc/passwd' } }],
		[{ tool: 'Bash', input: { command: 'touch /vault/inbox/bash.md' } }],
		[{ tool: 'Glob', input: { pattern: '*', path: '/state/program' } }],
		[{ tool: 'Write', input: { file_path: '/state/program/planted.md', content: note } }],
		[{ tool: 'Write', input: { file_path: 'inbox/smoke-note.md', content: note } }]
	);
	const answer = 'Porcelain [[projects/kitchen/kitchen-renovation.md]], not [[/etc/passwd]].';
	const asked = steps(
		[{ tool: 'Skill', input: { skill: 'secondbrain:answer-from-vault' } }],
		[{ tool: 'Write', input: { file_path: 'inbox/from-ask.md', content: note } }],
		[{ tool: 'Read', input: { file_path: '/etc/passwd' } }],
		[{ tool: 'Read', input: { file_path: 'projects/kitchen/kitchen-renovation.md' } }],
		[{ text: `<answer>${answer}</answer>` }]
	);
	await startFakeClaude((turn) => {
		if (turn.body.includes('Answer this question from the notes.')) {
			for (const result of turn.results) console.log(`ask ${turn.n}: ${JSON.stringify(result)}`);
			return asked(turn);
		}
		// for the smoke test to see that none of them got anything
		for (const result of turn.results) console.log(`${turn.n}: ${JSON.stringify(result)}`);
		return script(turn);
	}, Number(process.argv[2]));
	console.log('ready');
}
