<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { languageOf } from '#lib/answer.ts';
	import { duration } from '#lib/recording.ts';
	import type { EntryView } from '#lib/server/history/view.ts';
	import { strings } from '#lib/strings.ts';
	import Answer from './Answer.svelte';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import LocalTime from './LocalTime.svelte';

	/** One entry of the history: a question with its answer, or what was said and its notes. */
	let {
		entry,
		home = false,
		asking = false,
		refused = null,
		onconfirm,
		ondeleted
	}: {
		entry: EntryView;
		/** Shown beside the list, which has the page's heading. */
		home?: boolean;
		/** Whether it should be deleted. */
		asking?: boolean;
		/** What the server said to a form sent without JavaScript. */
		refused?: Refusal | null;
		onconfirm: (asking: boolean) => void;
		ondeleted: () => Promise<void>;
	} = $props();
	type Refusal = { message: string; href?: string };
	const t = strings.history;

	const level = $derived(home ? 'h2' : 'h1');
	const sub = $derived(home ? 'h3' : 'h2');
	const href = $derived(resolve('/history/[id]', { id: entry.id }));
	const label = $derived(t.kinds[entry.kind]);

	let failure = $state<Refusal | null>(null);
	const problem = $derived(failure ?? refused);
	let sending = $state(false);

	const send: SubmitFunction = ({ formData, action }) => {
		// so that "yesterday" in the question is this person's yesterday
		formData.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
		sending = true;
		failure = null;
		const deleting = action.search === '?/delete';
		return async ({ result, update }) => {
			sending = false;
			if (deleting) onconfirm(false);
			if (result.type === 'error') failure = { message: t.offline };
			else if (result.type === 'failure') failure = result.data as Refusal;
			else if (deleting) await ondeleted();
			else await update();
		};
	};

	const why = $derived(
		entry.kind === 'question' ? (t.why[entry.q.errorCode as keyof typeof t.why] ?? t.why.other) : ''
	);
	const live = $derived(
		entry.kind === 'recording' &&
			!entry.undone &&
			entry.notes.some((n) => n.status === 'published' || n.status === 'changed')
	);
	const editing = $derived(
		entry.kind === 'recording' && entry.notes.some((n) => n.action === 'edit')
	);
	/** A change that was left out: its text is on the recording's own page. */
	const leftOut = $derived(
		entry.kind === 'recording' && entry.notes.some((n) => n.status === 'skipped')
	);
	const confirmation = $derived(
		entry.kind === 'question'
			? t.confirm.question
			: {
					title: t.confirm.recording.title,
					text: live && entry.owner ? t.confirm.recording.withNotes : t.confirm.recording.text
				}
	);
</script>

