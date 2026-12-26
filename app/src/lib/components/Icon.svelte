<script lang="ts">
	const PATHS = {
		mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
		bubble:
			'<path d="M4 20v-8a8 8 0 1 1 8 8H4Z"/><path d="M9.8 10a2.3 2.3 0 1 1 3.3 2.1c-.8.4-1.1.9-1.1 1.6M12 16.3v.1"/>',
		ask: '<path d="M9.2 9.2a2.9 2.9 0 1 1 4.3 2.6c-1 .6-1.5 1.1-1.5 2.2M12 17.4v.1"/>',
		lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
		search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
		back: '<path d="m14.5 5-7 7 7 7"/>',
		check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
		alert: '<path d="M12 8v5M12 16.4v.1"/><circle cx="12" cy="12" r="9"/>',
		pencil: '<path d="m5 19 1-4L16.5 4.5l3 3L9 18l-4 1Z"/>',
		clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
		phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
		history: '<path d="M4.6 9A8 8 0 1 1 4 12M4 4.5V9h4.5M12 8v4.5l3 1.7"/>',
		play: '<path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor"/>',
		pause: '<path d="M8.5 6v12M15.5 6v12"/>',
		folder: '<path d="M3.5 18.5v-13h6l2 2.5h9v10.5h-17Z"/>',
		out: '<path d="M8 16 17 7M9.5 7H17v7.5"/>',
		undo: '<path d="M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11H9"/>',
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
