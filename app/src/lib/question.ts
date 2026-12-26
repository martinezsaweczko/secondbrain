/** What the screen shows of a question, from how it stands. */
import type { QuestionView } from '#lib/server/questions/view.ts';

export type Stage = 'hearing' | 'searching' | 'answering' | 'answer' | 'none' | 'failed';

/** `whole`: this person prefers less motion, so an answer appears only once it is finished. */
export function stageOf(q: QuestionView, whole = false): Stage {
	if (q.state === 'failed') return 'failed';
	if (q.state === 'uploaded' || q.state === 'transcribing') return 'hearing';
	if (q.state === 'done') return q.found === false ? 'none' : 'answer';
	return q.answer && !whole ? 'answering' : 'searching';
}

/** Nothing more will happen to it by itself. */
export const settled = (q: QuestionView) => q.state === 'done' || q.state === 'failed';
