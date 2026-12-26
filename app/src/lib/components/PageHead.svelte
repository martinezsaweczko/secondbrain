<script lang="ts">
	import { strings } from '#lib/strings.ts';

	let {
		title,
		tone = 'ground'
	}: {
		title: string;
		/** What the top of the screen is painted in: the browser's bar matches it. */
		tone?: 'ground' | 'field' | 'ask';
	} = $props();

	const COLOURS = {
		ground: ['#f1f4f7', '#0e1318'],
		field: ['#0b4dbf', '#0d2657'],
		ask: ['#f5b81c', '#3a2b06']
	};
</script>

<svelte:head>
	<title>{title} · {strings.appName}</title>
	<meta name="theme-color" content={COLOURS[tone][0]} media="(prefers-color-scheme: light)" />
	<meta name="theme-color" content={COLOURS[tone][1]} media="(prefers-color-scheme: dark)" />
</svelte:head>
