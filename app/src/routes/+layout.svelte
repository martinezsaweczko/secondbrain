<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { focusNext } from '#lib/client/focus.ts';
	import { recorder } from '#lib/client/recorder.svelte.ts';
	import { local, openTakes } from '#lib/client/takes.svelte.ts';
	import type { LayoutProps } from './$types';
	import './layout.css';

	let { data, children }: LayoutProps = $props();

	$effect(() => {
		void openTakes(data.userId);
		recorder.maxMinutes = data.maxMinutes;
	});

	// leaving now would cut the recording or the upload short
	function onbeforeunload(event: BeforeUnloadEvent) {
		if (recorder.phase !== 'idle' || local.takes.some((t) => t.progress !== null)) {
			event.preventDefault();
		}
	}

	// On each new screen focus goes to the safe choice of a confirmation, else to the heading.
	afterNavigate(({ type }) => {
		if (type === 'enter') return;
		const { selector } = focusNext;
		focusNext.selector = null;
		const target =
			(selector && document.querySelector<HTMLElement>(selector)) ||
			(document.querySelector<HTMLElement>('[data-autofocus]') ??
				document.querySelector<HTMLElement>('h1[tabindex]'));
		target?.focus({ preventScroll: true });
	});
</script>

<svelte:window {onbeforeunload} />

{@render children()}

<!-- there before it has anything to say, so that screen readers hear it -->
<div role="status">
	{#if local.notice.n}
		{#key local.notice.n}
			<p class="toast">{local.notice.text}</p>
		{/key}
	{/if}
</div>
