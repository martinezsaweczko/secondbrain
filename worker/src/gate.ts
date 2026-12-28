/**
 * Decides every tool call of a run, in code. Claude works in a private copy of the vault that
 * already lacks what it may not see (vault.ts); this keeps it inside that copy, and lets it do two
 * things: read, and, only in a run that writes notes, create new ones in the folders that exist.
 * Whatever is not listed is refused,
 * parameters included, so a tool or an option added by an update stays out until someone looks.
 */
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { addition, DAILY, dailyFolder, dayOf, takesNotes } from './vault.ts';

export const MAX_NOTES = 10;
export const MAX_NOTE_BYTES = 64 * 1024;

export const READ_TOOLS = ['Read', 'Glob', 'Grep', 'Skill'];
export const TOOLS = [...READ_TOOLS, 'Write'];
/** The SDK's way of returning the report. It touches nothing. */
export const REPORT = 'StructuredOutput';

const PARAMETERS: Record<string, string[]> = {
	Read: ['file_path', 'offset', 'limit', 'allow_large'],
	Glob: ['pattern', 'path'],
	Grep: [
		'pattern',
		'path',
		'glob',
		'output_mode',
		'-A',
		'-B',
		'-C',
		'context',
		'-n',
		'-i',
		'-o',
		'type',
		'head_limit',
		'offset',
		'multiline'
	],
	Write: ['file_path', 'content'],
	Skill: ['skill', 'args']
};

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
/** Names Windows cannot store; the vault may sync to one. */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)\.md$/;

/** Code blocks of these languages are shown as text by Obsidian and its common plugins. */
const INERT = /^[ \t]*(?:text|txt|plaintext|json|yaml|csv)?[ \t]*$/;
const SCHEME = /^(?:https?:\/\/|mailto:)/i;

