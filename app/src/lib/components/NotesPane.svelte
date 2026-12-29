<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import type { Snippet } from 'svelte';
	import type { Detail } from '#lib/server/recordings/view.ts';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';
	import Writing from './Writing.svelte';

	/** An approved text and its notes: waiting, being written, created, failed or undone. */
	let {
		open,
		href,
		level,
		send,
		sending,
		trouble,
		ticked,
		ondiscard
	}: {
		open: Detail;
		href: string;
		level: 'h1' | 'h2';
		send: SubmitFunction;
		sending: boolean;
		trouble: Snippet;
		/** Seconds since the server said how long it has been going on. */
		ticked: number;
		ondiscard: () => void;
	} = $props();

	const sub = $derived(level === 'h1' ? 'h2' : 'h3');
	const job = $derived(open.notes.state ? open.notes : null);
	const notes = $derived(job?.notes ?? []);
	const here = $derived(notes.filter((n) => n.status === 'published'));
	const kept = $derived(notes.filter((n) => n.status === 'changed'));
	/** Those that reached the vault: a skipped one never did, and Undo leaves it alone. */
	const made = $derived(notes.filter((n) => n.status !== 'skipped'));
	const skipped = $derived(notes.filter((n) => n.status === 'skipped'));
	const edits = $derived(made.filter((n) => n.action === 'edit').length);
	const editing = $derived(notes.some((n) => n.action === 'edit'));
	const daily = $derived(made.length > 0 && made.every((n) => n.daily));
	const missing = $derived(notes.filter((n) => n.status === 'missing'));

	const reasons = strings.writeFailed.reasons;
	const reason = $derived(
		reasons[(job?.errorCode ?? 'other') as keyof typeof reasons] ?? reasons.other
	);
</script>

