<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { languageOf, parseAnswer, spoken } from '#lib/answer.ts';
	import { typed } from '#lib/client/typed.ts';
	import { stageOf, type Stage } from '#lib/question.ts';
	import { duration } from '#lib/recording.ts';
	import type { QuestionView } from '#lib/server/questions/view.ts';
	import { strings } from '#lib/strings.ts';
	import Answer from './Answer.svelte';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import VoicePage from './VoicePage.svelte';
	import Writing from './Writing.svelte';

	/** One question, from its recording to its answer. */
	let {
		q,
		whole = false,
		level = 'h1',
		onleave
	}: {
		q: QuestionView;
		/** Show an answer only once it is finished. */
		whole?: boolean;
		level?: 'h1' | 'h2';
		/** Told while it is being cancelled: it is about to be gone, on purpose. */
		onleave?: (leaving: boolean) => void;
	} = $props();
	const t = strings.asking;

	const stage = $derived(stageOf(q, whole));
	const sub = $derived(level === 'h1' ? 'h2' : 'h3');
	const href = $derived(resolve('/ask/[id]', { id: q.id }));
	// not for a link: the address carries only the id
	const edit = $derived(`${resolve('/ask')}?edit=${q.id}`);

	let problem = $state('');
	let sending = $state(false);
	let confirming = $state(false);

	const send: SubmitFunction = ({ action, submitter }) => {
		const cancel = action.search === '?/cancel';
		const { text } = q;
		sending = true;
		problem = '';
		if (cancel) onleave?.(true);
		return async ({ result, update }) => {
			sending = false;
			confirming = false;
			if (result.type === 'error' || result.type === 'failure') {
				problem = String(
					(result.type === 'failure' && result.data?.message) || strings.answer.offline
				);
				onleave?.(false);
			} else if (cancel) {
				// the words go back to the form, not into the address
				if (submitter?.dataset.edit !== undefined && text !== null) {
					Object.assign(typed, { text, from: null, editing: true });
				}
				await goto(resolve('/ask'), { replaceState: true });
			} else await update();
		};
	};

	// counts on from what the server said, also while it cannot be reached
	let ticked = $state(0);
	$effect(() => {
		void q;
		ticked = 0;
		const timer = setInterval(() => ticked++, 1000);
		return () => clearInterval(timer);
	});
	const seconds = $derived(q.busyFor + ticked);
	/** Most answers are there in 5 to 16 seconds; two tries that run out of time take 4 minutes. */
	const slow = $derived(q.state === 'answering' && (q.retried || seconds >= 20));

	/** Words for why it is not moving, if there is something to say. */
	const waiting = $derived.by(() => {
		if (stage === 'hearing') {
			if (q.errorCode === 'waiting') return t.hearingDown;
			if (q.state === 'uploaded' && q.errorCode) return t.hearingRetry;
			return q.unanswered ? t.hearingBusy : '';
		}
		if (q.state === 'queued' && q.errorCode === 'vault') return t.vault;
		if (q.state === 'queued' && q.errorCode === 'daily') return t.daily;
		if (q.unanswered) return t.unanswered;
		return slow && stage === 'searching' ? t.slow : '';
	});
	const doing = $derived(
		q.state === 'transcribing'
			? t.transcribing
			: q.state === 'uploaded'
				? t.hearingQueued
				: q.state === 'answering'
					? q.retried
						? t.readingAgain
						: t.reading
					: q.errorCode && !waiting
						? t.retrying
						: t.queued
	);

	const REASONS = {
		rejected: 'rejected',
		timeout: 'timeout',
		missing: 'missing',
		'too-long': 'tooLong'
	} as const;
	const failure = $derived.by(() => {
		if (q.text === null) {
			const { reasons } = strings.failed;
			if (q.errorCode === 'no-speech') {
				return { title: strings.askFailed.silentTitle, text: strings.askFailed.silent };
			}
			return {
				title: strings.askFailed.heardTitle,
				text: reasons[REASONS[q.errorCode as keyof typeof REASONS] ?? 'other']
			};
		}
		const { reasons, title, dailyTitle, kept } = strings.askFailed;
		const reason = reasons[q.errorCode as keyof typeof reasons] ?? reasons.other;
		return { title: q.errorCode === 'daily' ? dailyTitle : title, text: `${reason} ${kept}` };
	});
	/** The same audio would fail the same way. */
	const hopeless = $derived(
		q.text === null &&
			(!q.hasAudio || ['no-speech', 'too-long', 'rejected', 'missing'].includes(q.errorCode ?? ''))
	);

	const moving = $derived(['hearing', 'searching', 'answering'].includes(stage));
	let heading = $state<HTMLElement>();
	let bar = $state<HTMLElement>();
	// the buttons go when it ends: who was on one goes to the question, not to nowhere
	$effect.pre(() => {
		if (!moving && bar?.contains(document.activeElement)) heading?.focus({ preventScroll: true });
	});

	/*
	 * What a screen reader is told: each step, then each paragraph of the answer once it is whole.
	 * The answer itself is not a live region: it would be read from the start at every change.
	 */
	let said = $state('');
	let heard = 0;
	let before: Stage | null = null;
	$effect(() => {
		// read here every time, so that a later change is noticed
		const step = waiting ? `${doing} ${waiting}` : doing;
		if (stage === 'answering' || stage === 'answer') {
			const parts = spoken(parseAnswer(q.answer, q.sources.length, stage === 'answering'));
			const upTo = stage === 'answer' ? parts.length : parts.length - 1;
			const fresh = parts.slice(heard, Math.max(heard, upTo));
			// opened with its answer there: the page itself is read
			if (before === null) heard = upTo;
			else if (fresh.length || before !== stage) {
				heard = Math.max(heard, upTo);
				if (stage === 'answer') fresh.push(strings.answer.ready(q.sources.length));
				if (fresh.length) said = fresh.join('\n');
			}
		} else {
			heard = 0;
			if (before !== null) {
				said =
					stage === 'none'
						? strings.answer.noneTitle
						: stage === 'failed'
							? '' // an alert of its own
							: step;
			}
		}
		before = stage;
	});
