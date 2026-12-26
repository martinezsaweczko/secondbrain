<script lang="ts">
	import { deleting } from '#lib/client/deleting.ts';
	import PageHead from '#lib/components/PageHead.svelte';
	import PastEntry from '#lib/components/PastEntry.svelte';
	import type { EntryView } from '#lib/server/history/view.ts';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const ondeleted = deleting.use();
	let asking = $state<string | null>(null);
</script>

<PageHead title={strings.history.title} />

{#snippet beside(entry: EntryView | null)}
	{#if entry}
		{#key entry.id}
			<div class="open">
				<PastEntry
					{entry}
					home
					asking={asking === entry.id}
					onconfirm={(now) => (asking = now ? entry.id : null)}
					ondeleted={() => ondeleted(entry.id)}
				/>
			</div>
		{/key}
	{/if}
{/snippet}

{#if data.entry instanceof Promise}
	{#await data.entry then entry}{@render beside(entry)}{/await}
{:else}
	{@render beside(data.entry)}
{/if}