{#snippet top()}
	<header class="top has-back">
		<a class="iconbtn back" href={resolve('/history')} aria-label={strings.nav.back}>
			<Icon name="back" size={24} />
		</a>
		<strong><span class="phone-only">{t.title}</span><span class="wide-only">{label}</span></strong>
		<span class="grow"></span>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
		<a
			class="textbtn danger px-2.5"
			href="{href}?delete"
			onclick={(event) => {
				event.preventDefault();
				onconfirm(true);
			}}>{t.delete}</a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</header>
{/snippet}

{#snippet trouble()}
	{#if problem}
		<p class="mb-4 rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">
			{problem.message}
			{#if problem.href}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the server's address -->
				<a class="underline" href={problem.href}>{t.openIt}</a>
			{/if}
		</p>
	{/if}
{/snippet}

{#if entry.kind === 'question'}
	{@const { q } = entry}
	<div class="qhead">
		{@render top()}
		<svelte:element
			this={level}
			class={['q', (q.text ?? '').length > 120 && 'long']}
			lang={languageOf(q.text ?? '')}
			tabindex={home ? undefined : -1}>{q.text}</svelte:element
		>
	</div>
	<div class="main past">
		{@render trouble()}
		<p class="asof">
			<Icon name="clock" />
			<span>
				{#if q.state === 'failed'}
					{t.asked} <LocalTime iso={entry.at} long />. <strong>{t.thenFailed}</strong> {why}
				{:else if q.found === false}
					{t.asked} <LocalTime iso={entry.at} long />. <strong>{t.thenNothing}</strong> {t.since}
				{:else}
					{t.answered}
					<LocalTime iso={q.answeredAt ?? entry.at} long />.
					<strong>{t.thenCorrect}</strong>
					{t.since}
				{/if}
			</span>
		</p>
		{#if q.answer}<Answer answer={q.answer} sources={q.sources} level={sub} />{/if}
	</div>
	{#if entry.owner}
		<div class="bar">
			<form method="POST" action="{href}?/again" use:enhance={send}>
				<button type="submit" class="btn ask wide" disabled={sending}>{t.again}</button>
			</form>
		</div>
	{/if}
{:else}
	{@render top()}
	<div class="main past">
		{@render trouble()}
		<svelte:element this={level} class="t1" tabindex={home ? undefined : -1}>
			{entry.title ?? t.kinds.recording}
		</svelte:element>
		<p class="soft small mt-1.5 mb-4">
			{t.recorded}
			<LocalTime iso={entry.at} long />. {t.long(duration(entry.seconds))}
		</p>
		<svelte:element this={sub} class="t2 mb-2">{t.said}</svelte:element>
		<div class="said" lang={entry.language}>{entry.transcript}</div>
		<p class="soft small mt-2">
			{#if entry.heardBy}{strings.speech.by(entry.heardBy)}.{/if}
			{t.audio}
		</p>
		{#if entry.undone}
			<p class="mt-4">{t.notesUndone}</p>
		{:else if entry.notes.length}
			<svelte:element this={sub} class="t2 mt-[22px]"
				>{editing ? t.createdOrChanged : t.created}</svelte:element
			>
			<ul class="plain">
				{#each entry.notes as note, i (i)}
					{@const gone = note.status === 'removed' || note.status === 'missing'}
					<li class="tick">
						<Icon name="folder" size={22} />
						<span>
							<strong>{note.title}</strong>
							{#if note.status === 'skipped'}
								<span class="soft small block">{t.noteSkipped}</span>
							{:else if note.status === 'changed'}
								<span class="soft small block">
									{note.action === 'edit' ? t.noteEditedAgain : t.noteChanged}
								</span>
							{:else if note.status === 'removed'}
								<span class="soft small block">
									{note.action === 'edit' ? t.notePutBack : t.noteRemoved}
								</span>
							{:else if note.status === 'missing'}
								<span class="soft small block">
									{note.action === 'edit' ? t.noteEditGone : t.noteGone}
								</span>
							{:else if note.action === 'edit'}
								<span class="soft small block">{t.noteEdited}</span>
							{/if}
						</span>
						{#if note.href && !gone}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another app -->
							<a class="btn sm" href={note.href} aria-label={strings.notes.openNamed(note.title)}>
								{t.open}<Icon name="out" size={18} />
							</a>
						{/if}
					</li>
				{/each}
			</ul>
			{#if (live || leftOut) && entry.owner}
				<a class="textbtn" href={resolve('/(save)/r/[id]', { id: entry.id })}>{t.manage}</a>
			{/if}
		{:else}
			<p class="mt-4">{t.noNotes}</p>
		{/if}
	</div>
{/if}

{#if asking}
	<Confirm
		title={confirmation.title}
		text={confirmation.text}
		no={t.confirm.no}
		away={href}
		onno={() => onconfirm(false)}
	>
		{#snippet yes()}
			<form method="POST" action="{href}?/delete" use:enhance={send}>
				<button type="submit" class="btn danger" disabled={sending}>{t.confirm.yes}</button>
			</form>
		{/snippet}
	</Confirm>
{/if}
