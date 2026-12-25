import { describe, expect, it } from 'vitest';
import { draftOf, dropDraft, keepDraft, unsavedCorrections } from './drafts.ts';

describe('unsaved corrections', () => {
	it('counts changed transcripts until they are saved or typed back', () => {
		expect(unsavedCorrections()).toBe(0);
		keepDraft('a', 'one\ntwo!', 'one\r\ntwo');
		keepDraft('b', 'other', 'text');
		expect(unsavedCorrections()).toBe(2);
		expect(draftOf('a')).toBe('one\ntwo!');
		keepDraft('a', 'one\ntwo', 'one\r\ntwo');
		dropDraft('b');
		expect(unsavedCorrections()).toBe(0);
	});
});
