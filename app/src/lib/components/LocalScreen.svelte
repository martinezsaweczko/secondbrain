<script lang="ts">
	import { resolve } from '$app/paths';
	import { askTake, recorder } from '#lib/client/recorder.svelte.ts';
	import { discardTake, local, upload } from '#lib/client/takes.svelte.ts';
	import { duration } from '#lib/recording.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import VoicePage from './VoicePage.svelte';

	/** What only this device knows: the microphone failing, or a take that was cut short. */
	const screen = $derived(recorder.screen!);
	const take = $derived(
		screen.kind === 'interrupted' ? local.takes.find((t) => t.id === screen.id) : undefined
	);
	let confirming = $state(false);
	const question = $derived(screen.purpose === 'question');
	const close = () => (recorder.screen = null);
	const focus = (node: HTMLElement) => node.focus({ preventScroll: true });
</script>

<header class="top has-back">
	<a
		class="iconbtn back"
		href={question ? resolve('/ask') : resolve('/(save)')}
		aria-label={strings.nav.back}
		onclick={close}
	>
		<Icon name="back" size={24} />
	</a>
	<strong>{strings.microphone.bar}</strong>
	{#if screen.kind === 'interrupted'}
		<span class="grow"></span>
		{#if question}
			<span class="badge ask"><Icon name="bubble" size={18} />{strings.dock.ask}</span>
		{:else}
			<span class="badge"><Icon name="mic" size={18} />{strings.dock.save}</span>
		{/if}
	{/if}
</header>

{#if screen.kind !== 'interrupted' && screen.kind !== 'sending'}
	{@const t = strings.microphone[screen.kind]}
	<div class="main stack">
		<div class="alert" role="alert">
			<h1 class="t2" tabindex="-1" {@attach focus}><Icon name="alert" size={24} />{t.title}</h1>
			<p>{t.text}</p>
		</div>
		<ol class="howto">
			{#each t.steps as step (step)}<li><span>{step}</span></li>{/each}
		</ol>
	</div>
{:else if take}
	{@const time = duration(take.seconds)}
	<div class="main">
		<h1 class="t1" tabindex="-1" {@attach focus}>{strings.recording.stoppedAt(time)}</h1>
		<p class="mt-2 mb-[18px]">{strings.recording.interrupted(time)}</p>
		<VoicePage levels={take.levels} />
	</div>
	<div class="bar">
		<button
			type="button"
			class={['btn', question ? 'ask' : 'save']}
			onclick={() => {
				if (question) return askTake(take.id);
				// first: `take` is read from the screen that close() removes
				void upload(take.id);
				close();
			}}>{question ? strings.recording.askWith(time) : strings.recording.keep(time)}</button
		>
		<button type="button" class="btn danger" onclick={() => (confirming = true)}>
			{strings.review.discard}
		</button>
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
						void discardTake(take.id);
						close();
					}}>{c.yes}</button
				>
			{/snippet}
		</Confirm>
	{/if}
{/if}
