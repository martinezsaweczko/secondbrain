/**
 * What Claude writes, turned into what the app shows. Claude puts its answer between two marks and
 * cites a note by its path, `[[people/ana.md]]`. Text like that can be shown while it is written,
 * which a structured result cannot, and every path is compared with the notes Claude really read.
 * The app gets paragraphs, lists and **bold**, with `[1]` where a source belongs, and nothing else.
 */
import path from 'node:path';
import type { Source } from '../../app/src/lib/server/db/schema.ts';
import { fold } from './settings.ts';

const MAX_EXCERPT = 200;
const MAX_NOT_FOUND = 400;

/** The path of a note Claude read, or null. */
export type Find = (target: string) => string | null;

/** Looks a citation up among the notes that were read. Never on the disk. */
export function finder(opened: Iterable<string>, copy: string): Find {
	const key = (file: string) => fold(file.trim()).replace(/\.md$/, '');
	const notes = [...opened];
	return (target) => {
		const cited = target.startsWith(`${copy}/`) ? target.slice(copy.length + 1) : target;
		const wanted = key(cited.replace(/^\.?\//, ''));
		const exact = notes.filter((note) => key(note) === wanted);
		if (exact.length) return exact.find((note) => note === cited) ?? exact[0];
		// the name alone, as Obsidian writes links, if only one note has it
		const named = notes.filter((note) => key(path.basename(note)) === wanted);
		return named.length === 1 ? named[0] : null;
	};
}

/** The part of a message that is the answer. What Claude says before it is not for anyone. */
export function answerIn(message: string) {
	const start = /<(answer|not-found)>/i.exec(message);
	if (!start) return null;
	const rest = message.slice(start.index + start[0].length);
	const end = rest.search(/<\/(?:answer|not-found)>/i);
	return {
		found: start[1].toLowerCase() === 'answer',
		text: end === -1 ? rest : rest.slice(0, end),
		ended: end !== -1
	};
}

/** Stand for a citation until all else is removed: characters of private use, which have no meaning. */
const MARK = /\uE000(\d+)\uE001/g;

const LINK_TO = /\[([^[\]\n]+)\](?:\([^)\n]*\)|\[[^\]\n]*\])/g;

function again(text: string, pattern: RegExp, by: string): string {
	for (let before = ''; before !== text;) {
		before = text;
		text = text.replace(pattern, by);
	}
	return text;
}

/** Null: the line was only structure. */
function line(raw: string): string | null {
	let text = raw.trim().replace(/^(?:>\s*)+/, '');
	if (/^(?:[-*_=]\s*){3,}$/.test(text)) return '';
	if (text.startsWith('|')) {
		const cells = text.split('|').map((cell) => cell.trim());
		if (cells.every((cell) => /^[:\s-]*$/.test(cell))) return null;
		text = `- ${cells.filter(Boolean).join(', ')}`;
	}
	const item = /^(?:[-*+•]|(\d{1,3})[.)])(?:\s+|$)(?:\[[ x]\]\s+)?/i.exec(text);
	const start = item ? (item[1] ? `${item[1]}. ` : '- ') : '';
	let rest = text.slice(item?.[0].length ?? 0).replace(/^#{1,6}(?:\s+|$)/, '');
	rest = rest
		.replace(/\*{3,}/g, '**')
		.replace(/__(\S(?:[^\n]*?\S)?)__/g, '**$1**')
		.replace(/~~|==/g, '')
		.replace(/(^|[^*\w])\*(?![\s*])([^*]+?)(?<![\s*])\*(?![*\w])/g, '$1$2')
		.replace(/(^|[^_\w])_(?![\s_])([^_]+?)(?<![\s_])_(?![_\w])/g, '$1$2');
	// bold that never ends is not bold
	if ((rest.match(/\*\*/g)?.length ?? 0) % 2) {
		const last = rest.lastIndexOf('**');
		rest = rest.slice(0, last) + rest.slice(last + 2);
	}
	rest = rest
		.replaceAll('****', '')
		.replace(/\(\s*\)/g, '')
		.replace(/[ \t]+/g, ' ')
		.replace(/ +([.,;:!?])(?=\s|$)/g, '$1')
		.trim();
	return rest && start + rest;
}

