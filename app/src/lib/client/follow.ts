/** Asks how a question stands, again and again, until told to stop. */
import type { QuestionView } from '#lib/server/questions/view.ts';

export const EVERY_MS = 700;
/** While nobody is looking, or the server cannot be reached. */
export const SLOW_MS = 5000;

interface Listener {
	show: (question: QuestionView) => void;
	/** Deleted meanwhile. */
	gone: () => void;
	/** Signed out, or no longer allowed in. */
	out: () => void;
}

/** A look that fails changes nothing on the screen. Returns how to stop. */
export function follow(url: string, { show, gone, out }: Listener): () => void {
	const stop = new AbortController();
	let timer: ReturnType<typeof setTimeout>;
	let looking = false;
	let failed = 0;

	const next = () => {
		const hidden = document.visibilityState === 'hidden';
		timer = setTimeout(look, hidden ? SLOW_MS : Math.min(EVERY_MS * 2 ** failed, SLOW_MS));
	};
	async function look() {
		if (looking) return;
		clearTimeout(timer);
		looking = true;
		try {
			const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]);
			const response = await fetch(url, { signal });
			// the sign-in page answers a request that is no longer signed in
			const end =
				response.redirected || response.status === 401 || response.status === 403
					? out
					: response.status === 404
						? gone
						: null;
			if (end && !stop.signal.aborted) {
				stop.abort();
				return end();
			}
			if (!response.ok) throw new Error('not now');
			const question = (await response.json()) as QuestionView;
			failed = 0;
			if (!stop.signal.aborted) show(question);
		} catch {
			failed++;
		} finally {
			looking = false;
			if (!stop.signal.aborted) next();
		}
	}

	const onsight = () => {
		if (document.visibilityState === 'visible') void look();
	};
	document.addEventListener('visibilitychange', onsight, { signal: stop.signal });
	stop.signal.addEventListener('abort', () => clearTimeout(timer));
	next();
	return () => stop.abort();
}
