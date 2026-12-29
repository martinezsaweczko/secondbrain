import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
	cpSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import * as vault from '../src/vault.ts';

let dir: string;
let home: string;
let copy: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(os.tmpdir(), 'sb-vault-'));
	home = path.join(dir, 'vault');
	copy = path.join(dir, 'copy');
	cpSync(path.resolve(import.meta.dirname, '../seed'), home, { recursive: true });
});
afterEach(async () => {
	await vault.removeCopy(copy);
	rmSync(dir, { recursive: true, force: true });
});

const planned = (file = 'kitchen-floor.md', content = '# Floor\n', folder = 'inbox') => ({
	id: randomUUID(),
	folder,
	file,
	content,
	sha256: vault.sha256(content)
});
const inbox = () => readdirSync(path.join(home, 'inbox')).sort();
const markers = () => readdirSync(path.join(home, vault.MARKERS));
const marker = (id: string, kind: string) => path.join(home, vault.MARKERS, `${id}.${kind}`);

describe('the private copy', () => {
	it('for a question takes no new files anywhere', async () => {
		rmSync(path.join(home, 'inbox'), { recursive: true });
		await vault.snapshot(home, copy, [], { readOnly: true });
		assert.ok(!existsSync(path.join(copy, 'inbox')));
		for (const folder of ['', 'ideas', 'people', 'projects/kitchen']) {
			assert.throws(() => writeFileSync(path.join(copy, folder, 'new.md'), 'x'), {
				code: 'EACCES'
			});
		}
	});

	it('holds the notes, and nothing hidden, linked, blocked or not Markdown', async () => {
		for (const hidden of ['.obsidian', '.claude/skills/x', '.git', '.trash', 'projects/.secret']) {
			mkdirSync(path.join(home, hidden), { recursive: true });
			writeFileSync(path.join(home, hidden, 'hidden.md'), 'hidden');
		}
		writeFileSync(path.join(home, '.mcp.json'), '{}');
		writeFileSync(path.join(home, 'photo.png'), 'x');
		writeFileSync(path.join(dir, 'outside.md'), 'outside');
		symlinkSync(path.join(dir, 'outside.md'), path.join(home, 'ideas/link.md'));
		symlinkSync(dir, path.join(home, 'ideas/up'));
		const { unknownBlocked } = await vault.snapshot(home, copy, [
			'finances',
			'projects/kitchen',
			'typo'
		]);
		assert.equal(unknownBlocked, 1);
		const all = readdirSync(copy, { recursive: true }).map(String).sort();
		assert.deepEqual(all, [
			'CLAUDE.md',
			'Clippings',
			'Clippings/best-tiles.md',
			'ideas',
			'ideas/terrace-plants.md',
			'inbox',
			'inbox/water-the-plants.md',
			'people',
			'people/nuria-ferrandiz.md',
			'projects',
			'templates',
			'templates/person.md',
			'templates/project.md',
			'templates/research.md'
		]);
	});

	it('cannot be changed, except for new files in the folders that take them', async () => {
		await vault.snapshot(home, copy, []);
		assert.throws(() => writeFileSync(path.join(copy, 'templates/new.md'), 'x'), /EACCES/);
		assert.throws(() => writeFileSync(path.join(copy, 'ideas/terrace-plants.md'), 'x'), /EACCES/);
		assert.throws(() => writeFileSync(path.join(copy, 'CLAUDE.md'), 'x'), /EACCES/);
		assert.throws(() => writeFileSync(path.join(copy, 'inbox/water-the-plants.md'), 'x'), /EACCES/);
		writeFileSync(path.join(copy, 'inbox/new.md'), 'x');
		writeFileSync(path.join(copy, 'projects/kitchen/new.md'), 'x');
	});

	it('is not made of a vault that is missing or not downloaded yet', async () => {
		await assert.rejects(vault.snapshot(path.join(dir, 'no'), copy, []), vault.VaultError);
		mkdirSync(path.join(dir, 'empty/inbox'), { recursive: true });
		await assert.rejects(vault.snapshot(path.join(dir, 'empty'), copy, []), vault.VaultError);
	});
});

