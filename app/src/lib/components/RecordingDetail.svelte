<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { draftOf, dropDraft, keepDraft } from '#lib/client/drafts.ts';
	import { duration } from '#lib/recording.ts';
	import type { Detail } from '#lib/server/recordings/view.ts';
	import { otherModel } from '#lib/speech.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import LocalTime from './LocalTime.svelte';
	import NotesPane from './NotesPane.svelte';
	import Player from './Player.svelte';
	import VoicePage from './VoicePage.svelte';
	import Writing from './Writing.svelte';

	/** `home`: shown beside the list, which has the page's heading. */
	let { open, home = false }: { open: Detail; home?: boolean } = $props();

	const level = $derived(home ? 'h2' : 'h1');
	const href = $derived(resolve('/(save)/r/[id]', { id: open.id }));
	const audio = $derived(resolve('/api/recordings/[id]/audio', { id: open.id }));

	const stored = () => ({ text: open.transcript, version: open.version });
	const shown = untrack(() => draftOf(open.id) ?? stored());
	let text = $state(shown.text);
	/** Of what the text was typed over. The server refuses a decision about anything older. */
	let version = $state(shown.version);
	/** Another text is stored by now, and these are changes to the one before. */
	const stale = $derived(version !== open.version);
	const showStored = () => ({ text, version } = stored());

	// a new text takes the place of the old one, but never of unsaved changes
	$effect.pre(() => {
		void open.version;
		untrack(() => {
			if (!draftOf(open.id)) showStored();
		});
	});
	// what was typed before the page came to life is in the box, but no input event told of it
	onMount(() => {
		keepDraft(open.id, text, open.transcript, version);
		if (!draftOf(open.id)) showStored();
	});
	let problem = $state('');
	let sending = $state(false);
	let confirming = $state(false);

	/** Stays on the screen, text and all, when the request does not get through. */
	const send: SubmitFunction = ({ formData, action, submitter }) => {
		// so that "tomorrow" in the text is this person's tomorrow
		formData.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
		sending = true;
		problem = '';
		const id = open.id;
		return async ({ result, update }) => {
			sending = false;
			confirming = false;
			if (result.type === 'error') problem = strings.review.offline;
			else if (result.type === 'failure') problem = String(result.data?.message ?? '');
			else {
				// the server has the text now, changes and all; only "back" did not send it
				if (action.search !== '?/back') dropDraft(id);
				// asked instead: this page is gone, so Back must not lead to it
				if (action.search === '?/ask' && result.type === 'redirect') {
					// eslint-disable-next-line svelte/no-navigation-without-resolve -- the server's address
					await goto(result.location, { replaceState: !home });
				} else if (action.search === '?/swap') {
					// the same screen with the other text: the focus stays on the switch
					await invalidateAll();
					await tick();
					submitter?.focus({ preventScroll: true });
				} else await update();
			}
		};
	};

	// counts on from what the server said, for as long as this is on screen
	let ticked = $state(0);
	$effect(() => {
		void open.busyFor;
		void open.notes;
		ticked = 0;
		const timer = setInterval(() => ticked++, 1000);
		return () => clearInterval(timer);
	});

	const REASONS = {
		rejected: 'rejected',
		timeout: 'timeout',
		missing: 'missing',
		'too-long': 'tooLong'
	} as const;
	const reason = $derived(
		strings.failed.reasons[REASONS[open.errorCode as keyof typeof REASONS] ?? 'other']
	);
	/** The other codes a review can have say something about the text on the screen. */
	const againFailed = $derived(
		open.errorCode !== null && !['no-speech', 'cut', 'again-silent'].includes(open.errorCode)
	);
</script>

<header class="top has-back">
	<a class="iconbtn back" href={resolve('/(save)')} aria-label={strings.nav.back}>
		<Icon name="back" size={24} />
	</a>
	<strong class="tabular-nums">
		<LocalTime iso={open.recordedAt} time />, {duration(open.seconds)}
	</strong>
	<span class="grow"></span>
	<span class="badge"><Icon name="mic" size={18} />{strings.dock.save}</span>
</header>

