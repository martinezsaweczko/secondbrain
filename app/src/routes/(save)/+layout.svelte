<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { came } from '#lib/client/came.ts';
	import { recorder } from '#lib/client/recorder.svelte.ts';
	import { forget, local, say } from '#lib/client/takes.svelte.ts';
	import Brand from '#lib/components/Brand.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import LocalScreen from '#lib/components/LocalScreen.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import RecordingList from '#lib/components/RecordingList.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { stamp } from '#lib/recording.ts';
	import { strings } from '#lib/strings.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	$effect(() => {
		came.from = '/(save)';
	});

	const screen = $derived(recorder.screen?.purpose === 'note' ? recorder.screen : null);
	const home = $derived(page.route.id === '/(save)' && !screen);
	const problem = $derived(screen && screen.kind !== 'interrupted');
	const busy = $derived(
		data.items.some(
			(i) =>
				i.state === 'uploaded' ||
				i.state === 'transcribing' ||
				(i.notesState && ['queued', 'writing', 'undoing'].includes(i.notesState))
		)
	);
	const title = $derived(
		local.takes.some((t) => t.progress !== null)
			? strings.list.uploading
			: data.items.some(
						(i) => i.state === 'review' || i.state === 'failed' || i.notesState === 'failed'
				  ) || local.takes.length
				? strings.list.needsYou
				: busy
					? strings.list.working
					: strings.nav.home
	);

	$effect(() => {
		void forget(data.known);
	});

	// Ask where things stand without loading the page: a failed request then changes nothing.
	async function look() {
		if (document.visibilityState !== 'visible') return;
		try {
			const response = await fetch(resolve('/api/recordings'));
			// signed out, or blocked: let the server say so
			if (response.status === 401 || response.status === 403) return location.reload();
			if (!response.ok) return;
			const now = (await response.json()) as { userId: number; stamp: string };
			if (now.userId !== local.userId) return location.reload();
			if (now.stamp !== stamp(data.items)) await invalidate('app:recordings');
		} catch {
			// no connection: try again next time
		}
	}

	$effect(() => {
		if (!busy) return;
		const timer = setInterval(look, 3000);
		return () => clearInterval(timer);
	});

	let ready = new Set<string>();
	let written = new Set<string>();
	let first = true;
	$effect(() => {
		const now = new Set(data.items.filter((i) => i.state === 'review').map((i) => i.id));
		if (!first && [...now].some((id) => !ready.has(id))) say(strings.list.becameReady);
		ready = now;
		const done = new Set(data.items.filter((i) => i.notesState === 'done').map((i) => i.id));
		if (!first && [...done].some((id) => !written.has(id))) say(strings.list.becameNotes);
		written = done;
		first = false;
	});
</script>

<svelte:document onvisibilitychange={look} />

<PageHead {title} />

<Shell
	atHome={home}
	alone={home && !data.items.length && !local.takes.length}
	phoneDock={home || !!problem}
	retry={!!problem}
>
	{#snippet list()}
		<header class="top">
			<span class="text-save"><Brand /></span>
			<span class="grow"></span>
			<a class="histbtn" href={resolve('/history')}>
				<Icon name="history" size={22} /><span>{strings.nav.history}</span>
			</a>
			<a class="iconbtn" href={resolve('/settings')} aria-label={strings.nav.settings}>
				<Icon name="gear" size={24} />
			</a>
		</header>
		<!-- one main per page: the list at home, else the open pane -->
		<svelte:element this={home ? 'main' : 'div'} class="main">
			<RecordingList items={data.items} {home} owner={data.ownsVault} />
		</svelte:element>
	{/snippet}
	<svelte:element this={home ? 'div' : 'main'} class="open">
		{#if screen}<LocalScreen />{:else}{@render children()}{/if}
	</svelte:element>
</Shell>
