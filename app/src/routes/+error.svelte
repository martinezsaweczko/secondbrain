<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import PageHead from '#lib/components/PageHead.svelte';
	import { strings } from '#lib/strings.ts';

	const t = strings.errorPage;
	const title = $derived(page.status === 404 ? t.notFound : t.title);
</script>

<PageHead {title} />

<main class="stack mx-auto max-w-[420px] px-6 pt-16">
	<h1 class="t1" tabindex="-1">{title}</h1>
	<p>{t.text}</p>
	<a class="btn" href={resolve('/(save)')}>{t.home}</a>
</main>
