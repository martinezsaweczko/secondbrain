<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { discardTake, local, upload, type LocalTake } from '#lib/client/takes.svelte.ts';
	import { duration } from '#lib/recording.ts';
	import type { Item } from '#lib/server/recordings/view.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import LocalTime from './LocalTime.svelte';
	import Writing from './Writing.svelte';

	/** `home`: this list is the screen, so its first heading is the page's. */
	let { items, home, owner }: { items: Item[]; home: boolean; owner: boolean } = $props();
	const t = strings.list;

	// "today" is the reader's today, which the server does not know
	let today = $state('');
	onMount(() => (today = new Date().toDateString()));

	const uploading = $derived(local.takes.filter((take) => take.progress !== null));
	const held = $derived(local.takes.filter((take) => take.progress === null));
	/** Which part of the screen a recording belongs to. */
	function place(i: Item) {
		if (i.state === 'uploaded' || i.state === 'transcribing') return 'working';
		if (i.state === 'review' || i.state === 'failed') return 'needs';
		if (i.notesState === 'failed') return 'needs';
		if (i.notesState && ['queued', 'writing', 'undoing'].includes(i.notesState)) return 'working';
		if (owner && i.notesState !== 'done') return 'texts';
		return i.approvedAt && new Date(i.approvedAt).toDateString() === today ? 'saved' : null;
	}
	const at = (name: string) => items.filter((i) => place(i) === name);
	const working = $derived(at('working'));
	const needy = $derived(at('needs'));
	const saved = $derived(at('saved'));
	const texts = $derived(at('texts'));

	const groups = $derived(
		[
			uploading.length && 'uploading',
			working.length && 'working',
			(held.length || needy.length) && 'needs',
			saved.length && 'saved',
			texts.length && 'texts'
		].filter(Boolean) as ('uploading' | 'working' | 'needs' | 'saved' | 'texts')[]
	);
	const titles = {
		uploading: t.uploading,
		working: t.working,
		needs: t.needsYou,
		saved: t.savedToday,
		texts: t.textsOnly
	};

	let discarding = $state<LocalTake | null>(null);

	const href = (id: string) => resolve('/(save)/r/[id]', { id });
	const current = (id: string) => (page.params.id === id ? ('page' as const) : undefined);
	const name = (i: Item) =>
		(i.notesState === 'done' && i.noteTitle) || i.title || t.recording(duration(i.seconds));
</script>

