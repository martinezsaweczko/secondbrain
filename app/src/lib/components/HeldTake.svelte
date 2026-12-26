<script lang="ts">
	import { isQuestion } from '#lib/client/device.ts';
	import { askTake } from '#lib/client/recorder.svelte.ts';
	import { discardTake, upload, type LocalTake } from '#lib/client/takes.svelte.ts';
	import { duration } from '#lib/recording.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';

	/** A recording that only this device has, uploading or not. A question can only be asked. */
	let { take }: { take: LocalTake } = $props();
	const t = strings.list;

	const time = $derived(duration(take.seconds));
	const question = $derived(isQuestion(take));
	const name = $derived(question ? t.question(time) : t.recording(time));
	let discarding = $state(false);
</script>

<li class="need">
	{#if take.progress !== null}
		<strong class="whole">{name}</strong>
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
	{:else}
		{#if take.state === 'interrupted'}
			<strong class="whole">{question ? name : strings.recording.stoppedAt(time)}</strong>
			<span class="whole st err"><Icon name="alert" size={17} />{t.uploadFailed}</span>
		{:else}
			<strong class="whole">{name}</strong>
			<span class="whole st err" role="alert">
				<Icon name="alert" size={17} />{t.uploadFailed}
			</span>
			{#if take.problem}<p class="small whole">{take.problem}</p>{/if}
		{/if}
		<p class="small whole">{t.safe}</p>
		<div class="acts">
			{#if question}
				<button type="button" class="btn ask sm" onclick={() => askTake(take.id)}>
					{take.state === 'interrupted' ? strings.recording.askWith(time) : t.tryAgain}
				</button>
			{:else}
				<button type="button" class="btn save sm" onclick={() => upload(take.id)}>
					{take.state === 'interrupted' ? strings.recording.keep(time) : t.tryAgain}
				</button>
			{/if}
			<button type="button" class="btn sm danger" onclick={() => (discarding = true)}>
				{t.discard}
			</button>
		</div>
	{/if}
	{#if discarding}
		{@const d = strings.review.confirm}
		<Confirm title={d.title} text={t.discardLocal} no={d.no} onno={() => (discarding = false)}>
			{#snippet yes()}
				<button type="button" class="btn danger" onclick={() => discardTake(take.id)}>
					{d.yes}
				</button>
			{/snippet}
		</Confirm>
	{/if}
</li>
