import { describe, expect, it } from 'vitest';
import { FolderError, MAX_EDITABLE, mayEdit, parseEditable } from './folders.ts';

const code = (text: string) => {
	try {
		parseEditable(text);
	} catch (err) {
		if (err instanceof FolderError) return err.code;
		throw err;
	}
	return null;
};

describe('the list of folders', () => {
	it('takes lines and commas, and keeps the spelling', () => {
		expect(parseEditable(' Holidays/ \r\nprojects/My kitchen//,, ideas\n\n')).toEqual([
			'Holidays',
			'projects/My kitchen',
			'ideas'
		]);
		expect(parseEditable('  \n , ')).toEqual([]);
	});

	it('writes accents and spaces one way, and drops repeats', () => {
		const decomposed = 'Cafe\u0301\u00a0notes\u202fold';
		expect(parseEditable(`${decomposed}\nCAFÉ notes old\ncafé notes old/`)).toEqual([
			'Café notes old'
		]);
	});

	it.each([
		'/holidays',
		'/',
		'a//b',
		'.',
		'..',
		'a/../b',
		'./a',
		'.obsidian',
		'a/.trash',
		'a\\b',
		'a\u0007b',
		'a\tb'
	])('refuses %j as a path', (text) => {
		expect(code(text)).toBe('path');
	});

	it('refuses reserved folders at the top only', () => {
		for (const text of ['templates', 'Daily-Notes/2026', 'LOST+FOUND/']) {
			expect(code(text)).toBe('reserved');
		}
		expect(parseEditable('projects/templates')).toEqual(['projects/templates']);
		expect(parseEditable('templates-old')).toEqual(['templates-old']);
	});

	it('has a limit on how many and how long', () => {
		const many = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`).join('\n');
		expect(parseEditable(many(MAX_EDITABLE))).toHaveLength(MAX_EDITABLE);
		expect(parseEditable(`${many(MAX_EDITABLE)}\nF0`)).toHaveLength(MAX_EDITABLE);
		expect(code(many(MAX_EDITABLE + 1))).toBe('many');
		expect(code('x'.repeat(200))).toBeNull();
		expect(code('x'.repeat(201))).toBe('long');
	});
});

describe('whether a note may be changed', () => {
	it('covers a listed folder and what is inside it, in any case', () => {
		const editable = ['Holidays', 'projects/Café'];
		for (const folder of ['holidays', 'HOLIDAYS/2027', 'projects/cafe\u0301/floor']) {
			expect(mayEdit(editable, folder)).toBe(true);
		}
		for (const folder of ['', 'holidays-old', 'projects', 'archive/holidays']) {
			expect(mayEdit(editable, folder)).toBe(false);
		}
		expect(mayEdit([], 'holidays')).toBe(false);
	});
});
