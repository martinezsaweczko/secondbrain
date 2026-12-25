<script lang="ts">
	import { local } from '#lib/client/takes.svelte.ts';
	import { recorder, start } from '#lib/client/recorder.svelte.ts';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';

	/** `retry`: after the microphone was refused, only the button, asking again. */
	let { retry = false }: { retry?: boolean } = $props();

	const t = strings.dock;
	const label = $derived(retry ? t.retry : t.record);
	const starting = $derived(recorder.phase === 'starting');
</script>

<section class="dock" aria-label={t.label}>
	{#if !retry}
		<fieldset class="switch">
			<legend class="sr-only">{t.question}</legend>
			<label
				><input type="radio" name="mode" value="save" checked /><Icon name="mic" />{t.save}</label
			>
			<label class="off">
				<input type="radio" name="mode" value="ask" disabled aria-label={t.ask} />
				<Icon name="bubble" />{t.askShort}
			</label>
		</fieldset>
	{/if}
	<button
		type="button"
		class="key"
		disabled={local.userId === null || starting}
		aria-label={label}
		onclick={() => start(local.userId!)}
	>
		<Icon name="mic" size={68} width={1.8} />
	</button>
	<p class="say">{starting ? t.starting : label}</p>
	<p>{retry ? t.retryWhy : t.recordWhy}</p>
</section>