/** The answer in the format of the app, and the notes it cites in the order of their numbers. */
export function format(markdown: string, find: Find) {
	const cited: string[] = [];
	let text = markdown
		.replace(/\r\n?|[\u2028\u2029]/g, '\n')
		.replace(/\n[ \t]*(?:\n[ \t]*)+/g, '\n\n')
		// eslint-disable-next-line no-control-regex
		.replace(/[\0-\x08\x0b-\x1f\x7f\uE000\uE001]/g, '')
		// first of all, so that nothing below is hidden behind a backslash
		.replace(/\\([\\`*_{}[\]()#+\-.!|<>~=])/g, '$1')
		.replace(/!?\[\[([^[\]\n]+)\]\]/g, (_, target: string) => {
			const [name, label = ''] = target.split('|').map((part) => part.trim());
			const note = find(name) ?? find(name.replace(/[#^].*$/, ''));
			return note === null ? label : `${label && `${label} `}\uE000${cited.push(note) - 1}\uE001`;
		})
		.replace(/^\s*(?:`{3,}|~{3,}).*$\n?/gm, '')
		.replace(/`+/g, '')
		.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+|[^\s<>@/]+@[^\s<>/]+)>/gi, '$1')
		.replace(/!\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])/g, '')
		.replace(/^\s*\[[^\]\n]+\]:.*$/gm, '')
		.replace(LINK_TO, '$1')
		.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
	// what `line` removes may have kept a forged number, a tag or a link apart: until none is left
	for (let before = '', round = 0; before !== text && round < 10; round++) {
		before = text;
		text = again(text, /<\/?[a-z][^<>]*>/gi, '');
		text = again(text, /\[\s*\^[^[\]\n]*\]|\[\s*\d{1,2}(?:\s*[,–-]\s*\d{1,2})*\s*\]/g, '');
		text = again(text, /\[((?:\s|\d|,|\uE000|\uE001)*)\]/g, '$1')
			.replace(LINK_TO, '$1')
			.split('\n')
			.map(line)
			.filter((text) => text !== null)
			.join('\n');
	}

	const sources: string[] = [];
	text = text
		.replace(MARK, (_, index: string) => {
			const note = cited[Number(index)];
			if (!sources.includes(note)) sources.push(note);
			return `[${sources.indexOf(note) + 1}]`;
		})
		.replace(/(\[\d+\])(?:[ ,]*\1)+/g, '$1')
		// a marker is not the start of a link
		.replace(/(\[\d+\])(?=\()/g, '$1 ')
		.replace(/^(\[\d+\]):/gm, '$1')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	return { text, sources };
}

/** What can be shown of a message that is still being written: whole pieces only. */
export function growing(message: string, find: Find): string {
	const part = answerIn(message);
	if (!part) return '';
	let { text } = part;
	if (!part.ended) {
		const at = text.lastIndexOf('\n') + 1;
		// not known yet what this line will be, or a table
		if (/^\s*(?:[-*+>#=~`•_]*|\d{1,3}[.)]?)\s*$|^\s*[|`~]/.test(text.slice(at))) {
			text = text.slice(0, at);
		}
		text = text
			.replace(/<(?:[/!a-z][^<>]*)?$/i, '')
			.replace(/!?\[(?:\[[^\]\n]*\]?|[^[\]\n]*(?:\](?:[([][^)\]\n]*)?)?)$/, '')
			.replace(/[*_~=\\]+$/, '');
	}
	return format(text, part.found ? find : () => null).text;
}

/** Short enough to be read at a glance: it only says that there is nothing. */
export function notFound(markdown: string): string {
	const text = format(markdown, () => null)
		.text.replace(/\n+(?:- )?/g, ' ')
		.replaceAll('**', '');
	if (text.length <= MAX_NOT_FOUND) return text;
	return `${text.slice(0, MAX_NOT_FOUND).replace(/\s+\S*$/, '')}…`;
}

/** Of a note, for its title and excerpt. A note can be a megabyte of anything. */
const MAX_LOOKED_AT = 200_000;
const MAX_LINE = 1000;

/**
 * The start of a note in lines of a bearable length: the patterns below take the square of it, and
 * while they run the whole worker stands still.
 */
const readable = (content: string) =>
	content
		.slice(0, MAX_LOOKED_AT)
		.split(/\r?\n/)
		.flatMap((line) => {
			const parts: string[] = [];
			while (line.length > MAX_LINE) {
				const space = line.lastIndexOf(' ', MAX_LINE);
				const at = space > MAX_LINE / 2 ? space : MAX_LINE;
				parts.push(line.slice(0, at));
				line = line.slice(at);
			}
			return [...parts, line];
		})
		.join('\n');

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const LINK = /!?\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g;

/** One line of a note without its Markdown. */
const plain = (text: string) =>
	text
		.replace(LINK, (_, target: string, label?: string) => label ?? path.basename(target))
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^[\s>]*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?/, '')
		.replace(/\*\*|__|==|~~|`|<[^>]*>/g, '')
		.replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, '$1$2')
		.replace(/\\?\|/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const words = (text: string) =>
	new Set(
		text
			.normalize('NFD')
			.replace(/\p{M}/gu, '')
			.toLowerCase()
			.match(/\p{L}{3,}|\d+/gu) ?? []
	);

const cut = (text: string) =>
	text.length <= MAX_EXCERPT ? text : text.slice(0, MAX_EXCERPT + 1).replace(/\s*\S*$/, '');

/** Whole sentences from each point of a line on, as many as fit. */
function* pieces(text: string): Generator<string> {
	const sentences = text.split(/(?<=[.!?])\s+/);
	for (let i = 0; i < sentences.length; i++) {
		let piece = cut(sentences[i]);
		for (let n = i + 1; n < sentences.length; n++) {
			if (piece.length + 1 + sentences[n].length > MAX_EXCERPT) break;
			piece += ` ${sentences[n]}`;
		}
		yield piece;
	}
}

/**
 * The words of the note that are closest to what the answer says with it: those that share the most
 * words with the first claim that shares any, where a word that is all over the note counts little.
 */
export function excerptOf(note: string, claims: string[]): string {
	const content = readable(note);
	const properties = FRONTMATTER.exec(content);
	const texts = content
		.slice(properties?.[0].length ?? 0)
		.split(/\r?\n/)
		.filter((raw) => !/^\s*(?:#{1,6}\s|```|~~~|[-*_|:\s]*$)/.test(raw));
	// a birthday or an address may be a property only
	const values = properties?.[1].split(/\r?\n/).filter((raw) => /^[\w -]+:\s*\S/.test(raw)) ?? [];
	const all = texts.map(plain).flatMap((text) => [...pieces(text)]);
	const start = all.find((text) => /[\p{L}\d]/u.test(text)) ?? '';
	all.push(...values.map((raw) => cut(plain(raw))));
	const held = all.map(words);
	const often = new Map<string, number>();
	for (const set of held) for (const word of set) often.set(word, (often.get(word) ?? 0) + 1);
	for (const claim of claims) {
		const wanted = [...words(claim)];
		const scores = held.map((set) =>
			wanted.reduce((sum, word) => sum + (set.has(word) ? 1 / often.get(word)! : 0), 0)
		);
		const best = Math.max(0, ...scores);
		if (best) return all[scores.indexOf(best)];
	}
	return start;
}

/** What the answer says before each `[number]`. */
function claimsFor(answer: string, number: number): string[] {
	const claims: string[] = [];
	for (const text of answer.split('\n')) {
		const parts = text.split(/((?:\[\d+\][ ,]*)+)/);
		for (let i = 1; i < parts.length; i += 2) {
			if (parts[i].includes(`[${number}]`)) claims.push(parts[i - 1]);
		}
	}
	return claims;
}

const realDate = (text: string | undefined) => {
	const day = /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(text ?? '')?.[0];
	const time = day ? Date.parse(`${day}T00:00:00Z`) : NaN;
	return day && !Number.isNaN(time) && new Date(time).toISOString().startsWith(day) ? day : null;
};

export function sourceOf(note: string, whole: string, answer: string, number: number): Source {
	const content = readable(whole);
	const properties = FRONTMATTER.exec(content);
	const heading = /^#[ \t]+(\S.*)$/m.exec(content.slice(properties?.[0].length ?? 0))?.[1] ?? '';
	const file = path.basename(note);
	const folder = path.dirname(note);
	const written = /^date\s*:\s*["'[]*([\d-]+)/m.exec(properties?.[1] ?? '')?.[1];
	const title = [...plain(heading)].slice(0, 200).join('') || file.replace(/\.md$/i, '');
	return {
		folder: folder === '.' ? '' : folder,
		file,
		title,
		date: realDate(written) ?? (/^\d{4}-\d{2}-\d{2}\.md$/i.test(file) ? realDate(file) : null),
		excerpt: excerptOf(content, claimsFor(answer, number)) || title
	};
}
