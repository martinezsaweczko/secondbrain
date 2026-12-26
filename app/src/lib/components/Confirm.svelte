<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A confirmation: focus starts on the safe choice, Escape and a tap outside take it. */
	let {
		title,
		text,
		no,
		onno,
		away,
		yes
	}: {
		title: string;
		text: string;
		no: string;
		onno: () => void;
		/** Where the safe choice leads without JavaScript, when the confirmation is a page. */
		away?: string;
		/** The button that goes ahead. */
		yes: Snippet;
	} = $props();

	const id = $props.id();
	let dialog = $state<HTMLElement>();
	let safe = $state<HTMLElement>();
	$effect(() => {
		const before = document.activeElement as HTMLElement | null;
		safe?.focus();
		return () => before?.isConnected && before.focus();
	});

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') onno();
		if (event.key !== 'Tab') return;
		// the page behind stays out of reach
		const all = [...dialog!.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')];
		const next = event.shiftKey ? all.at(-1) : all[0];
		const last = event.shiftKey ? all[0] : all.at(-1);
		if (document.activeElement !== last && dialog!.contains(document.activeElement)) return;
		event.preventDefault();
		next?.focus();
	}
</script>

<svelte:window {onkeydown} />

<div class="veil" role="presentation" onclick={(e) => e.target === e.currentTarget && onno()}>
	<div
		class="dialog"
		bind:this={dialog}
		role="alertdialog"
		aria-modal="true"
		aria-labelledby="{id}-title"
		aria-describedby="{id}-text"
	>
		<h2 class="t2" id="{id}-title">{title}</h2>
		<p id="{id}-text">{text}</p>
		{@render yes()}
		{#if away}
			<!-- the safe choice has the focus, with or without JavaScript -->
			<!-- svelte-ignore a11y_autofocus -->
			<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved by who gives it -->
			<a
				class="btn"
				href={away}
				autofocus
				data-autofocus
				bind:this={safe}
				onclick={(event) => {
					event.preventDefault();
					onno();
				}}>{no}</a
			>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{:else}
			<button type="button" class="btn" bind:this={safe} onclick={onno}>{no}</button>
		{/if}
	</div>
</div>
