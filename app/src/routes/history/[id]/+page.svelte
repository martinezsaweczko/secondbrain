<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { deleting } from '#lib/client/deleting.ts';
	import PageHead from '#lib/components/PageHead.svelte';
	import PastEntry from '#lib/components/PastEntry.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const ondeleted = deleting.use();
	const entry = $derived(data.entry);
	let asking = $derived(data.confirm);

	function onconfirm(now: boolean) {
		asking = now;
		// opened by its address: the next reload must not ask again
		if (!now && data.confirm) {
			void goto(resolve('/history/[id]', { id: entry.id }), { replaceState: true });
		}
	}
</script>

<PageHead
	title={strings.history.kinds[entry.kind]}
	tone={entry.kind === 'question' ? 'ask' : 'ground'}
/>

{#key entry.id}
	<main class="open">
		<PastEntry {entry} {asking} refused={form} {onconfirm} ondeleted={() => ondeleted(entry.id)} />
	</main>
{/key}
