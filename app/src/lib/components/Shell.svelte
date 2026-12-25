<script lang="ts">
	import type { Snippet } from 'svelte';
	import Dock from './Dock.svelte';

	let {
		header,
		children,
		phoneDock = false,
		inert = false
	}: {
		header: Snippet;
		children: Snippet;
		/** The dock is on every screen on desktop; on a phone only where recording is the job. */
		phoneDock?: boolean;
		/** While a confirmation is open the rest of the page cannot be reached. */
		inert?: boolean;
	} = $props();
</script>

<div class={['shell', !phoneDock && 'no-phone-dock']} {inert}>
	<div class="pane">
		{@render header()}
		<main class="main">{@render children()}</main>
	</div>
	<Dock />
</div>
