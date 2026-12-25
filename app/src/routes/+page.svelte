<script lang="ts">
	import { resolve } from '$app/paths';
	import Brand from '#lib/components/Brand.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { strings } from '#lib/strings.ts';
</script>

<PageHead title={strings.nav.home} />

<Shell phoneDock>
	{#snippet header()}
		<header class="top">
			<span class="text-save"><Brand /></span>
			<span class="grow"></span>
			<a class="iconbtn" href={resolve('/settings')} aria-label={strings.nav.settings}>
				<Icon name="gear" size={24} />
			</a>
		</header>
	{/snippet}
	<div class="stack max-w-[660px]">
		<h1 class="t1" tabindex="-1">{strings.home.title}</h1>
		<p>{strings.home.text}</p>
	</div>
</Shell>
