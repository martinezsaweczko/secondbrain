/** A question as its page receives it: dates as text, and no paths or lease details. */
import type { QuestionRow, RecordingRow, Source } from '../db/schema.ts';
import { obsidianLink } from '../notes/view.ts';
import type { get } from './repo.ts';

/** A worker looks every half second: after this long, none is there. */
const UNANSWERED_MS = 30_000;
/** The transcriber can be busy with a long recording for a while. */
const UNHEARD_MS = 60_000;

const since = (date: Date) => Math.max(0, Math.floor((Date.now() - +date) / 1000));

/** How long nobody has held it, or was to wait with it. */
const quietFor = (row: { updatedAt: Date; leaseUntil: Date | null }) =>
	Date.now() - Math.max(+row.updatedAt, +(row.leaseUntil ?? 0));

function sourcesOf(json: string | null, vaultName: string | null) {
	let sources: Source[];
	try {
		sources = json ? (JSON.parse(json) as Source[]) : [];
	} catch {
		sources = [];
	}
	return sources.map(({ folder, file, title, date, excerpt }) => ({
		folder,
		title,
		date,
		excerpt,
		href: vaultName ? obsidianLink(vaultName, folder, file) : null
	}));
}

const fromRecording = (row: RecordingRow) => ({
	id: row.id,
	state: row.state === 'uploaded' || row.state === 'transcribing' ? row.state : ('failed' as const),
	/** Null while it is still a recording. */
	text: null,
	seconds: row.seconds,
	levels: row.levels ?? '',
	hasAudio: row.audioFile !== null,
	errorCode: row.errorCode,
	/** Seconds in this state, so that the page need not trust the phone's clock. */
	busyFor: since((row.state === 'transcribing' && row.startedAt) || row.updatedAt),
	retried: false,
	unanswered: row.state === 'uploaded' && quietFor(row) > UNHEARD_MS,
	answer: '',
	found: null,
	sources: [],
	answeredAt: null
});

const fromQuestion = (row: QuestionRow, vaultName: string | null) => ({
	id: row.id,
	state: row.state,
	text: row.text,
	seconds: 0,
	levels: '',
	hasAudio: false,
	errorCode: row.errorCode,
	busyFor: since((row.state === 'answering' && row.startedAt) || row.updatedAt),
	/** The first try failed, and this is the second. Its clock starts anew. */
	retried: row.state === 'answering' && row.attempts > 1,
	/** Nobody took it, or who took it is gone and nobody took over. */
	unanswered:
		(row.state === 'queued' || row.state === 'answering') && quietFor(row) > UNANSWERED_MS,
	answer: row.answer ?? '',
	found: row.found,
	sources: sourcesOf(row.sources, vaultName),
	answeredAt: row.answeredAt?.toISOString() ?? null
});

export const questionView = (
	row: NonNullable<Awaited<ReturnType<typeof get>>>,
	vaultName: string | null
) => ('question' in row ? fromQuestion(row.question, vaultName) : fromRecording(row.recording));

export type QuestionView = ReturnType<typeof questionView>;
