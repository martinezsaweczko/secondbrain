<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import BackBar from '#lib/components/BackBar.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import SignOut from '#lib/components/SignOut.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const t = strings.settings;
</script>

<PageHead title={t.title} />

<Shell>
	{#snippet header()}
		<BackBar
			to={page.url.searchParams.get('from') === 'ask' ? '/ask' : '/(save)'}
			label={strings.nav.home}
		/>
	{/snippet}
	<h1 class="t1" tabindex="-1">{t.title}</h1>

	{#if data.waiting !== null}
		<section class="set">
			<div>
				<h2 class="t2">{t.people}</h2>
				<p class="small soft help">{t.peopleHelp}</p>
			</div>
			<div class="body">
				<p class="mb-3">{t.waiting(data.waiting)}</p>
				<a class="btn sm" href={resolve('/admin/people')}>{t.managePeople}</a>
			</div>
		</section>
	{/if}

	{#if data.obsidian}
		<section class="set">
			<div>
				<h2 class="t2">{t.obsidian}</h2>
				<p class="small soft help">{t.obsidianHelp}</p>
			</div>
			<div class="body">
				<a class="btn sm" href={resolve('/admin/obsidian')}>{t.manageObsidian}</a>
			</div>
		</section>
	{/if}

	<section class="set">
		<div><h2 class="t2">{t.account}</h2></div>
		<div class="body">
			<p class="mb-3 break-words">{data.email}</p>
			<SignOut action={resolve('/logout')}>
				<button type="submit" class="btn sm">{t.signOut}</button>
			</SignOut>
			<SignOut action={resolve('/logout/all')} class="mt-4">
				<button type="submit" class="btn sm danger" aria-describedby="everywhere-help">
					{t.signOutEverywhere}
				</button>
				<p class="small soft mt-1.5" id="everywhere-help">{t.signOutEverywhereHelp}</p>
			</SignOut>
		</div>
	</section>
</Shell>
