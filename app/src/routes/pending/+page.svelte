<script lang="ts">
	import { resolve } from '$app/paths';
	import Gate from '#lib/components/Gate.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const t = strings.pending;
</script>

<PageHead title={t.title} tone="field" />

<Gate title={t.title} signedInAs={t.signedInAs} email={data.email} text={t.text}>
	<a class="btn wide" href={resolve('/pending')} data-sveltekit-reload>{t.check}</a>
</Gate>
