import { describe, expect, it } from 'vitest';
import { draftOf, dropDraft, keepDraft, unsavedCorrections } from './drafts.ts';

describe('unsaved corrections', () => {
	it('counts changed transcripts until they are saved or typed back', () => {
		expect(unsavedCorrections()).toBe(0);
		keepDraft('a', 'one\ntwo!', 'one\r\ntwo', 1);
		keepDraft('b', 'other', 'text', 2);
		expect(unsavedCorrections()).toBe(2);
		expect(draftOf('a')).toEqual({ text: 'one\ntwo!', version: 1 });
		keepDraft('a', 'one\ntwo', 'one\r\ntwo', 1);
		dropDraft('b');
		expect(unsavedCorrections()).toBe(0);
	});
});