describe('publishing', () => {
	it('creates the note whole and never replaces one', async () => {
		const note = planned();
		assert.equal(await vault.publish(home, note), 'published');
		assert.equal(readFileSync(path.join(home, 'inbox', note.file), 'utf8'), note.content);
		for (const taken of ['kitchen-floor.md', 'water-the-plants.md']) {
			const before = readFileSync(path.join(home, 'inbox', taken));
			assert.equal(await vault.publish(home, planned(taken, 'other')), 'taken');
			assert.deepEqual(readFileSync(path.join(home, 'inbox', taken)), before);
		}
		writeFileSync(path.join(home, 'inbox/Capital.md'), 'x');
		assert.equal(await vault.publish(home, planned('capital.md')), 'taken');
		assert.deepEqual(
			['a.md', 'a-2.md', 'a-9.md', 'to-2026.md'].map((file) => vault.nextName(file)),
			['a-2.md', 'a-3.md', 'a-10.md', 'to-2026-2.md']
		);
	});

	it('never replaces a note that appears at the same moment', async () => {
		for (let i = 0; i < 30; i++) {
			const pair = [planned(`race-${i}.md`, 'one'), planned(`race-${i}.md`, 'two')];
			const got = await Promise.all(pair.map((note) => vault.publish(home, note)));
			assert.deepEqual([...got].sort(), ['published', 'taken']);
			const kept = readFileSync(path.join(home, `inbox/race-${i}.md`), 'utf8');
			assert.equal(kept, pair[got.indexOf('published')].content);
		}
	});

	it('is one note after a crash at any point', async () => {
		// before the link: a draft alone
		const first = planned('first.md');
		mkdirSync(path.join(home, vault.MARKERS));
		writeFileSync(marker(first.id, 'new'), 'half');
		assert.equal(await vault.publish(home, first), 'published');
		assert.equal(readFileSync(path.join(home, 'inbox/first.md'), 'utf8'), first.content);

		// right after the link
		const second = planned('second.md');
		writeFileSync(marker(second.id, 'new'), second.content);
		linkSync(marker(second.id, 'new'), path.join(home, 'inbox/second.md'));
		assert.equal(await vault.publish(home, second), 'published');

		// published, the database never heard, and meanwhile the person edited, moved or deleted it
		for (const change of [
			(file: string) => writeFileSync(file, 'edited'),
			(file: string) => renameSync(file, path.join(home, 'ideas/moved.md')),
			(file: string) => unlinkSync(file)
		]) {
			const note = planned('third.md');
			await vault.publish(home, note);
			change(path.join(home, 'inbox/third.md'));
			const before = inbox();
			assert.equal(await vault.publish(home, note), 'published');
			assert.deepEqual(inbox(), before);
			rmSync(path.join(home, 'inbox/third.md'), { force: true });
		}
		assert.deepEqual(inbox(), ['first.md', 'second.md', 'water-the-plants.md']);
	});

	it('refuses an inbox or marker folder that leads elsewhere', async () => {
		for (const name of ['inbox', vault.MARKERS]) {
			rmSync(path.join(home, name), { recursive: true, force: true });
			mkdirSync(path.join(dir, 'elsewhere'), { recursive: true });
			symlinkSync(path.join(dir, 'elsewhere'), path.join(home, name));
			await assert.rejects(vault.publish(home, planned()), vault.VaultError);
			await assert.rejects(vault.remove(home, planned()), vault.VaultError);
			assert.deepEqual(readdirSync(path.join(dir, 'elsewhere')), []);
			unlinkSync(path.join(home, name));
		}
	});

	it('sweeps the markers nobody needs', async () => {
		const [kept, done] = [planned('a.md'), planned('b.md')];
		await vault.publish(home, kept);
		await vault.publish(home, done);
		writeFileSync(marker(randomUUID(), 'undo'), 'a note being undone');
		await vault.sweepMarkers(home, async () => new Set([kept.id]));
		assert.equal(markers().length, 3);
		assert.ok(markers().includes('created'), 'the sync still needs it');
		assert.ok(existsSync(marker(kept.id, 'done')));
	});
});

