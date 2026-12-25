import { describe, expect, it } from 'vitest';
import { sanitizeNext } from './next.ts';

describe('sanitizeNext', () => {
	it.each([
		['/settings?x=1#top', '/settings?x=1#top'],
		[null, '/'],
		['', '/'],
		['https://evil.example/', '/'],
		['//evil.example/', '/'],
		['/\\evil.example', '/'],
		['\\\\evil.example', '/'],
		['javascript:alert(1)', '/'],
		['/login?next=/x', '/'],
		['/%0d%0aSet-Cookie:x', '/%0d%0aSet-Cookie:x'],
		['/\nx', '/'],
		['settings', '/']
	])('%s -> %s', (raw, expected) => {
		expect(sanitizeNext(raw)).toBe(expected);
	});

	it.each([
		'/..//evil.com',
		'/./..//evil.com',
		'/%2e%2e//evil.com',
		'/%2E%2E//evil.com/x?y=1',
		'/..\\evil.com',
		'//evil.com',
		'https://evil.com',
		'/\\evil.com',
		'/%09/evil.com',
		'/%0a/evil.com',
		'/..%09//evil.com',
		'/../%2fevil.com',
		'/a/../..//evil.com'
	])('keeps %s on this site', (raw) => {
		const result = sanitizeNext(raw);
		expect(result.startsWith('/')).toBe(true);
		expect(result.startsWith('//')).toBe(false);
		expect(result.startsWith('/\\')).toBe(false);
		expect(new URL(result, 'http://local.invalid').origin).toBe('http://local.invalid');
	});
});

describe('sanitizeNext length', () => {
	it('is limited after normalising, so that headers stay small', () => {
		expect(sanitizeNext(`/${'a'.repeat(511)}`)).toHaveLength(512);
		expect(sanitizeNext(`/${'a'.repeat(512)}`)).toBe('/');
		expect(sanitizeNext(`/${'\u00e9'.repeat(100)}`)).toBe('/'); // 101 characters, 601 encoded
	});
});