</script>

{#snippet trouble()}
	{#if problem}
		<p class="rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">{problem}</p>
	{/if}
{/snippet}

{#snippet cancelling()}
	<form method="POST" action="{href}?/cancel" class="contents" use:enhance={send}>
		{#if q.text !== null}
			<button type="submit" class="btn first" data-edit disabled={sending}>{t.edit}</button>
		{/if}
		<button type="submit" class={['btn', q.text === null && 'first']} disabled={sending}>
			{t.cancel}
		</button>
	</form>
{/snippet}

<div class="qhead">
	<header class="top has-back">
		<a class="iconbtn back" href={resolve('/ask')} aria-label={strings.nav.back}>
			<Icon name="back" size={24} />
		</a>
		<strong>{q.text === null ? t.question : t.youAsked}</strong>
	</header>
	<!-- one element from the first step to the answer, so that it keeps the focus -->
	<svelte:element
		this={level}
		bind:this={heading}
		class={q.text === null ? 't1' : ['q', q.text.length > 120 && 'long']}
		lang={q.text === null ? undefined : languageOf(q.text)}
		tabindex="-1"
		>{q.text ??
			(stage === 'failed'
				? strings.list.question(duration(q.seconds))
				: t.hearingTitle)}</svelte:element
	>
</div>

<p class="sr-only" role="status">{said}</p>

{#if stage === 'hearing' || stage === 'searching'}
	<div class="main">
		{#if stage === 'hearing'}
			<div class="voice"><VoicePage levels={q.levels} rowHeight={38} /></div>
		{/if}
		<ol class="steps">
			<li>
				<span>
					{#if q.state === 'uploaded' || q.state === 'queued'}<Icon name="clock" />{:else}<Writing
						/>{/if}
				</span>
				<div>
					<strong>{doing}</strong>
					{#if q.state === 'transcribing'}
						<p class="soft small tabular-nums">{t.transcribingFor(seconds)}</p>
					{:else if q.state === 'answering'}
						<p class="soft small tabular-nums">{(slow ? t.soFarSlow : t.soFar)(seconds)}</p>
					{/if}
				</div>
			</li>
			{#if stage === 'hearing'}
				<li class="later">
					<span><Icon name="search" /></span>
					<div>{t.searchNext}</div>
				</li>
			{/if}
		</ol>
		<p class="mt-1.5">{waiting || t.stay}</p>
		<div class="mt-4">{@render trouble()}</div>
	</div>
{:else if stage === 'answering'}
	<div class="main">
		<Answer answer={q.answer} sources={[]} growing level={sub} />
		<p class="st mt-4">
			{#if !waiting}<Writing />{/if}{waiting || t.writing}
		</p>
		<div class="mt-4">{@render trouble()}</div>
	</div>
{:else if stage === 'answer'}
	<div class="main"><Answer answer={q.answer} sources={q.sources} level={sub} /></div>
	<div class="bar tight">
		<a class="btn ask" href={resolve('/ask')}>{strings.answer.another}</a>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
		<a class="btn" href={edit}>{t.edit}</a>
	</div>
{:else if stage === 'none'}
	<div class="main">
		<div class="stack narrow pt-3.5">
			<svelte:element this={sub} class="t2">{strings.answer.noneTitle}</svelte:element>
			{#if q.answer}
				<Answer answer={q.answer} sources={q.sources} level={sub} />
			{:else}
				<p>{strings.answer.noneText}</p>
			{/if}
			<p>{strings.answer.noneNext}</p>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
			<a class="btn" href={edit}>{t.edit}</a>
		</div>
	</div>
{:else}
	<div class="main">
		<div class="stack narrow pt-3.5">
			<div class="alert" role="alert">
				<svelte:element this={sub} class="t2">
					<Icon name="alert" size={24} />{failure.title}
				</svelte:element>
				<p>{failure.text}</p>
				<div class="acts">
					{#if !hopeless}
						<form method="POST" action="{href}?/again" use:enhance={send}>
							<button type="submit" class="btn ink sm" disabled={sending}>
								{strings.askFailed.retry}
							</button>
						</form>
					{/if}
					{#if q.text === null}
						<a class="btn sm" href={resolve('/ask')}>{strings.askFailed.type}</a>
						<button type="button" class="btn sm danger" onclick={() => (confirming = true)}>
							{strings.review.discard}
						</button>
					{:else}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
						<a class="btn sm" href={edit}>{t.edit}</a>
					{/if}
				</div>
			</div>
			{@render trouble()}
		</div>
	</div>
{/if}

<!-- the same buttons from the first step on, also when a try fails: they keep the focus -->
{#if moving}
	<div class="bar tight" bind:this={bar}>{@render cancelling()}</div>
{/if}

{#if confirming}
	{@const c = strings.review.confirm}
	<Confirm title={c.title} text={c.text} no={c.no} onno={() => (confirming = false)}>
		{#snippet yes()}
			<form method="POST" action="{href}?/cancel" use:enhance={send}>
				<button type="submit" class="btn danger" disabled={sending}>{c.yes}</button>
			</form>
		{/snippet}
	</Confirm>
{/if}
