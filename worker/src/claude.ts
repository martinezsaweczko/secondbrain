/**
 * One run of Claude in a private copy of the vault. All that keeps a run inside its limits is here,
 * once, for notes (notes.ts) and for questions (ask.ts).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
	HookCallback,
	SDKResultMessage,
	SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk';
import type { Run } from '../../app/src/lib/server/notes/queue.ts';
import { createGate, REPORT, type Gate } from './gate.ts';
import { loadSdk } from './program.ts';
import type { Limits, Settings } from './settings.ts';

const MAX_CONVENTIONS = 64 * 1024;

/** Refused by the gate in any case. Those a run may use are taken out. */
const NEVER = 'Bash Edit Write NotebookEdit WebFetch WebSearch Agent Task'.split(' ');

export class ClaudeError extends Error {
	readonly kind: string;
	/** Trying the same text again by itself would not help, or would only cost more. */
	readonly permanent: boolean;
	constructor(kind: string, permanent = false) {
		super(kind);
		this.kind = kind;
		this.permanent = permanent;
	}
}

export interface Place {
	/** Holds `vault/`, the private copy, and Claude Code's own `home/`. */
	dir: string;
	timezone: string;
	signal: AbortSignal;
}

export interface Conversation extends Place {
	limits: Pick<Limits, 'model' | 'maxTurns' | 'maxCostUsd' | 'maxSeconds'>;
	/** All that is offered, and all that the gate lets through. */
	tools: string[];
	/** The shipped skills it may load. */
	skills: string[];
	/** Gets the vault's conventions, fenced. */
	system: (conventions: string) => string;
	/** A line of our own about the text, such as its date. */
	about: string;
	/** What was said or typed, and what to call it. Untrusted. */
	name: string;
	text: string;
	/** A fixed sentence: what to do with the text. Never anything from outside (see `prompt`). */
	task: string;
	/** For a structured report at the end. */
	schema?: Record<string, unknown>;
	/** The message Claude is writing, all of it so far. It may still turn out to use a tool. */
	onText?: (text: string, gate: Gate) => void;
	/** Folders in which notes that exist may be changed. */
	editable?: string[];
}

export function when(date: Date, timeZone: string): string {
	const part = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat('en-CA', { ...options, timeZone }).format(date);
	const day = part({ year: 'numeric', month: '2-digit', day: '2-digit' });
	const time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
	return `${part({ weekday: 'long' })} ${day} ${time}, ${timeZone}`;
}

/** Text between marks it cannot contain, because they are made up for each run. */
const fenced = (name: string, mark: string, text: string) =>
	`<${name}-${mark}>\n${text}\n</${name}-${mark}>`;

/**
 * Claude Code reads files that a prompt mentions (`@notes/x.md`, `@/etc/passwd`) and runs commands
 * (`/compact`) before any hook is asked. It looks for them in the last block of the message only,
 * so that one is always the same sentence, and everything from outside goes in the block before
 * it. CLAUDE_CODE_DISABLE_ATTACHMENTS below turns mentions off as well; either is enough. The text
 * itself stays as it was said, e-mail addresses and @names included.
 */
export async function* prompt(untrusted: string, task: string): AsyncGenerator<SDKUserMessage> {
	yield {
		type: 'user',
		parent_tool_use_id: null,
		message: {
			role: 'user',
			content: [
				{ type: 'text', text: untrusted },
				{ type: 'text', text: task }
			]
		}
	};
}

const PERMANENT = new Set([
	'authentication_failed',
	'billing_error',
	'oauth_org_not_allowed',
	'account_on_hold',
	'verification_required',
	'invalid_request',
	'model_not_found'
]);

function measured(run: Run, result: SDKResultMessage) {
	const models = Object.values(result.modelUsage ?? {});
	const sum = (pick: (m: (typeof models)[number]) => number) =>
		models.reduce((total, m) => total + pick(m), 0);
	run.costUsd = result.total_cost_usd;
	run.turns = result.num_turns;
	run.inputTokens = sum((m) => m.inputTokens);
	run.outputTokens = sum((m) => m.outputTokens);
	run.cacheReadTokens = sum((m) => m.cacheReadInputTokens);
	run.cacheWriteTokens = sum((m) => m.cacheCreationInputTokens);
}

/**
 * Fills in `run` as it goes, so that what was spent is known however this ends. `said` is the text
 * of Claude's last message.
 */
