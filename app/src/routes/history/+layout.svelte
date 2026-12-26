<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { came } from '#lib/client/came.ts';
	import { deleting } from '#lib/client/deleting.ts';
	import { say } from '#lib/client/takes.svelte.ts';
	import BackBar from '#lib/components/BackBar.svelte';
	import HistoryList from '#lib/components/HistoryList.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { strings } from '#lib/strings.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const home = $derived(page.route.id === '/history');
	let back = $state<typeof came.from>('/(save)');
	onMount(() => (back = came.from));
	let bare = $state(false);
	let entries = $state<HistoryList>();

	// which entry a wide screen shows beside the list
	let beside = $state<string>();
	$effect(() => {
		const entry = page.data.entry as Promise<{ id: string } | null> | { id: string } | null;
		let left = false;
		void Promise.resolve(entry).then((found) => {
			if (!left) beside = found?.id;
		});
		return () => (left = true);
	});

	deleting.provide(async (id) => {
		entries?.drop(id);
		// its page is gone, so Back must not lead to it
		await goto(resolve('/history'), { replaceState: true, invalidate: ['app:entry'] });
		say(strings.history.deleted);
	});
</script>

<Shell atHome={home} alone={home && bare}>
	{#snippet list()}
		<BackBar to={back} label={strings.nav.home} />
		<HistoryList
			bind:this={entries}
			bind:bare
			first={data.first}
			asked={{ find: data.find, after: data.after }}
			months={data.months}
			current={home ? beside : page.params.id}
			{home}
		/>
	{/snippet}
	{@render children()}
</Shell>

{#if page.url.searchParams.get('done') === 'deleted'}
	<p class="toast" role="status">{strings.history.deleted}</p>
{/if}