/** Things that would load or run something, now or when clicked, in Obsidian. */
const ACTIVE: [RegExp, string][] = [
	[/!\[(?!\[)/, 'images from outside the vault'],
	[/\[\[\s*[a-z][a-z0-9+.-]{0,30}:/i, 'links or embeds from outside the vault in [[ ]]'],
	[/<(?!https?:\/\/|mailto:|[\w.+-]+@[\w.-]+>)[/!?]?[a-z]/i, 'HTML'],
	[/`\s*\$?=/, 'inline queries'],
	[/`\s*(?:INPUT|VIEW|BUTTON)\[/, 'buttons'],
	[/<%/, 'template commands'],
	[/\\(?:href|url|require|class|cssId|style)\s*\{/, 'commands in formulas'],
	[/(?:javascript|vbscript):\S/i, 'links that run code'],
	[/\b(?!https?:)[a-z][a-z0-9+.-]{0,30}:\/\//i, 'addresses other than http, https and mailto']
];

/** Where each Markdown link leads: `[a](here)` and `[a]: here`. Not footnotes, not `[[a]]: b`. */
function* destinations(text: string): Generator<string> {
	const start = /^[\s<]*/;
	for (const { index } of text.matchAll(/\]\(/g)) yield text.slice(index + 2).replace(start, '');
	for (const { index } of text.matchAll(/\]:/g)) {
		const before = text.slice(Math.max(0, index - 200), index);
		if (/(^|[^\\])\]$/.test(before) || /(^|[^\\])\[\^[^\s[\]]+$/.test(before)) continue;
		yield text.slice(index + 2).replace(start, '');
	}
}

function activeContent(text: string): string | null {
	for (const [pattern, what] of ACTIVE) if (pattern.test(text)) return what;
	// every fence, wherever it is: in a list, a quote, or unfinished
	for (const line of text.split(/\r\n?|\n/)) {
		const fence = /(?:`{3,}|~{3,})(.*)$/.exec(line);
		if (fence && !INERT.test(fence[1])) return 'code blocks other than text, json, yaml or csv';
	}
	for (const to of destinations(text)) {
		if (!SCHEME.test(to)) return 'links other than [[notes]], http, https and mailto';
	}
	return null;
}

export const allowedName = (file: string) =>
	NAME.test(file) && !DEVICE.test(file) && file.length <= 100;

/** Why this text may not become a note, or null. */
export function noteProblem(content: unknown, secret: string): string | null {
	if (typeof content !== 'string' || !content.trim()) return 'A note needs text.';
	if (Buffer.byteLength(content) > MAX_NOTE_BYTES) return 'The note is too long: split it.';
	// eslint-disable-next-line no-control-regex
	if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]/.test(content) || !content.isWellFormed()) {
		return 'The note has characters that are not text.';
	}
	if (secret && content.includes(secret)) return 'The note holds a secret.';
	const what = activeContent(content);
	return what && `Notes may not hold ${what}. Write it as plain Markdown.`;
}

const NO_FOLDER = 'That folder does not exist, and folders cannot be made. Use an existing one.';

const hidden = (relative: string) => relative.split(path.sep).some((part) => part.startsWith('.'));
const within = (root: string, file: string) => {
	const relative = path.relative(root, file);
	return !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null;
};

export interface GateOptions {
	/** The private copy, which is also Claude's working folder. */
	copy: string;
	/** Read-only, for the reference files of the shipped skills. */
	skillsDir: string;
	skills: string[];
	/** Every other tool is refused, also one this file knows. */
	tools: string[];
	secret: string;
}

export function createGate(options: GateOptions) {
	const copy = realpathSync(options.copy);
	const skillsDir = realpathSync(options.skillsDir);
	/** The notes let through, relative to the copy. */
	const written = new Set<string>();
	/** The notes Claude has read, relative to the copy. */
	const opened = new Set<string>();
	const refused: string[] = [];

	/** Is this an existing place Claude may read? Links are resolved before looking. */
	function readable(value: unknown): boolean {
		if (typeof value !== 'string' || value.includes('\0')) return false;
		let real: string;
		try {
			real = realpathSync(path.resolve(copy, value));
		} catch {
			return false;
		}
		const inCopy = within(copy, real);
		if (inCopy !== null) return !hidden(inCopy);
		return within(skillsDir, real) !== null;
	}

	/** A search pattern that stays below the folder it starts from. */
	const contained = (pattern: unknown) =>
		typeof pattern === 'string' &&
		!path.isAbsolute(pattern) &&
		!/(^|[/\\{,])\.\.?([/\\},]|$)/.test(pattern) &&
		!pattern.startsWith('~');

	/**
	 * A daily note, in the folder of its month. One that exists is not opened for writing: Claude
	 * writes only what to add, as `YYYY-MM-DD.add.md` next to it, and vault.ts puts that at the end
	 * of the real one.
	 */
	function dailyProblem(relative: string, file: string, content: unknown): string | null {
		const adds = file.endsWith('.add.md');
		const day = dayOf(adds ? file.replace(/\.add\.md$/, '.md') : file);
		if (!day) {
			return `The only notes in ${DAILY}/ are those of a day: ${DAILY}/YYYY/YYYY-MM/YYYY-MM-DD.md.`;
		}
		const place = dailyFolder(day);
		if (relative !== place) return `The note of that day goes in ${place}/.`;
		// daily-notes/ has to be there; the folder of a year or a month without notes may be missing
		for (const at of [DAILY, path.dirname(place), place]) {
			const real = path.join(copy, at);
			const info = lstatSync(real, { throwIfNoEntry: false });
			if (!info && at !== DAILY) break;
			if (!info?.isDirectory() || realpathSync(real) !== real) return NO_FOLDER;
		}
		if (written.has(`${place}/${day}.md`) || written.has(`${place}/${day}.add.md`)) {
			return 'You have written that daily note already, and it cannot be changed.';
		}
		const exists = lstatSync(path.join(copy, place, `${day}.md`), { throwIfNoEntry: false });
		if (exists && !adds) {
			return `That day has a note. Write only what is to be added at its end, in ${place}/${day}.add.md.`;
		}
		if (!exists && adds) return `That day has no note yet. Write it whole, in ${place}/${day}.md.`;
		return typeof content === 'string' && !addition(content)
			? 'A daily note needs text below its title.'
			: null;
	}

	function decide(tool: string, input: unknown): string | null {
		if (!options.tools.includes(tool)) return 'This tool is not available.';
		if (tool === REPORT) return null;
		if (!Object.hasOwn(PARAMETERS, tool)) return 'This tool is not available.';
		if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'Not valid.';
		const given = input as Record<string, unknown>;
		if (Object.keys(given).some((key) => !PARAMETERS[tool].includes(key))) {
			return 'That parameter is not available.';
		}

		switch (tool) {
			case 'Skill':
				return options.skills.includes(String(given.skill)) ? null : 'That skill is not available.';
			case 'Read':
				return readable(given.file_path) ? null : 'There is no such note.';
			case 'Glob':
			case 'Grep': {
				if (given.path !== undefined && !readable(given.path)) return 'There is no such folder.';
				const pattern = tool === 'Glob' ? given.pattern : (given.glob ?? '*');
				return contained(pattern) ? null : 'Search inside the vault only.';
			}
			case 'Write': {
				if (typeof given.file_path !== 'string') return 'Not valid.';
				const target = path.resolve(copy, given.file_path);
				const folder = path.dirname(target);
				const file = path.basename(target);
				const relative = within(copy, folder);
				const daily = relative === DAILY || !!relative?.startsWith(`${DAILY}/`);
				if (
					!relative ||
					given.file_path.split(/[/\\]/).includes('..') ||
					!(daily || takesNotes(relative))
				) {
					return 'New notes go in a folder of the vault, but not in templates/.';
				}
				const wrong = daily && dailyProblem(relative, file, given.content);
				if (wrong) return wrong;
				const info = lstatSync(folder, { throwIfNoEntry: false });
				if (!daily && (!info?.isDirectory() || realpathSync(folder) !== folder)) return NO_FOLDER;
				if (!daily && !allowedName(file)) {
					return 'File names are lowercase words with hyphens, then .md.';
				}
				const note = `${relative}/${file}`;
				if (written.has(note) || lstatSync(target, { throwIfNoEntry: false })) {
					return 'That file exists, and existing notes cannot be changed. Choose another name.';
				}
				if (written.size >= MAX_NOTES) return `At most ${MAX_NOTES} notes from one recording.`;
				const problem = noteProblem(given.content, options.secret);
				if (problem) return problem;
				written.add(note);
				return null;
			}
			default:
				return 'This tool is not available.';
		}
	}

	return {
		written,
		opened,
		/** After a tool did its work: a call that was allowed can still fail. */
		done(tool: string, input: unknown): void {
			const file = (input as { file_path?: unknown } | null)?.file_path;
			if (tool !== 'Read' || !readable(file)) return;
			const relative = within(copy, realpathSync(path.resolve(copy, String(file))));
			if (relative) opened.add(relative);
		},
		/** Names of the tools refused, for the log. Never what they were asked. */
		refused,
		/** Null to allow, else the reason Claude is given. An error refuses. */
		check(tool: string, input: unknown): string | null {
			let reason: string | null;
			try {
				reason = decide(tool, input);
			} catch {
				reason = 'Not valid.';
			}
			if (reason !== null) refused.push(Object.hasOwn(PARAMETERS, tool) ? tool : 'other');
			return reason;
		}
	};
}

export type Gate = ReturnType<typeof createGate>;