describe('a vault without notes', () => {
	it('is not touched: it says nothing about the real one', async () => {
		const note = planned();
		await vault.publish(home, note);
		const empty = path.join(dir, 'empty');
		mkdirSync(path.join(empty, '.obsidian'), { recursive: true });
		writeFileSync(path.join(empty, '.obsidian/hidden.md'), 'x');
		await assert.rejects(vault.remove(empty, note), vault.VaultError);
		await assert.rejects(vault.publish(empty, planned('b.md')), vault.VaultError);
		assert.deepEqual(readdirSync(empty), ['.obsidian']);
	});

	it('except when the note being undone was the only one', async () => {
		const alone = path.join(dir, 'alone');
		const note = planned();
		mkdirSync(path.join(alone, 'inbox'), { recursive: true });
		mkdirSync(path.join(alone, vault.MARKERS));
		writeFileSync(path.join(alone, vault.MARKERS, `${note.id}.undo`), note.content);
		assert.equal(await vault.remove(alone, note), 'removed');
	});
});

describe('undo', () => {
	it('removes the note only while it is what was created', async () => {
		const note = planned();
		await vault.publish(home, note);
		assert.equal(await vault.remove(home, note), 'removed');
		assert.equal(await vault.remove(home, note), 'missing');
		assert.deepEqual(inbox(), ['water-the-plants.md']);

		const edited = planned('edited.md');
		await vault.publish(home, edited);
		writeFileSync(path.join(home, 'inbox/edited.md'), 'mine now');
		assert.equal(await vault.remove(home, edited), 'changed');
		assert.equal(readFileSync(path.join(home, 'inbox/edited.md'), 'utf8'), 'mine now');
	});

	it('does not follow a link put in its place', async () => {
		const note = planned();
		writeFileSync(path.join(dir, 'outside.md'), note.content);
		symlinkSync(path.join(dir, 'outside.md'), path.join(home, 'inbox', note.file));
		assert.equal(await vault.remove(home, note), 'changed');
		assert.ok(existsSync(path.join(dir, 'outside.md')));
	});

	it('goes on after a crash half way, and puts back an edit it finds there', async () => {
		const note = planned();
		mkdirSync(path.join(home, vault.MARKERS));
		writeFileSync(marker(note.id, 'undo'), note.content);
		assert.equal(await vault.remove(home, note), 'removed');

		writeFileSync(marker(note.id, 'undo'), 'edited at the last moment');
		assert.equal(await vault.remove(home, note), 'changed');
		const back = () => readFileSync(path.join(home, 'inbox', note.file), 'utf8');
		assert.equal(back(), 'edited at the last moment');

		// and with the name in use again, both stay
		writeFileSync(marker(note.id, 'undo'), 'second edit');
		assert.equal(await vault.remove(home, note), 'changed');
		assert.equal(back(), 'edited at the last moment');
		assert.equal(inbox().length, 3);
	});
});

