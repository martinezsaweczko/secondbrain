<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { focusNext } from '#lib/client/focus.ts';
	import { recorder, start } from '#lib/client/recorder.svelte.ts';
	import { local } from '#lib/client/takes.svelte.ts';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';

	/**
	 * `retry`: after the microphone was refused, only the button, asking again. `another`: after a
	 * question without an answer, a phone shows only the button.
	 */
	let { retry = false, another = false }: { retry?: boolean; another?: boolean } = $props();

	const t = strings.dock;
	// the address says which one it is, so that going back and reloading keep it
	const ask = $derived(!!page.route.id?.startsWith('/ask'));
	const off = $derived(ask && page.data.ownsVault === false);
	const label = $derived(
		off ? t.noVault : retry ? t.retry : another ? t.another : ask ? t.question : t.record
	);
	const why = $derived(off ? t.noVaultWhy : retry ? t.retryWhy : ask ? t.questionWhy : t.recordWhy);
	const starting = $derived(recorder.phase === 'starting');
	const id = $props.id();

	async function change(to: '/ask' | '/(save)') {
		recorder.screen = null;
		focusNext.selector = '.switch input:checked';
		await goto(resolve(to));
	}
</script>

<section class={['dock', ask && 'ask']} aria-label={t.label}>
	{#if !retry}
		<fieldset class={['switch', another && 'not-phone']} disabled={starting}>
			<legend class="sr-only">{t.choose}</legend>
			<label>
				<input
					type="radio"
					name="mode"
					value="save"
					autocomplete="off"
					checked={!ask}
					aria-describedby={ask ? undefined : `${id}-why`}
					onchange={() => change('/(save)')}
				/>
				<Icon name="mic" />{t.save}
			</label>
			<label>
				<input
					type="radio"
					name="mode"
					value="ask"
					autocomplete="off"
					checked={ask}
					aria-describedby={ask ? `${id}-why` : undefined}
					onchange={() => change('/ask')}
				/>
				<Icon name="bubble" />{t.ask}
			</label>
		</fieldset>
	{/if}
	<button
		type="button"
		class="key"
		disabled={local.userId === null || starting || off}
		aria-label={label}
		onclick={() => start(local.userId!, ask ? 'question' : 'note')}
	>
		{#if off}
			<Icon name="lock" size={48} />
		{:else if ask}
			<Icon name="ask" size={84} width={1.8} />
		{:else}
			<Icon name="mic" size={68} width={1.8} />
		{/if}
	</button>
	<p class="say">{starting ? t.starting : label}</p>
	<p id="{id}-why">{why}</p>
</section>