{#snippet heading(title: string)}
	<svelte:element this={level} class="t1" tabindex="-1">{title}</svelte:element>
{/snippet}

{#snippet trouble()}
	{#if problem}
		<p class="rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">{problem}</p>
	{/if}
{/snippet}

{#snippet discardButton()}
	<button type="button" class="btn danger" onclick={() => (confirming = true)}>
		{strings.review.discard}
	</button>
{/snippet}

{#if open.state === 'review'}
	<div class="main fill">
		{@render heading(strings.review.title)}
		{#if page.url.searchParams.has('long')}<p role="status">{strings.review.wasLong}</p>{/if}
		{#if open.hasAudio}<Player src={audio} levels={open.levels} seconds={open.seconds} />{/if}
		{#if open.errorCode === 'again-silent'}
			<p class="font-semibold" role="status">{strings.review.againSilent}</p>
		{:else if againFailed}
			<p class="font-semibold" role="status">{strings.review.againFailed(reason)}</p>
		{/if}
		{#if open.errorCode === 'no-speech' || (againFailed && !open.transcript)}
			<p>{strings.review.noSpeech}</p>
		{/if}
		{#if open.errorCode === 'cut' || open.cut}
			<p class="font-semibold text-error">{strings.review.cut}</p>
		{/if}
		{@render trouble()}
		<input type="hidden" name="version" form="save" value={version} />
		{#if stale}
			<p role="status">
				{strings.review.stale}
				<button
					type="button"
					class="textbtn"
					onclick={() => {
						dropDraft(open.id);
						showStored();
					}}>{strings.review.showStored}</button
				>
			</p>
		{:else if open.heardBy || open.other || open.hasAudio}
			<div class="model">
				<p class="small soft" role="status">
					{#if open.heardBy}{strings.speech.by(open.heardBy)}{/if}
				</p>
				{#if open.other}
					<button
						type="submit"
						class="textbtn small"
						form="save"
						formaction="{href}?/swap"
						disabled={sending}>{strings.review.showOther(open.other.heardBy)}</button
					>
				{:else if open.hasAudio}
					<button
						type="submit"
						class="textbtn small"
						form="save"
						formaction="{href}?/again"
						disabled={sending}>{strings.review.again(otherModel(open.heardBy))}</button
					>
				{/if}
			</div>
		{/if}
		<label class="sr-only" for="transcript">{strings.review.label}</label>
		<textarea
			class="edit"
			id="transcript"
			name="transcript"
			form="save"
			autocomplete="off"
			lang={open.language}
			readonly={sending}
			bind:value={text}
			oninput={() => keepDraft(open.id, text, open.transcript, version)}></textarea>
		{#if open.notes.owner}
			<p class="small">
				{strings.review.meantToAsk}
				<button
					type="submit"
					class="textbtn"
					form="save"
					formaction="{href}?/ask"
					disabled={sending || !text.trim()}>{strings.review.askInstead}</button
				>
			</p>
		{/if}
	</div>
	<form class="bar" id="save" method="POST" action="{href}?/save" use:enhance={send}>
		<p class="small soft" id="consequence">
			{open.notes.owner
				? strings.review.consequence(open.hasAudio)
				: strings.review.consequenceNoVault(open.hasAudio)}
		</p>
		<button
			type="submit"
			class="btn save"
			aria-describedby="consequence"
			disabled={sending || !text.trim()}
		>
			{open.notes.owner ? strings.review.create : strings.review.save}
		</button>
		{@render discardButton()}
	</form>
{:else if open.state === 'failed'}
	<div class="main stack">
		<div class="alert">
			<svelte:element this={level} class="t2" tabindex="-1">
				<Icon name="alert" size={24} />{strings.failed.title}
			</svelte:element>
			<p>{reason} {strings.failed.kept}</p>
		</div>
		{#if open.hasAudio}<Player src={audio} levels={open.levels} seconds={open.seconds} />{/if}
		{@render trouble()}
	</div>
	<div class="bar">
		<form method="POST" action="{href}?/retry" use:enhance={send}>
			<button type="submit" class="btn save wide" disabled={sending}>{strings.failed.retry}</button>
		</form>
		{@render discardButton()}
	</div>
{:else if open.state === 'approved'}
	<NotesPane
		{open}
		{href}
		{level}
		{send}
		{sending}
		{trouble}
		{ticked}
		ondiscard={() => (confirming = true)}
	/>
{:else}
	{@const t = strings.transcribing}
	{@const busy = open.state === 'transcribing'}
	<div class="main">
		{@render heading(open.other ? t.againTitle : busy ? t.title : t.queuedTitle)}
		<div class="mt-[18px] mb-3.5"><VoicePage levels={open.levels} /></div>
		<ol class="steps">
			<li>
				<span><Icon name="check" size={22} /></span>
				<div><strong>{t.uploaded}</strong></div>
			</li>
			{#if busy}
				<li>
					<span><Writing /></span>
					<div>
						<strong>{t.now}</strong>
						<p class="soft small">{t.started(open.busyFor + ticked)}</p>
					</div>
				</li>
			{:else}
				<li class="later">
					<span><Icon name="clock" /></span>
					<div>{t.next}</div>
				</li>
			{/if}
			<li class="later">
				<span><Icon name="pencil" /></span>
				<div>{t.yourTurn}</div>
			</li>
		</ol>
		<p class="mt-2.5">{open.errorCode === 'waiting' ? t.serviceDown : t.away}</p>
		{#if open.other}<p class="mt-2.5">{t.earlierKept}</p>{/if}
		<div class="mt-4">{@render trouble()}</div>
		{#if open.other}
			<form class="mt-2" method="POST" action="{href}?/back" use:enhance={send}>
				<button type="submit" class="btn" disabled={sending}>{t.backToEarlier}</button>
			</form>
		{/if}
		<div class="mt-2">
			<button type="button" class="textbtn danger" onclick={() => (confirming = true)}>
				{strings.review.discard}
			</button>
		</div>
	</div>
{/if}

{#if open.state !== 'approved' || open.notes.state === 'undone'}
	<form id="discard" method="POST" action="{href}?/discard" use:enhance={send}></form>
{/if}

{#if confirming}
	{@const c = strings.review.confirm}
	<Confirm title={c.title} text={c.text} no={c.no} onno={() => (confirming = false)}>
		{#snippet yes()}
			<button type="submit" class="btn danger" form="discard" disabled={sending}>{c.yes}</button>
		{/snippet}
	</Confirm>
{/if}
