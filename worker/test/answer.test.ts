import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerIn, excerptOf, finder, format, growing, notFound, sourceOf } from '../src/answer.ts';

const find = finder(
	['people/ana.md', 'a/plan.md', 'b/plan.md', 'Diario/Año Nuevo.md', 'top.md'],
	'/run/vault'
);
const shown = (markdown: string) => format(markdown, find).text;

describe('citations', () => {
	it('become numbers in the order of first use', () => {
		const { text, sources } = format(
			'Uno [[top.md]] y dos [[people/ana.md]]. Tres [[top.md]] [[b/plan.md]].',
			find
		);
		assert.equal(text, 'Uno [1] y dos [2]. Tres [1] [3].');
		assert.deepEqual(sources, ['top.md', 'people/ana.md', 'b/plan.md']);
	});

	it('are understood however the note is written, if it is clear which', () => {
		for (const target of [
			'people/ana',
			'People/Ana.md',
			'/people/ana.md',
			'./people/ana.md',
			'/run/vault/people/ana.md',
			'ana',
			'people/ana.md#Phone',
			' people/ana.md '
		]) {
			assert.equal(shown(`x [[${target}]]`), 'x [1]', target);
		}
		assert.equal(shown(`x [[${'Diario/Año Nuevo.md'.normalize('NFD')}]]`), 'x [1]');
		assert.equal(shown('Ask [[people/ana.md|Ana]].'), 'Ask Ana [1].');
	});

	it('of anything else are dropped, and leave no gap', () => {
		for (const target of [
			'plan',
			'c/plan.md',
			'../people/ana.md',
			'/etc/passwd',
			'other/ana.md',
			'a/b/people/ana.md'
		]) {
			const { text, sources } = format(`x [[${target}]] y [[top.md]].`, find);
			assert.deepEqual([text, sources], ['x y [1].', ['top.md']], target);
		}
		assert.equal(shown('Ask [[nobody|Bea]].'), 'Ask Bea.');
	});

	it('cannot be made up as numbers', () => {
		for (const forged of [
			'x [1]',
			'x [7]',
			'x \\[1\\]',
			'x [[1]]',
			'x [[1]1]',
			'x [<b></b>1]',
			'x [1, 2]',
			'x [^1]',
			'x [`1`]',
			'x \uE0000\uE001',
			'x [1](https://evil.example)'
		]) {
			assert.doesNotMatch(shown(forged), /\[|\uE000/, forged);
		}
		assert.equal(shown('In [2024] it rained'), 'In 2024 it rained');
		assert.equal(
			shown('x [[[top.md]]] [[top.md]](https://evil.example)'),
			'x [1] (https://evil.example)'
		);
	});
});

describe('the format', () => {
	for (const [name, from, to] of [
		[
			'paragraphs, lists and bold',
			'Hi **you**\n\n- a\n- b\n\n1. c\n2. d',
			'Hi **you**\n\n- a\n- b\n\n1. c\n2. d'
		],
		['headings', '## Plan ##\ntext', 'Plan ##\ntext'],
		['other lists', '* a\n+ b\n  - c\n3) d\n- [x] e', '- a\n- b\n- c\n3. d\n- e'],
		['links', '[site](https://x.example) <https://y.example>', 'site https://y.example'],
		['images', 'a ![x](https://evil.example/?q=1) b ![y][z]', 'a b'],
		['definitions', '[t][r]\n\n[r]: https://evil.example', 't'],
		['HTML', '<b>a</b> <img src=x onerror=y>b <!-- c --> <<i>script>', 'a b'],
		['hidden HTML', '\\<img src=x\\>a', 'a'],
		['code', '```js\nlet a\n```\n`b`', 'let a\nb'],
		['tables', '| a | b |\n|---|---|\n| 1 | 2 |', '- a, b\n- 1, 2'],
		['quotes and rules', '> > a\n\n---\n\nb', 'a\n\nb'],
		['other emphasis', '*a* _b_ __c__ ***d*** ~~e~~ ==f==', 'a b **c** **d** e f'],
		['bold without an end', '**a** and **b', '**a** and b'],
		[
			'ordinary signs',
			'5 * 3 < 20, snake_case_name, -5 °C, 3 > 2',
			'5 * 3 < 20, snake_case_name, -5 °C, 3 > 2'
		]
	]) {
		it(`allows or cleans ${name}`, () => assert.equal(shown(from), to));
	}

	it('is quick whatever the text', () => {
		const started = Date.now();
		for (const piece of ['[', '[[', '<', '<a', '**', '*a', '_a', '[1', '](', '|', '`', '\\', '!['])
			growing(`<answer>${piece.repeat(8000 / piece.length)}`, find);
		assert.ok(Date.now() - started < 3000);
	});

	it('is quick for notes made of one long odd line', () => {
		const started = Date.now();
		for (const piece of ['[', '<', '[[', '[](', '[[a|', '==a ', ' ', '\n', 'a. ', '- ']) {
			const note = `# T\n${piece.repeat(300_000 / piece.length)}x`;
			assert.equal(sourceOf('a.md', note, 'word [1]', 1).title, 'T');
		}
		format('\n'.repeat(20_000), find);
		assert.ok(Date.now() - started < 5000);
	});

	it('shows an excerpt without its emphasis', () => {
		const { excerpt } = sourceOf('a.md', 'The boat *Garza* is 3 * 4 m', 'the boat [1]', 1);
		assert.equal(excerpt, 'The boat Garza is 3 * 4 m');
	});

	it('finds the words in the middle of a very long paragraph', () => {
		const note = `# T\n${'relleno sin nada. '.repeat(400)}La llave la tiene Marta. ${'Otra cosa. '.repeat(400)}`;
		assert.match(sourceOf('a.md', note, 'Marta tiene la llave [1]', 1).excerpt, /Marta/);
	});

	it('leaves no number, tag or link that only its markup kept apart', () => {
		for (const forged of ['[==1==]', '[~~7~~]', '[*1*]', '[()1]', '[_2_]', '[****1]']) {
			assert.equal(format(`x ${forged} [[people/ana.md]]`, find).text, 'x [1]');
		}
		assert.doesNotMatch(
			format('<==script>a</==script> [a]==(http://e.example)', find).text,
			/[<>(]/
		);
	});
});

describe('while it is written', () => {
	const message =
		'Let me look.\n<answer>\nViene el **martes** [[people/ana.md]] y [[top.md]].\n\n- uno [x](https://e.example)\n- dos\n\n| a | b |\n|---|---|\n</answer> Hope this helps.';

	it('shows whole pieces of the answer only', () => {
		const seen = new Set<string>();
		for (let i = 0; i <= message.length; i++) seen.add(growing(message.slice(0, i), find));
		for (const text of seen) {
			assert.doesNotMatch(text, /look|hope|answer|[<>|`]|https|\.md/i, text);
			assert.equal((text.match(/\*\*/g) ?? []).length % 2, 0, text);
			assert.equal(text.replace(/\[[12]\]/g, '').match(/[[\]]/), null, text);
		}
		assert.equal([...seen].at(-1), format(answerIn(message)!.text, find).text);
		assert.ok(seen.size > 20);
	});

	it('shows nothing before the answer starts', () => {
		for (const text of ['', 'I will search.', '<ans', '{"answer": "x"}']) {
			assert.equal(growing(text, find), '');
		}
	});

	it('keeps "not found" short and without sources', () => {
		const text = `Nada sobre **esto** [[top.md]].\n\n- más ${'palabra '.repeat(100)}`;
		assert.ok(notFound(text).startsWith('Nada sobre esto. más palabra'));
		assert.ok(notFound(text).length <= 401);
	});
});

describe('a source', () => {
	const note = `---
date: 2026-03-14
tags:
  - person
birthday: 1988-04-02
---

# **Ana** López

Works at the harbour. Her sister lives in Vigo. She prefers calls after six.

- Phone: **555 0101**, ask for [[people/ana|Ana]]

## 🔗 Related

- [[top]]
`;
	it('has title, date and the words the claim rests on', () => {
		const answer = 'Su teléfono es el 555 0101 [1]. Su hermana vive en Vigo [2].';
		assert.deepEqual(sourceOf('people/ana.md', note, answer, 1), {
			folder: 'people',
			file: 'ana.md',
			title: 'Ana López',
			date: '2026-03-14',
			excerpt: 'Phone: 555 0101, ask for Ana'
		});
		assert.match(sourceOf('people/ana.md', note, answer, 2).excerpt, /Her sister lives in Vigo\./);
		assert.match(excerptOf(note, ['Nació el 02/04 de 1988']), /^birthday: 1988-04-02$/);
		assert.match(excerptOf(note, ['nothing alike']), /^Works at the harbour\./);
	});

	it('has the words of its first claim, and never a heading', () => {
		const answer = 'Vive en Vigo la hermana [1]. Su teléfono es el 555 0101 [1].';
		assert.match(sourceOf('people/ana.md', note, answer, 1).excerpt, /Vigo/);
		const day = '# 2026-12-24\n\nPainted the hull.\n\n## Notes for 24\n';
		assert.equal(excerptOf(day, ['El 24 de diciembre se pintó']), 'Painted the hull.');
	});

	it('has the date of a daily note, and none that is not one', () => {
		const date = (name: string, content = 'x') => sourceOf(name, content, '', 1).date;
		assert.equal(date('daily-notes/2026-12-24.md'), '2026-12-24');
		assert.equal(date('daily-notes/2026-13-44.md'), null);
		assert.equal(date('ideas/plan.md'), null);
		assert.equal(date('a.md', '---\ndate: "[[2026-01-02]]"\n---\n'), '2026-01-02');
		assert.equal(date('a.md', '---\ndate: soon\n---\n'), null);
		assert.equal(date('a.md', '---\ndate: 2026-01-02T10:00\n---\n'), '2026-01-02');
	});

	it('has an excerpt that is short, and in the note', () => {
		const long = `${'Una frase larga sobre el suelo de la cocina '.repeat(20)}azulejo final`;
		const text = excerptOf(long, ['azulejo']);
		assert.ok(text.length > 100 && text.length <= 200);
		assert.ok(long.includes(text));
		assert.deepEqual(sourceOf('a/empty.md', '', '', 1), {
			folder: 'a',
			file: 'empty.md',
			title: 'empty',
			date: null,
			excerpt: 'empty'
		});
	});
});
