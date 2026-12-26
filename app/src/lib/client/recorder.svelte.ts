/** The microphone: one recording at a time, written to the device in pieces as it goes. */
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { DEFAULT_MAX_MINUTES, lengthLimit, STOP_AT_BYTES } from '#lib/recording.ts';
import type { Purpose } from '#lib/server/db/schema.ts';
import { strings } from '#lib/strings.ts';
import { putPiece, putTake, removeTake, type Take } from './device.ts';
import { addTake, lockName, say, upload } from './takes.svelte.ts';

/** Safari records MP4/AAC; the others WebM/Opus. The first one supported is used. */
const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
/** Stop sits where Record was: a double tap must not end what it began. */
const ARM_MS = 600;

export type Problem = 'denied' | 'no-microphone' | 'unsupported';

export const recorder = $state({
	phase: 'idle' as 'idle' | 'starting' | 'recording' | 'paused',
	/** Of what is being recorded. */
	purpose: 'note' as Purpose,
	seconds: 0,
	levels: '',
	/** The server's MAX_AUDIO_MINUTES; the recording stops just before it. */
	maxMinutes: DEFAULT_MAX_MINUTES,
	/** Near that length. */
	soon: false,
	/**
	 * What takes the place of the open recording or the question form: a failure, a take that was
	 * cut short, or a question on its way to the server. Only the screens of its purpose show it.
	 */
	screen: null as
		| null
		| (
				| { kind: Problem; purpose: Purpose }
				| { kind: 'interrupted' | 'sending'; id: string; purpose: Purpose }
		  ),
	/** True when the device would not store the audio: closing the page would lose it. */
	unsaved: false
});

interface Session {
	take: Take;
	media: MediaRecorder;
	stream: MediaStream;
	audio: AudioContext;
	pieces: Blob[];
	bytes: number;
	writes: Promise<unknown>;
	timer: ReturnType<typeof setInterval>;
	/** Time recorded before the last resume, and when that was. */
	before: number;
	since: number;
	armed: number;
	ending: boolean;
	release: () => void;
	stop: AbortController;
}

let session: Session | null = null;

const elapsed = (s: Session) =>
	s.before + (recorder.phase === 'recording' ? (performance.now() - s.since) / 1000 : 0);

const homeOf = (purpose: Purpose) =>
	purpose === 'question' ? resolve('/ask') : resolve('/(save)');

async function fail(kind: Problem) {
	const { purpose } = recorder;
	recorder.phase = 'idle';
	await goto(homeOf(purpose));
	recorder.screen = { kind, purpose };
}

/** Sends a spoken question and opens its page, unless the person has gone elsewhere meanwhile. */
export async function askTake(id: string) {
	recorder.screen = { kind: 'sending', id, purpose: 'question' };
	await goto(resolve('/ask'));
	const question = await upload(id);
	// not sent: that screen says why, or the list of what is only here does
	if (!question) return;
	const { screen } = recorder;
	const waiting =
		screen?.kind === 'sending' && screen.id === id && page.url.pathname === resolve('/ask');
	if (waiting) await goto(resolve('/ask/[id]', { id: question }));
	else say(strings.ask.sent);
	if (recorder.screen === screen && screen?.kind === 'sending') recorder.screen = null;
}

/** Call straight from the tap: iPhones only allow audio that a tap started. */
export async function start(userId: number, purpose: Purpose) {
	if (recorder.phase !== 'idle') return;
	recorder.phase = 'starting';
	recorder.purpose = purpose;
	recorder.screen = null;

	if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return fail('unsupported');
	const audio = new AudioContext();
	let stream: MediaStream;
	try {
		stream = await navigator.mediaDevices.getUserMedia({ audio: true });
	} catch (err) {
		void audio.close();
		const name = (err as DOMException).name;
		return fail(
			name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'no-microphone'
		);
	}

	let media: MediaRecorder;
	const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
	try {
		media = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 });
	} catch {
		stream.getTracks().forEach((track) => track.stop());
		void audio.close();
		return fail('unsupported');
	}

	void audio.resume();
	const analyser = audio.createAnalyser();
	analyser.fftSize = 2048;
	audio.createMediaStreamSource(stream).connect(analyser);
	const samples = new Float32Array(analyser.fftSize);

	const take: Take = {
		id: crypto.randomUUID(),
		userId,
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- only its text is kept
		recordedAt: new Date().toISOString(),
		mime: media.mimeType || mimeType || 'audio/webm',
		seconds: 0,
		levels: '',
		state: 'recording',
		purpose,
		// so that "yesterday" is this person's yesterday
		timezone: purpose === 'question' ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined
	};
	// held while this tab records: other tabs leave the take alone
	let release = () => {};
	void navigator.locks?.request(
		lockName('take', take.id),
		() => new Promise<void>((done) => (release = done))
	);

	const now = performance.now();
	const s: Session = {
		take,
		media,
		stream,
		audio,
		pieces: [],
		bytes: 0,
		writes: Promise.resolve(),
		timer: setInterval(() => sample(s, analyser, samples), 100),
		before: 0,
		since: now,
		armed: now + ARM_MS,
		ending: false,
		release: () => release(),
		stop: new AbortController()
	};
	session = s;
	recorder.seconds = 0;
	recorder.levels = '';
	recorder.soon = false;
	recorder.unsaved = false;
	store(s, () => putTake({ ...s.take }));

	media.ondataavailable = (event) => {
		if (!event.data.size) return;
		const seq = s.pieces.push(event.data) - 1;
		s.bytes += event.data.size;
		s.take.seconds = elapsed(s);
		s.take.levels = recorder.levels;
		const snapshot = { ...s.take };
		store(s, async () => {
			await putPiece({ take: s.take.id, seq, data: await event.data.arrayBuffer() });
			await putTake(snapshot);
		});
		if (s.bytes >= STOP_AT_BYTES) void finish('full');
		// also here: a background tab's timer is slowed, its pieces still arrive
		else keepWithin(s.take.seconds);
	};
	media.onerror = () => void finish('interrupted');
	media.start(1000);
	recorder.phase = 'recording';
	watch(s);
	void navigator.storage?.persist?.().catch(() => {});
}

