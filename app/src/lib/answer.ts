/**
 * Claude's answer, read into data that the page draws with its own elements, so nothing in it can
 * become HTML. It knows paragraphs, `- ` and `1. ` lists, **bold** and markers like [1]; anything
 * else stays the text it is.
 */
export type Inline =
	| { kind: 'text'; text: string }
	| { kind: 'bold'; parts: Inline[] }
	/** The word before the markers comes with them, so that a marker never starts a line. */
	| { kind: 'cite'; word: string; notes: number[] };

export type Block =
	| { kind: 'p'; parts: Inline[] }
	| { kind: 'ul'; items: Inline[][] }
	| { kind: 'ol'; start: number; items: Inline[][] };

const BULLET = /^\s*- +(\S.*)$/;
const NUMBER = /^\s*(\d{1,3})\. +(\S.*)$/;
const MARKS = /\*\*(?!\s)([^*]+)(?<!\s)\*\*|\[\d{1,3}\](?: ?\[\d{1,3}\])*/g;
/** Longer than this it may have to break, so it does not stay with its marker. */
const WORD_CHARS = 30;

/** `sources`: how many there are. A marker that points at none of them is left out. */
function inline(text: string, sources: number): Inline[] {
	const parts: Inline[] = [];
	const add = (text: string) => {
		const last = parts.at(-1);
		if (!text) return;
		if (last?.kind === 'text') last.text += text;
		else parts.push({ kind: 'text', text });
	};
	let from = 0;
	for (const match of text.matchAll(MARKS)) {
		const before = text.slice(from, match.index);
		from = match.index + match[0].length;
		if (match[1] !== undefined) {
			add(before);
			parts.push({ kind: 'bold', parts: inline(match[1], sources) });
			continue;
		}
		add(before.trimEnd());
		const notes = [...new Set(match[0].match(/\d+/g)!.map(Number))].filter(
			(n) => n >= 1 && n <= sources
		);
		if (!notes.length) continue;
		const last = parts.at(-1);
		let word = '';
		if (last?.kind === 'text') {
			const at = Math.max(last.text.lastIndexOf(' '), last.text.lastIndexOf('\n')) + 1;
			if (last.text.length - at <= WORD_CHARS) {
				word = last.text.slice(at);
				last.text = last.text.slice(0, at);
				if (!last.text) parts.pop();
			}
		}
		parts.push({ kind: 'cite', word, notes });
	}
	add(text.slice(from));
	return parts;
}

/** Leaves out the end of an unfinished text that would show as signs until the rest arrives. */
function tidyEnd(text: string): string {
	const tidy = text
		.replace(/\[\d{0,3}$/, '')
		.replace(/(^|\n)[ \t]*(?:-|\d{1,3}\.?)[ \t]*$/, '')
		.replace(/\*{1,2}$/, '');
	const open = tidy.slice(tidy.lastIndexOf('\n') + 1).split('**').length % 2 === 0;
	return open ? `${tidy}**` : tidy;
}

export function parseAnswer(text: string, sources: number, growing = false): Block[] {
	const found: (
		{ kind: 'p'; text: string } | { kind: 'ul' | 'ol'; start: number; items: string[] }
	)[] = [];
	let gap = true;
	for (const line of (growing ? tidyEnd(text) : text).replace(/\r\n?/g, '\n').split('\n')) {
		if (!line.trim()) {
			gap = true;
			continue;
		}
		const last = found.at(-1);
		const number = NUMBER.exec(line);
		const item = number?.[2] ?? BULLET.exec(line)?.[1];
		if (item !== undefined) {
			const kind = number ? 'ol' : 'ul';
			if (last?.kind === kind) last.items.push(item);
			else found.push({ kind, start: Number(number?.[1] ?? 1), items: [item] });
		} else if (last && last.kind !== 'p' && !gap && /^\s/.test(line)) {
			last.items[last.items.length - 1] += ` ${line.trim()}`;
		} else if (last?.kind === 'p' && !gap) last.text += `\n${line.trim()}`;
		else found.push({ kind: 'p', text: line.trim() });
		gap = false;
	}
	return found.map((block) => {
		if (block.kind === 'p') return { kind: 'p', parts: inline(block.text, sources) };
		const items = block.items.map((item) => inline(item, sources));
		return block.kind === 'ul' ? { kind: 'ul', items } : { kind: 'ol', start: block.start, items };
	});
}

const plain = (parts: Inline[]): string =>
	parts
		.map((p) => (p.kind === 'text' ? p.text : p.kind === 'bold' ? plain(p.parts) : p.word))
		.join('');

/** Its paragraphs and list items as plain text, to be read out one by one. */
export const spoken = (blocks: Block[]): string[] =>
	blocks.flatMap((b) => (b.kind === 'p' ? [plain(b.parts)] : b.items.map(plain)));

const WORDS = {
	es: 'el la los las un una de del que qué y en es se por para con no lo su al como más pero cuándo cuál dónde cómo hay está son tu',
	en: 'the a an of to and in is it for on with that this was were are be you your not from at what when where which how have has did do'
};
const COMMON = { es: new Set(WORDS.es.split(' ')), en: new Set(WORDS.en.split(' ')) };

/** The language of a text in one of the two this app speaks, or undefined when it is not clear. */
export function languageOf(text: string): 'es' | 'en' | undefined {
	const words =
		text
			.slice(0, 4000)
			.toLowerCase()
			.match(/\p{L}+/gu) ?? [];
	const es = words.filter((w) => COMMON.es.has(w)).length + (/[¿¡ñ]/.test(text) ? 1 : 0);
	const en = words.filter((w) => COMMON.en.has(w)).length;
	if (Math.max(es, en) < 2 || (es < en * 2 && en < es * 2)) return undefined;
	return es > en ? 'es' : 'en';
}