describe('notes in other folders', () => {
	const place = 'projects/kitchen';

	it('are put there, recorded for the sync, and undone', async () => {
		const note = planned('grout.md', '# Grout\n', place);
		assert.equal(await vault.publish(home, note), 'published');
		assert.equal(readFileSync(path.join(home, place, 'grout.md'), 'utf8'), note.content);
		const created = readFileSync(path.join(home, vault.MARKERS, 'created'), 'utf8');
		assert.equal(created, `\n${note.sha256}\n`);
		assert.equal(await vault.remove(home, note), 'removed');
		const undone = readFileSync(path.join(home, vault.MARKERS, 'undone'), 'utf8');
		assert.equal(undone, `\n${note.sha256} ${place}/grout.md\n`);
		assert.deepEqual(readdirSync(path.join(home, place)), ['kitchen-renovation.md']);
		assert.deepEqual(inbox(), ['water-the-plants.md']);
	});

	it('never replace a note, and never make a folder', async () => {
		const taken = planned('kitchen-renovation.md', 'x', place);
		assert.equal(await vault.publish(home, taken), 'taken');
		const blocked = planned('b.md', 'x', 'Projects/kitchen');
		assert.equal(await vault.publish(home, blocked, ['projects']), 'gone');
		const gone = planned('a.md', 'x', 'projects/garden');
		assert.equal(await vault.publish(home, gone), 'gone');
		assert.ok(!existsSync(path.join(home, 'projects/garden')));
		assert.equal(await vault.remove(home, gone), 'missing');
	});

	it('do not follow a link out, and refuse folders that take no notes', async () => {
		symlinkSync(dir, path.join(home, 'projects/up'));
		for (const folder of [
			'projects/up',
			'templates',
			'Templates/x',
			'daily-notes/2026',
			'lost+found',
			'.obsidian',
			'projects/../..',
			'../x',
			'/tmp',
			'',
			'projects//kitchen',
			'cafe\u0301'
		]) {
			await assert.rejects(vault.publish(home, planned('a.md', 'x', folder)), vault.VaultError);
		}
	});

	it('come back to the inbox if edited while undone and their folder is gone', async () => {
		const note = planned('grout.md', '# Grout\n', place);
		await vault.publish(home, note);
		renameSync(path.join(home, place, 'grout.md'), marker(note.id, 'undo'));
		writeFileSync(marker(note.id, 'undo'), 'mine now');
		rmSync(path.join(home, place), { recursive: true });
		assert.equal(await vault.remove(home, note), 'changed');
		assert.equal(readFileSync(path.join(home, 'inbox/grout.md'), 'utf8'), 'mine now');
	});
});

