<script lang="ts">
	import Gate from '#lib/components/Gate.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const t = strings.blocked;
</script>

<PageHead title={t.title} />

<Gate off title={t.title} signedInAs={t.signedInAs} email={data.email} text={t.text} />
