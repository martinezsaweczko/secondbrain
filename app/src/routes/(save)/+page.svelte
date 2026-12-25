<script lang="ts">
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { say } from '#lib/client/takes.svelte.ts';
	import RecordingDetail from '#lib/components/RecordingDetail.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const done = $derived(page.url.searchParams.get('done'));
	// said by the app's one notice: this pane is hidden on a phone
	$effect(() => {
		const notice =
			done === 'saved'
				? strings.review.saved
				: done === 'discarded'
					? strings.review.discarded
					: '';
		if (notice) untrack(() => say(notice));
	});
</script>

{#if data.open}
	{#key data.open.id}
		<RecordingDetail open={data.open} home />
	{/key}
{:else}
	<div class="top"></div>
	<div class="main">
		<h2 class="t1">{strings.nothingOpen.title}</h2>
		<p class="soft mt-2">{strings.nothingOpen.text}</p>
	</div>
{/if}
