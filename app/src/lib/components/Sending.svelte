<script lang="ts">
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import { askTake, recorder } from '#lib/client/recorder.svelte.ts';
	import { discardTake, local } from '#lib/client/takes.svelte.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import VoicePage from './VoicePage.svelte';
	import Writing from './Writing.svelte';

	/** A spoken question that this device is sending, or could not send. */
	let { id }: { id: string } = $props();
	const t = strings.asking;

	const take = $derived(local.takes.find((take) => take.id === id));
	// gone from this device once the server has it, a moment before its page opens
	const levels = untrack(() => take?.levels ?? '');
	const problem = $derived(take?.progress === null ? take.problem : null);
	let confirming = $state(false);
	const focus = (node: HTMLElement) => node.focus({ preventScroll: true });
</script>

<div class="qhead">
	<header class="top has-back">
		<a
			class="iconbtn"
			href={resolve('/ask')}
			aria-label={strings.nav.back}
			onclick={() => (recorder.screen = null)}
		>
			<Icon name="back" size={24} />
		</a>
		<strong>{t.question}</strong>
	</header>
	<h1 class="t1" tabindex="-1" {@attach focus}>
		{problem ? strings.asking.notSent : t.sendingTitle}
	</h1>
</div>
<div class="main">
	{#if problem}
		<div class="alert narrow mt-3.5" role="alert">
			<h2 class="t2"><Icon name="alert" size={24} />{strings.list.uploadFailed}</h2>
			<p>{problem} {strings.list.safe}</p>
			<div class="acts">
				<button type="button" class="btn ink sm" onclick={() => askTake(id)}>
					{strings.list.tryAgain}
				</button>
				<button type="button" class="btn sm danger" onclick={() => (confirming = true)}>
					{strings.review.discard}
				</button>
			</div>
		</div>
	{/if}
	<div class="voice"><VoicePage {levels} rowHeight={38} /></div>
	{#if !problem}
		<ol class="steps">
			<li>
				<span><Writing /></span>
				<div>
					<strong>{t.sending}</strong>
					<div
						class="meter"
						role="progressbar"
						aria-label={strings.list.progress}
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={take?.progress ?? 100}
					>
						<i style:width="{take?.progress ?? 100}%"></i>
					</div>
				</div>
			</li>
			<li class="later">
				<span><Icon name="pencil" /></span>
				<div>{t.transcribeNext}</div>
			</li>
			<li class="later">
				<span><Icon name="search" /></span>
				<div>{t.searchNext}</div>
			</li>
		</ol>
		<p class="mt-3">{t.keepOpen}</p>
	{/if}
</div>

{#if confirming}
	{@const c = strings.review.confirm}
	<Confirm
		title={c.title}
		text={strings.list.discardLocal}
		no={c.no}
		onno={() => (confirming = false)}
	>
		{#snippet yes()}
			<button
				type="button"
				class="btn danger"
				onclick={() => {
					void discardTake(id);
					recorder.screen = null;
				}}>{c.yes}</button
			>
		{/snippet}
	</Confirm>
{/if}