describe('daily notes', () => {
	const OLD = '# 2026-12-26\n\nMy own words.';
	const file = '2026-12-26.md';
	const month = 'daily-notes/2026/2026-12';
	const daily = () => path.join(home, month, file);
	const text = () => readFileSync(daily(), 'utf8');
	const add = (content = '## Call\n\nNuria rang.\n') => planned(file, content, month);
	const lines = (name: string) =>
		readFileSync(path.join(home, vault.MARKERS, name), 'utf8')
			.split('\n')
			.filter(Boolean);
	beforeEach(() => mkdirSync(path.join(home, month), { recursive: true }));

	it('are created when the day has none, and undone whole', async () => {
		const note = add('# 2026-12-26\n\nFirst.\n');
		assert.equal(await vault.publish(home, note), 'published');
		assert.equal(await vault.publish(home, note), 'published');
		assert.equal(text(), note.content);
		assert.equal(await vault.remove(home, note), 'removed');
		assert.ok(!existsSync(daily()));
		// again on that day: the sync can tell that it replaces the one that was undone
		const again = add('# 2026-12-26\n\nSecond.\n');
		await vault.publish(home, again);
		assert.deepEqual(lines('added'), [
			`${again.sha256} ${note.sha256} new:${again.id} ${month}/${file}`
		]);
	});

	it('get text at their end, once, and lose only that text by Undo', async () => {
		writeFileSync(daily(), OLD);
		// written whole, because the day had no note yet when Claude looked
		const first = add('---\ntags: []\n---\n\n# 2026-12-26\n\n## Call\n\nNuria rang.\n');
		const second = add('## Shop\n\nTiles.\n');
		assert.equal(await vault.publish(home, first), 'published');
		const one = text();
		assert.equal(one, `${OLD}\n\n## Call\n\nNuria rang.\n`);
		assert.equal(await vault.publish(home, first), 'published');
		assert.equal(text(), one);
		await vault.publish(home, second);
		assert.ok(lines('created').includes(vault.sha256(one)));
		assert.equal(
			lines('added')[0],
			`${vault.sha256(one)} ${vault.sha256(OLD)} add:${first.id} ${month}/${file}`
		);
		writeFileSync(daily(), `${text()}\nMore of mine.\n`);
		assert.equal(await vault.remove(home, first), 'removed');
		assert.equal(await vault.remove(home, first), 'removed');
		assert.equal(text(), `${OLD}\n\n## Shop\n\nTiles.\n\nMore of mine.\n`);
		assert.ok(!markers().some((name) => name.endsWith('.new')));
	});

	it('keep text that was edited, or is there twice', async () => {
		writeFileSync(daily(), OLD);
		const note = add();
		await vault.publish(home, note);
		const added = text();
		for (const now of [added.replace('rang', 'called'), added + added.slice(OLD.length)]) {
			writeFileSync(daily(), now);
			assert.equal(await vault.remove(home, note), 'changed');
			assert.equal(text(), now);
		}
		unlinkSync(daily());
		assert.equal(await vault.remove(home, note), 'missing');
	});

	it('do not lose an edit that arrives while text is added', async () => {
		writeFileSync(daily(), OLD);
		const working = vault.publish(home, add());
		await new Promise((done) => setTimeout(done, 1000));
		writeFileSync(daily(), `${OLD} And an edit.`);
		await working;
		assert.equal(text(), `${OLD} And an edit.\n\n## Call\n\nNuria rang.\n`);
	});

	it('get the text once after a crash at any point', async () => {
		writeFileSync(daily(), OLD);
		mkdirSync(path.join(home, vault.MARKERS));
		const note = add();
		// all but the last step
		writeFileSync(marker(note.id, 'new'), 'half');
		writeFileSync(
			path.join(home, vault.MARKERS, 'added'),
			`\n${'0'.repeat(64)} ${vault.sha256(OLD)} add:${note.id} ${month}/${file}\n`
		);
		assert.equal(await vault.publish(home, note), 'published');
		assert.equal(text(), `${OLD}\n\n## Call\n\nNuria rang.\n`);
		// all steps, and the person deleted it before the database knew
		writeFileSync(daily(), OLD);
		assert.equal(await vault.publish(home, note), 'published');
		assert.equal(text(), OLD);
	});

	it('are left alone when they are a link, blocked, or not of a day', async () => {
		writeFileSync(path.join(dir, 'outside.md'), 'outside');
		symlinkSync(path.join(dir, 'outside.md'), daily());
		await assert.rejects(vault.publish(home, add()), vault.VaultError);
		assert.equal(readFileSync(path.join(dir, 'outside.md'), 'utf8'), 'outside');
		assert.equal(await vault.publish(home, add(), ['daily-notes']), 'gone');
		assert.equal(await vault.publish(home, add(), ['daily-notes/2026']), 'gone');
		// not of a day, in the old place right in daily-notes/, or in the folder of another month
		for (const [name, folder] of [
			['x.md', month],
			[file, vault.DAILY],
			[file, 'daily-notes/2026'],
			[file, 'daily-notes/2026/2026-11']
		]) {
			await assert.rejects(vault.publish(home, planned(name, 'x', folder)), vault.VaultError);
		}
		rmSync(path.join(home, vault.DAILY), { recursive: true });
		assert.equal(await vault.publish(home, add()), 'gone');
		assert.ok(!existsSync(path.join(home, vault.DAILY)));
	});

	it('make the folder of a month or a year that has no note yet', async () => {
		for (const day of ['2026-11-30', '2027-01-01']) {
			const note = planned(`${day}.md`, `# ${day}\n\nFirst.\n`, vault.dailyFolder(day));
			assert.equal(await vault.publish(home, note), 'published');
			const place = path.join(home, 'daily-notes', day.slice(0, 4), day.slice(0, 7), `${day}.md`);
			assert.equal(readFileSync(place, 'utf8'), note.content);
			assert.equal(await vault.remove(home, note), 'removed');
			assert.ok(!existsSync(place));
		}
		symlinkSync(dir, path.join(home, 'daily-notes/2028'));
		const out = planned('2028-01-01.md', '# x\n\ny\n', 'daily-notes/2028/2028-01');
		await assert.rejects(vault.publish(home, out), vault.VaultError);
		assert.ok(!existsSync(path.join(dir, '2028-01')));
	});
});

