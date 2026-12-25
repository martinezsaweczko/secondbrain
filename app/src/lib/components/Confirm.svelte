<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A confirmation: focus starts on the safe choice, Escape and a tap outside take it. */
	let {
		title,
		text,
		no,
		onno,
		yes
	}: {
		title: string;
		text: string;
		no: string;
		onno: () => void;
		/** The button that goes ahead. */
		yes: Snippet;
	} = $props();

	const id = $props.id();
	let safe = $state<HTMLButtonElement>();
	$effect(() => {
		const before = document.activeElement as HTMLElement | null;
		safe?.focus();
		return () => before?.isConnected && before.focus();
	});

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') onno();
	}
</script>

<svelte:window {onkeydown} />

<div class="veil" role="presentation" onclick={(e) => e.target === e.currentTarget && onno()}>
	<div
		class="dialog"
		role="alertdialog"
		aria-modal="true"
		aria-labelledby="{id}-title"
		aria-describedby="{id}-text"
	>
		<h2 class="t2" id="{id}-title">{title}</h2>
		<p id="{id}-text">{text}</p>
		{@render yes()}
		<button type="button" class="btn" bind:this={safe} onclick={onno}>{no}</button>
	</div>
</div>
