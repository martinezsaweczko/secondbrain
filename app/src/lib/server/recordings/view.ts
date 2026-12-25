/** Rows as the pages receive them: dates as text, and no paths or lease details. */
import type { RecordingRow } from '../db/schema.ts';
import type { NotesView } from '../notes/view.ts';
import type { list } from './repo.ts';

export const item = (row: Awaited<ReturnType<typeof list>>[number], owner: boolean) => ({
	...row,
	// a job left from when this person had the vault: nobody will finish it
	notesState:
		owner || row.notesState === 'done' || row.notesState === 'undone' ? row.notesState : null,
	recordedAt: row.recordedAt.toISOString(),
	approvedAt: row.approvedAt?.toISOString() ?? null
});

export const detail = (row: RecordingRow, notes: NotesView) => ({
	notes,
	id: row.id,
	state: row.state as Exclude<RecordingRow['state'], 'discarded'>,
	seconds: row.seconds,
	recordedAt: row.recordedAt.toISOString(),
	/** How long ago the transcriber took it, so the page need not trust the phone's clock. */
	busyFor: row.startedAt ? Math.max(0, Math.round((Date.now() - +row.startedAt) / 1000)) : 0,
	errorCode: row.errorCode,
	transcript: row.transcript ?? '',
	language: row.language,
	levels: row.levels ?? '',
	hasAudio: row.audioFile !== null && row.state !== 'approved'
});

export type Item = ReturnType<typeof item>;
export type Detail = ReturnType<typeof detail>;