{#snippet heading(title: string)}
	<svelte:element this={level} class="t1" tabindex="-1">{title}</svelte:element>
{/snippet}

{#snippet said()}
	<div class="said" lang={open.language}>{open.transcript}</div>
	{#if open.heardBy}<p class="soft small mt-2">{strings.speech.by(open.heardBy)}</p>{/if}
{/snippet}

{#snippet create(label: string)}
	<form method="POST" action="{href}?/notes" use:enhance={send}>
		<button type="submit" class="btn save wide" disabled={sending}>{label}</button>
	</form>
{/snippet}

{#snippet edit(label: string, main = false)}
	<form method="POST" action="{href}?/edit" use:enhance={send}>
		<button type="submit" class={['btn', main && 'save wide']} disabled={sending}>{label}</button>
	</form>
{/snippet}

{#snippet article(note: (typeof notes)[number])}
	{@const t = strings.notes}
	{@const edited = note.action === 'edit'}
	{@const gone = note.status === 'removed' || note.status === 'missing'}
	<article class="note">
		<div class="flex flex-wrap items-baseline gap-x-2">
			<svelte:element this={sub} class="t2">{note.title}</svelte:element>
			{#if edited && note.status === 'published'}
				<span class="soft small font-semibold">{t.changedLabel}</span>
			{/if}
		</div>
		{#if note.status === 'skipped'}
			<p class="font-semibold">{t.skipped}</p>
		{:else if note.status === 'changed'}
			<p class="font-semibold">{edited ? t.editKept : note.daily ? t.changedDaily : t.changed}</p>
		{:else if note.status === 'removed'}
			<p class="font-semibold">{edited ? t.editRemoved : t.removed}</p>
		{:else if note.status === 'missing'}
			<p class="font-semibold">{edited ? t.editMissing : t.missing}</p>
		{/if}
		{#if !gone}
			<p class="gist">{note.text}</p>
			<div class="meta">
				<span><Icon name="folder" size={16} />{note.folder}</span>
				{#if note.tags.length}<span>{note.tags.map((tag) => `#${tag}`).join(' ')}</span>{/if}
				{#if note.links.length}<span>{t.linksTo(note.links.join(', '))}</span>{/if}
			</div>
			<details class="more">
				<summary>{note.status === 'skipped' ? t.skippedWhole : t.whole}</summary>
				<div class="said">{note.content}</div>
			</details>
			{#if note.href}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another app -->
				<a class="btn sm" href={note.href} aria-label={t.openNamed(note.title)}>
					{t.open}<Icon name="out" size={18} />
				</a>
			{/if}
		{/if}
	</article>
{/snippet}

{#snippet leftOut()}
	{#if skipped.length}
		<div class="sheet">
			{#each skipped as note (note.id)}{@render article(note)}{/each}
		</div>
	{/if}
{/snippet}

{#if !job}
	<div class="main stack">
		{@render heading(strings.saved.title)}
		<p>{open.notes.owner ? strings.saved.canCreate : strings.saved.noVault}</p>
		{@render trouble()}
		{@render said()}
	</div>
	{#if open.notes.owner}<div class="bar">{@render create(strings.saved.create)}</div>{/if}
{:else if job.state === 'queued' || job.state === 'writing' || job.state === 'undoing'}
	{@const t = strings.writing}
	{@const undoing = job.state === 'undoing'}
	<div class="main stack">
		{@render heading(
			undoing
				? editing
					? t.undoEditsTitle
					: t.undoTitle
				: job.state === 'queued'
					? t.queuedTitle
					: t.title
		)}
		<ol class="steps">
			{#if job.state === 'queued'}
				<li>
					<span><Icon name="clock" /></span>
					<div>
						<strong>{t.queued}</strong>
						{#if job.errorCode && job.errorCode !== 'vault' && job.errorCode !== 'daily'}
							<p class="soft small">{t.retrying}</p>
						{/if}
					</div>
				</li>
			{:else}
				<li>
					<span><Writing /></span>
					<div>
						<strong>{undoing ? (editing ? t.undoEditsNow : t.undoNow) : t.now}</strong>
						<p class="soft small tabular-nums">{t.started(job.busyFor + ticked)}</p>
					</div>
				</li>
			{/if}
		</ol>
		{#if job.errorCode === 'vault'}
			<p>{t.vault}</p>
		{:else if job.errorCode === 'daily'}
			<p>{t.daily}</p>
		{:else if job.unanswered}
			<p>{t.unanswered}</p>
		{:else if !undoing}
			<p>{t.away}</p>
		{/if}
		{@render said()}
	</div>
{:else if job.state === 'failed'}
	{@const t = strings.writeFailed}
	<div class="main stack">
		<div class="alert" role="alert">
			<svelte:element this={level} class="t2" tabindex="-1">
				<Icon name="alert" size={24} />{t.title}
			</svelte:element>
			<p>{reason} {notes.length ? (editing ? t.partlyEdits : t.partly) : t.nothing}</p>
		</div>
		{@render trouble()}
		{@render leftOut()}
		{@render said()}
	</div>
	<div class="bar">
		{@render create(t.retry)}
		{#if !notes.length}{@render edit(t.edit)}{/if}
	</div>
{:else if job.state === 'undone'}
	{@const t = strings.notes}
	<div class="main stack">
		{@render heading(
			daily && !missing.length
				? t.undoneDaily
				: !edits
					? t.undoneTitle(made.length)
					: edits === made.length
						? t.undoneEditsTitle(edits)
						: t.undoneMixTitle
		)}
		<p>{missing.length ? t.undoneMissing(missing.length) : t.undone}</p>
		{@render trouble()}
		{@render leftOut()}
		{@render said()}
	</div>
	<div class="bar">
		{@render edit(t.edit, true)}
		<button type="button" class="btn danger" onclick={ondiscard}>{strings.review.discard}</button>
	</div>
{:else}
	{@const t = strings.notes}
	<div class="main stack">
		{@render heading(
			!made.length && skipped.length
				? t.leftTitle
				: !here.length && kept.length
					? t.keptTitle(kept.length)
					: daily
						? t.dailyTitle
						: t.title(made.length - edits, edits)
		)}
		{#if job.errorCode === 'undo'}
			<p class="rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">
				{editing ? t.editUndoFailed : t.undoFailed}
			</p>
		{/if}
		{@render trouble()}
		<div class="sheet">
			{#each notes as note (note.id)}{@render article(note)}{/each}
		</div>
		<p class="soft small">{notes.some((n) => n.href) ? t.sync : t.noSync}</p>
		{#if job.suggestions.length}
			<section>
				<svelte:element this={sub} class="t2">{t.suggestions}</svelte:element>
				<p class="soft small mt-1">{t.suggestionsHelp}</p>
				<ul class="mt-2 list-disc space-y-2 pl-5 wrap-anywhere">
					{#each job.suggestions as suggestion, i (i)}<li>{suggestion}</li>{/each}
				</ul>
			</section>
		{/if}
		<details class="more">
			<summary>{t.heard}</summary>
			{@render said()}
		</details>
	</div>
	<div class="bar">
		<a class="btn save" href={resolve('/(save)')}>{t.done}</a>
		{#if here.length && open.notes.owner}
			<form method="POST" action="{href}?/undo" use:enhance={send}>
				<button type="submit" class="btn" disabled={sending}><Icon name="undo" />{t.undo}</button>
			</form>
		{/if}
	</div>
{/if}
