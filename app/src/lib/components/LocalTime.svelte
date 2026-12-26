<script lang="ts">
	import { onMount } from 'svelte';
	import { strings } from '#lib/strings.ts';

	/** A date in the reader's own time zone; the server's (UTC) stands in until the page runs. */
	let {
		iso,
		time = false,
		long = false
	}: {
		iso: string;
		time?: boolean;
		/** The whole date, and the time. */
		long?: boolean;
	} = $props();

	let zone = $state<string | undefined>('UTC');
	let now = $state<Date | null>(null);
	onMount(() => {
		zone = undefined;
		now = new Date();
	});

	const text = $derived.by(() => {
		const date = new Date(iso);
		const format = (options: Intl.DateTimeFormatOptions) =>
			new Intl.DateTimeFormat(strings.locale, { ...options, timeZone: zone }).format(date);
		const day = { day: 'numeric', month: 'short' } as const;
		if (long) {
			const whole = { day: 'numeric', month: 'long', year: 'numeric' } as const;
			return `${format(whole)}, ${format({ hour: '2-digit', minute: '2-digit' })}`;
		}
		if (!time) return format(day);
		const isToday = now && date.toDateString() === now.toDateString();
		return `${isToday ? strings.people.today : format(day)}, ${format({ hour: '2-digit', minute: '2-digit' })}`;
	});
</script>

<time datetime={iso}>{text}</time>