export async function converse(settings: Settings, talk: Conversation, run: Run) {
	const { query } = await loadSdk(settings.program);
	const copy = path.join(talk.dir, 'vault');
	const home = path.join(talk.dir, 'home');
	await mkdir(home, { recursive: true, mode: 0o700 });
	const conventions = await readFile(path.join(copy, 'CLAUDE.md'), 'utf8').catch(() => '');
	// `secondbrain` is the plugin's name; Claude may use the short name as well
	const skills = talk.skills.map((name) => `secondbrain:${name}`);
	const mark = randomBytes(8).toString('hex');
	const gate = createGate({
		copy,
		skillsDir: path.join(settings.pluginDir, 'skills'),
		skills: [...skills, ...talk.skills],
		tools: talk.tools,
		secret: settings.apiKey,
		editable: talk.editable
	});
	const hook: HookCallback = async (input) => {
		const call = input as { tool_name?: string; tool_input?: unknown };
		const reason = gate.check(String(call.tool_name), call.tool_input);
		// a skill's arguments become part of its text, where mentions and commands would count again
		const bare = call.tool_name === 'Skill' && {
			updatedInput: { skill: (call.tool_input as { skill?: unknown } | null)?.skill }
		};
		return {
			hookSpecificOutput: {
				hookEventName: 'PreToolUse',
				permissionDecision: reason === null ? 'allow' : 'deny',
				permissionDecisionReason: reason ?? 'ok',
				...(reason === null && bare)
			}
		};
	};

	const done: HookCallback = async (input) => {
		const call = input as { tool_name?: string; tool_input?: unknown };
		gate.done(String(call.tool_name), call.tool_input);
		return {};
	};

	const stop = new AbortController();
	const limit = AbortSignal.timeout(talk.limits.maxSeconds * 1000);
	const cut = AbortSignal.any([talk.signal, limit]);
	const abort = () => stop.abort();
	cut.addEventListener('abort', abort, { once: true });
	if (cut.aborted) abort();

	let result: SDKResultMessage | null = null;
	let apiError: string | null = null;
	let said = '';
	let speaking = '';
	let growing = '';
	try {
		const messages = query({
			prompt: prompt(`${talk.about}\n\n${fenced(talk.name, mark, talk.text)}`, talk.task),
			options: {
				cwd: copy,
				model: talk.limits.model,
				systemPrompt: talk.system(
					fenced('conventions', mark, conventions.slice(0, MAX_CONVENTIONS) || 'None.')
				),
				// nothing is loaded from the vault, a home folder or a project: no settings, hooks,
				// MCP servers, commands, or CLAUDE.md files (which could import other files)
				settingSources: [],
				strictMcpConfig: true,
				mcpServers: {},
				plugins: [{ type: 'local', path: settings.pluginDir }],
				skills,
				tools: talk.tools.filter((tool) => tool !== REPORT),
				disallowedTools: NEVER.filter((tool) => !talk.tools.includes(tool)),
				permissionMode: 'dontAsk',
				hooks: { PreToolUse: [{ hooks: [hook] }], PostToolUse: [{ hooks: [done] }] },
				maxTurns: talk.limits.maxTurns,
				maxBudgetUsd: talk.limits.maxCostUsd,
				...(talk.schema && { outputFormat: { type: 'json_schema', schema: talk.schema } }),
				includePartialMessages: Boolean(talk.onText),
				persistSession: false,
				abortController: stop,
				// all of Claude Code's environment: no database address, and nothing inherited
				env: {
					PATH: process.env.PATH,
					HOME: home,
					CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
					TMPDIR: home,
					TZ: talk.timezone,
					ANTHROPIC_API_KEY: settings.apiKey,
					...(settings.apiUrl && { ANTHROPIC_BASE_URL: settings.apiUrl }),
					CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
					CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
					CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
					CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
					DISABLE_AUTOUPDATER: '1',
					ENABLE_TOOL_SEARCH: 'false'
				}
			}
		});
		for await (const message of messages) {
			if (message.type === 'stream_event') {
				const { event } = message;
				if (event.type === 'message_start') growing = '';
				if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
					growing += event.delta.text;
					talk.onText?.(growing, gate);
				}
			}
			if (message.type === 'assistant') {
				if (message.error) apiError = message.error;
				// a message comes in one piece per block
				if (message.message.id !== speaking) said = '';
				speaking = message.message.id;
				for (const block of message.message.content) if (block.type === 'text') said += block.text;
			}
			if (message.type === 'result') {
				result = message;
				measured(run, message);
			}
		}
	} catch {
		// never the message: it can quote the conversation. What happened is told apart below
	} finally {
		cut.removeEventListener('abort', abort);
	}

	talk.signal.throwIfAborted();
	if (limit.aborted) throw new ClaudeError('timeout');
	const ended = result?.subtype;
	if (ended === 'error_max_turns' || ended === 'error_max_budget_usd') {
		throw new ClaudeError('limit', true);
	}
	// the notes are written before the report, so a bad report loses only the suggestions
	const usable =
		(result?.subtype === 'success' && !result.is_error) ||
		ended === 'error_max_structured_output_retries';
	if (!result || !usable) {
		throw apiError && PERMANENT.has(apiError)
			? new ClaudeError('setup', true)
			: new ClaudeError('claude');
	}
	return { gate, result, said };
}