{#snippet title(i: Item)}
	<a class="ttl" href={href(i.id)} aria-current={current(i.id)} lang={i.title ? i.language : null}>
		{name(i)}
	</a>
{/snippet}

{#snippet when(i: Item)}
	<span class="tabular-nums"><LocalTime iso={i.recordedAt} time /></span>
{/snippet}

{#if !groups.length}
	<div class="stack max-w-[660px]">
		{#if home}
			<h1 class="t1" tabindex="-1">{strings.home.emptyTitle}</h1>
		{:else}
			<h2 class="t2">{strings.home.emptyTitle}</h2>
		{/if}
		<p>{strings.home.emptyText}</p>
		<p class="soft">{owner ? strings.home.emptyNext : strings.home.emptyNextNoVault}</p>
	</div>
{/if}

<!-- keyed by place, so that a heading with the focus stays when its group changes -->
{#each groups as group, index (index)}
	<section class="group">
		{#if home && index === 0}
			<h1 class="t1" tabindex="-1">{titles[group]}</h1>
		{:else}
			<h2 class="t2">{titles[group]}</h2>
		{/if}

		{#if group === 'uploading'}
			<ul class="sheet">
				{#each uploading as take (take.id)}
					<li class="need">
						<strong class="whole">{t.recording(duration(take.seconds))}</strong>
						<div
							class="whole meter"
							role="progressbar"
							aria-label={t.progress}
							aria-valuemin="0"
							aria-valuemax="100"
							aria-valuenow={take.progress}
						>
							<i style:width="{take.progress}%"></i>
						</div>
						<p class="small whole">{t.keepOpen}</p>
					</li>
				{/each}
			</ul>
		{:else if group === 'working'}
			<ul class="sheet">
				{#each working as i (i.id)}
					<li class="need">
						{@render title(i)}
						<span class="act">
							<a class="btn sm" href={href(i.id)} aria-label="{t.open} {name(i)}">{t.open}</a>
						</span>
						<span class="meta">
							{#if i.state === 'transcribing'}
								<span class="st"><Writing />{t.transcribing}</span>
							{:else if i.notesState === 'writing'}
								<span class="st"><Writing />{t.writing}</span>
							{:else if i.notesState === 'undoing'}
								<span class="st"><Writing />{t.undoing}</span>
							{:else if i.notesState === 'queued'}
								<span class="st"><Icon name="clock" size={17} />{t.notesQueued}</span>
							{:else}
								<span class="st">
									<Icon name="clock" size={17} />{i.errorCode === 'waiting' ? t.waiting : t.queued}
								</span>
							{/if}
							{@render when(i)}
						</span>
						{#if i.state !== 'approved'}<p class="small whole">{t.away}</p>{/if}
					</li>
				{/each}
			</ul>
		{:else if group === 'needs'}
			<ul class="sheet">
				{#each held as take (take.id)}
					{@const time = duration(take.seconds)}
					<li class="need">
						{#if take.state === 'interrupted'}
							<strong class="whole">{strings.recording.stoppedAt(time)}</strong>
							<span class="whole st err"><Icon name="alert" size={17} />{t.uploadFailed}</span>
						{:else}
							<strong class="whole">{t.recording(time)}</strong>
							<span class="whole st err" role="alert">
								<Icon name="alert" size={17} />{t.uploadFailed}
							</span>
							{#if take.problem}<p class="small whole">{take.problem}</p>{/if}
						{/if}
						<p class="small whole">{t.safe}</p>
						<div class="acts">
							<button type="button" class="btn save sm" onclick={() => upload(take.id)}>
								{take.state === 'interrupted' ? strings.recording.keep(time) : t.tryAgain}
							</button>
							<button type="button" class="btn sm danger" onclick={() => (discarding = take)}>
								{t.discard}
							</button>
						</div>
					</li>
				{/each}
				{#each needy as i (i.id)}
					<li class="need">
						{@render title(i)}
						<span class="act">
							{#if i.state === 'review'}
								<a class="btn save sm" href={href(i.id)} aria-label="{t.review}: {name(i)}">
									{t.review}
								</a>
							{:else}
								<form
									method="POST"
									action="{href(i.id)}?/{i.notesState ? 'notes' : 'retry'}"
									use:enhance
								>
									<button type="submit" class="btn sm" aria-label="{t.retry}: {name(i)}">
										{t.retry}
									</button>
								</form>
							{/if}
						</span>
						<span class="meta">
							{#if i.state === 'review'}
								<span class="st act"><Icon name="pencil" size={17} />{t.ready}</span>
							{:else}
								<span class="st err"
									><Icon name="alert" size={17} />{i.notesState ? t.notesFailed : t.failed}</span
								>
							{/if}
							{@render when(i)}
						</span>
					</li>
				{/each}
			</ul>
		{:else}
			<ul class="plain">
				{#each group === 'saved' ? saved : texts as i (i.id)}
					<li>
						<a class="item" href={href(i.id)} aria-current={current(i.id)}>
							<span lang={i.language}>{name(i)}</span>
							{#if i.notesState === 'done'}
								<span><Icon name="check" size={16} />{t.notes(i.noteCount)}</span>
							{:else}
								<span>{t.kept}</span>
							{/if}
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/each}

{#if discarding}
	{@const d = strings.review.confirm}
	{@const id = discarding.id}
	<Confirm title={d.title} text={t.discardLocal} no={d.no} onno={() => (discarding = null)}>
		{#snippet yes()}
			<button
				type="button"
				class="btn danger"
				onclick={() => {
					// first: `id` is read from `discarding`
					void discardTake(id);
					discarding = null;
				}}>{d.yes}</button
			>
		{/snippet}
	</Confirm>
{/if}