/** Writes to the device one after another; a refusal is remembered, not fatal. */
function store(s: Session, write: () => Promise<unknown>) {
	s.writes = s.writes.then(write).catch(() => (recorder.unsaved = true));
}

function sample(s: Session, analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>) {
	if (recorder.phase !== 'recording') return;
	const seconds = elapsed(s);
	recorder.seconds = seconds;
	analyser.getFloatTimeDomainData(samples);
	const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
	const digit = String(Math.min(9, Math.floor(rms * 45)));
	// by the clock, not by the ticks: a background tab is slowed to one a second
	const due = Math.floor(seconds * 10);
	if (due > recorder.levels.length) recorder.levels += digit.repeat(due - recorder.levels.length);
	keepWithin(seconds);
}

function keepWithin(seconds: number) {
	const limit = lengthLimit(seconds, recorder.maxMinutes);
	recorder.soon = limit === 'soon';
	if (limit === 'stop') void finish('full');
}

/** What ends a recording without the person asking, and keeps the screen on. */
function watch(s: Session) {
	const { signal } = s.stop;
	const cut = () => void finish('interrupted');
	const [track] = s.stream.getAudioTracks();
	track.addEventListener('ended', cut, { signal });
	let muted: ReturnType<typeof setTimeout>;
	track.addEventListener('mute', () => (muted = setTimeout(cut, 2000)), { signal });
	track.addEventListener('unmute', () => clearTimeout(muted), { signal });
	signal.addEventListener('abort', () => clearTimeout(muted));

	let wake: WakeLockSentinel | undefined;
	const stayOn = async () => {
		wake = await navigator.wakeLock?.request('screen').catch(() => undefined);
		if (signal.aborted) void wake?.release();
	};
	signal.addEventListener('abort', () => void wake?.release().catch(() => {}));
	void stayOn();

	document.addEventListener(
		'visibilitychange',
		() => {
			// a phone stops the microphone behind our back; a desktop tab keeps recording
			if (document.visibilityState === 'hidden') {
				if (matchMedia('(pointer: coarse)').matches) cut();
			} else void stayOn();
		},
		{ signal }
	);
}

export function pause() {
	const s = session;
	if (!s || recorder.phase !== 'recording') return;
	s.before = elapsed(s);
	recorder.phase = 'paused';
	s.media.pause();
}

export function resume() {
	const s = session;
	if (!s || recorder.phase !== 'paused') return;
	s.since = performance.now();
	recorder.phase = 'recording';
	s.media.resume();
}

/** The Stop button. */
export function stop() {
	if (session && performance.now() >= session.armed) void finish('user');
}

export const cancel = () => void finish('cancel');

async function finish(why: 'user' | 'interrupted' | 'full' | 'cancel') {
	const s = session;
	if (!s || s.ending) return;
	s.ending = true;
	s.take.seconds = elapsed(s);
	s.take.levels = recorder.levels;
	s.take.state = why === 'interrupted' ? 'interrupted' : 'ready';
	// written first: a phone may freeze the page before the last piece arrives
	if (why !== 'cancel') store(s, () => putTake({ ...s.take }));
	s.stop.abort();
	clearInterval(s.timer);

	if (s.media.state !== 'inactive') {
		await new Promise<void>((done) => {
			s.media.onstop = () => done();
			setTimeout(done, 2000);
			s.media.stop();
		});
	}
	s.stream.getTracks().forEach((track) => track.stop());
	void s.audio.close().catch(() => {});
	await s.writes;

	const keep = why !== 'cancel' && s.bytes > 0 && s.take.seconds >= 0.5;
	if (keep) await addTake(s.take, new Blob(s.pieces, { type: s.take.mime }));
	else await removeTake(s.take.id).catch(() => {});
	s.release();
	session = null;

	// the recorder goes first: the new screen's heading must be the one that gets the focus
	recorder.phase = 'idle';
	const purpose = s.take.purpose!;
	if (keep && why !== 'interrupted' && purpose === 'question') {
		if (why === 'full') say(strings.recording.question.full);
		return askTake(s.take.id);
	}
	await goto(homeOf(purpose));
	if (!keep) {
		if (why !== 'cancel') say(strings.recording.nothing);
		return;
	}
	if (why === 'interrupted') recorder.screen = { kind: 'interrupted', id: s.take.id, purpose };
	else {
		const full = why === 'full';
		if (full) say(strings.recording.note.full);
		// again afterwards: "Uploaded." would otherwise be all that is left of why it stopped
		void upload(s.take.id).then(() => full && say(strings.recording.note.full));
	}
}