describe('folders that are open for changes', () => {
	const open = ['Projects/kitchen', 'holidays'];
	const place = 'projects/kitchen';
	const OLD = '# Plan\n\nMy own words.\n';
	const NEW = '# Plan\n\nMy own words.\n\n## Dates\n\n2027-01-01.\n';
	const plan = () => path.join(home, place, 'plan.md');
	const text = () => readFileSync(plan(), 'utf8');
	const changed = (content = NEW, folder = place) => ({
		...planned('plan.md', content, folder),
		beforeContent: OLD,
		beforeSha256: vault.sha256(OLD)
	});
	const steps = () =>
		readFileSync(path.join(home, vault.MARKERS, 'added'), 'utf8')
			.split('\n')
			.filter(Boolean);
	beforeEach(() => writeFileSync(plan(), OLD));

	it('can be written in the private copy, and are there even when the vault has none', async () => {
		await vault.snapshot(home, copy, [], { editable: open });
		writeFileSync(path.join(copy, place, 'plan.md'), 'new');
		writeFileSync(path.join(copy, 'holidays/new.md'), 'x');
		mkdirSync(path.join(copy, 'holidays/2027'));
		assert.throws(() => writeFileSync(path.join(copy, 'people/nuria-ferrandiz.md'), 'x'), {
			code: 'EACCES'
		});
		assert.ok(!existsSync(path.join(home, 'holidays')));
		assert.equal(text(), OLD);
	});

	it('keep the spelling of the vault, stay closed for a question, and hidden when blocked', async () => {
		mkdirSync(path.join(home, 'Holidays'));
		await vault.snapshot(home, copy, ['projects'], { editable: open });
		assert.ok(existsSync(path.join(copy, 'Holidays')));
		assert.ok(!existsSync(path.join(copy, 'holidays')));
		assert.ok(!existsSync(path.join(copy, 'projects')));
		await vault.removeCopy(copy);
		await vault.snapshot(home, copy, [], { readOnly: true, editable: open });
		assert.ok(!existsSync(path.join(copy, 'holidays')));
		assert.throws(() => writeFileSync(path.join(copy, place, 'plan.md'), 'new'), {
			code: 'EACCES'
		});
	});

	it('get the new text of a note, once, and Undo puts the old one back', async () => {
		const note = changed();
		assert.equal(await vault.change(home, note, open), 'published');
		assert.equal(text(), NEW);
		assert.equal(await vault.change(home, note, open), 'published');
		assert.deepEqual(steps(), [
			`${note.sha256} ${note.beforeSha256} edit:${note.id} ${place}/plan.md`
		]);
		assert.ok(
			readFileSync(path.join(home, vault.MARKERS, 'created'), 'utf8').includes(note.sha256)
		);
		assert.equal(await vault.restore(home, note), 'removed');
		assert.equal(text(), OLD);
		assert.equal(await vault.restore(home, note), 'removed');
		assert.equal(
			steps()[1],
			`${note.beforeSha256} ${note.sha256} unedit:${note.id} ${place}/plan.md`
		);
		assert.ok(!markers().some((name) => name.endsWith('.new')));
	});

	it('leave a note alone that is not what Claude read, is gone, or is elsewhere', async () => {
		writeFileSync(plan(), 'mine now');
		assert.equal(await vault.change(home, changed(), open), 'skipped');
		assert.equal(text(), 'mine now');
		writeFileSync(plan(), OLD);
		assert.equal(await vault.change(home, changed(), []), 'skipped');
		assert.equal(await vault.change(home, changed(), ['projects/kitchen-2']), 'skipped');
		assert.equal(await vault.change(home, changed(), open, ['projects']), 'skipped');
		assert.equal(await vault.change(home, changed(NEW, 'holidays'), open), 'skipped');
		assert.equal(await vault.change(home, { ...changed(), file: '../plan.md' }, open), 'skipped');
		assert.equal(text(), OLD);
		assert.ok(!existsSync(path.join(home, 'holidays')));
		assert.ok(!existsSync(path.join(home, vault.MARKERS, 'added')));
	});

	it('do not follow a link put in the place of a note, and leave a folder there alone', async () => {
		writeFileSync(path.join(dir, 'outside.md'), OLD);
		unlinkSync(plan());
		symlinkSync(path.join(dir, 'outside.md'), plan());
		assert.equal(await vault.change(home, changed(), open), 'skipped');
		assert.equal(await vault.restore(home, changed()), 'missing');
		assert.equal(readFileSync(path.join(dir, 'outside.md'), 'utf8'), OLD);
		unlinkSync(plan());
		mkdirSync(plan());
		assert.equal(await vault.change(home, changed(), open), 'skipped');
	});

	it('leave a note alone whose name Obsidian Sync would write otherwise', async () => {
		const note = { ...changed(), file: 'a\u00a0b.md' };
		writeFileSync(path.join(home, place, note.file), OLD);
		assert.equal(await vault.change(home, note, open), 'skipped');
		assert.equal(readFileSync(path.join(home, place, note.file), 'utf8'), OLD);
	});

	it('are put back by a second Undo, when the first was written down and not done', async () => {
		const note = changed();
		await vault.change(home, note, open);
		// all but the last step, and the markers swept since
		writeFileSync(
			path.join(home, vault.MARKERS, 'added'),
			`\n${note.beforeSha256} ${note.sha256} unedit:${note.id} ${place}/plan.md\n`,
			{ flag: 'a' }
		);
		assert.equal(await vault.restore(home, note), 'removed');
		assert.equal(text(), OLD);
		// done, and the person wrote in it since
		writeFileSync(plan(), 'mine now');
		assert.equal(await vault.restore(home, note), 'changed');
		assert.equal(text(), 'mine now');
	});

	it('get nothing back that is not the text that was kept', async () => {
		const note = changed();
		await vault.change(home, note, open);
		assert.equal(await vault.restore(home, { ...note, beforeContent: 'another text' }), 'changed');
		assert.equal(await vault.restore(home, { ...note, beforeContent: null }), 'changed');
		assert.equal(text(), NEW);
	});

	it('use the folder that is there when one is asked for in another case', async () => {
		mkdirSync(path.join(home, 'holidays/Trips'), { recursive: true });
		const trip = planned('a.md', '# A\n', 'holidays/trips/2027');
		assert.equal(await vault.publish(home, trip, [], open), 'published');
		assert.deepEqual(readdirSync(path.join(home, 'holidays')), ['Trips']);
		assert.ok(existsSync(path.join(home, 'holidays/Trips/2027/a.md')));
	});

	it('keep a note that was changed again, and say when it is gone', async () => {
		const note = changed();
		await vault.change(home, note, open);
		writeFileSync(plan(), `${NEW}\nAnd more of mine.\n`);
		assert.equal(await vault.restore(home, note), 'changed');
		assert.equal(text(), `${NEW}\nAnd more of mine.\n`);
		unlinkSync(plan());
		assert.equal(await vault.restore(home, note), 'missing');
	});

	it('take a note in a folder that is not there yet, and no other folder does', async () => {
		const trip = planned('2027-01-01-maldives.md', '# Maldives\n', 'holidays/2027');
		assert.equal(await vault.publish(home, trip, [], []), 'gone');
		assert.ok(!existsSync(path.join(home, 'holidays')));
		assert.equal(await vault.publish(home, trip, [], open), 'published');
		assert.equal(
			readFileSync(path.join(home, 'holidays/2027/2027-01-01-maldives.md'), 'utf8'),
			trip.content
		);
		assert.equal(await vault.remove(home, trip), 'removed');
		symlinkSync(dir, path.join(home, 'holidays/2028'));
		const out = planned('a.md', 'x', 'holidays/2028/winter');
		await assert.rejects(vault.publish(home, out, [], open), vault.VaultError);
		assert.ok(!existsSync(path.join(dir, 'winter')));
	});
});
