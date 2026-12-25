<script lang="ts">
	import type { Snippet } from 'svelte';
	import { recorder } from '#lib/client/recorder.svelte.ts';
	import Dock from './Dock.svelte';
	import Recorder from './Recorder.svelte';

	let {
		header,
		children,
		list,
		atHome = false,
		alone = false,
		phoneDock = false,
		retry = false,
		inert = false
	}: {
		header?: Snippet;
		children: Snippet;
		/** With a list there are two panes; a phone shows one of them. */
		list?: Snippet;
		atHome?: boolean;
		/** Nothing to open yet: the list has the whole width. */
		alone?: boolean;
		/** The dock is on every screen on desktop; on a phone only where recording is the job. */
		phoneDock?: boolean;
		retry?: boolean;
		/** While a confirmation is open the rest of the page cannot be reached. */
		inert?: boolean;
	} = $props();

	const recording = $derived(recorder.phase === 'recording' || recorder.phase === 'paused');
</script>

<div
	class={[
		'shell',
		list && ['duo', atHome ? 'at-home' : 'at-detail', alone && 'alone'],
		!phoneDock && !recording && 'no-phone-dock',
		recording && 'is-recording'
	]}
	{inert}
>
	{#if list}
		<div class="pane list" inert={recording}>{@render list()}</div>
		<div class="pane detail" inert={recording}>{@render children()}</div>
	{:else}
		<div class="pane" inert={recording}>
			{@render header?.()}
			<main class="main">{@render children()}</main>
		</div>
	{/if}
	{#if recording}<Recorder />{:else}<Dock {retry} />{/if}
</div>
