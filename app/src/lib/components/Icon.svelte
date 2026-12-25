<script lang="ts">
	const PATHS = {
		mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
		bubble:
			'<path d="M4 20v-8a8 8 0 1 1 8 8H4Z"/><path d="M9.8 10a2.3 2.3 0 1 1 3.3 2.1c-.8.4-1.1.9-1.1 1.6M12 16.3v.1"/>',
		back: '<path d="m14.5 5-7 7 7 7"/>',
		gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>'
	};

	let {
		name,
		size = 20,
		width = 2
	}: { name: keyof typeof PATHS; size?: number; width?: number } = $props();
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width={width}
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- the constant paths above -->
	{@html PATHS[name]}
</svg>
