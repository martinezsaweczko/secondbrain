<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import './layout.css';

	let { children } = $props();

	// On each new screen focus goes to the safe choice of a confirmation, else to the heading.
	afterNavigate(({ type }) => {
		if (type === 'enter') return;
		const target =
			document.querySelector<HTMLElement>('[data-autofocus]') ??
			document.querySelector<HTMLElement>('h1[tabindex]');
		target?.focus({ preventScroll: true });
	});
</script>

{@render children()}
