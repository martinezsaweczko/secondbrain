<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { prefersReducedMotion } from 'svelte/motion';
	import { follow } from '#lib/client/follow.ts';
	import PageHead from '#lib/components/PageHead.svelte';
	import QuestionDetail from '#lib/components/QuestionDetail.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { settled, stageOf } from '#lib/question.ts';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// what the page loaded with, then what each look finds
	let q = $derived(data.question);
	let leaving = $state(false);
	const id = $derived(q.id);
	const going = $derived(!settled(q) && !leaving);

	$effect(() => {
		if (!going) return;
		return follow(resolve('/api/questions/[id]', { id }), {
			show: (now) => (q = now),
			// the server says it better than this page could
			gone: () => void invalidate('app:question'),
			out: () => location.reload()
		});
	});

	const whole = $derived(prefersReducedMotion.current);
	const stage = $derived(stageOf(q, whole));
	const done = $derived(stage === 'answer' || stage === 'answering' || stage === 'none');
</script>

<PageHead title={done ? strings.answer.title : strings.asking.question} tone="ask" />

<Shell
	flood={stage === 'hearing' || stage === 'searching'}
	phoneDock={stage === 'none' || stage === 'failed'}
	another={stage === 'none' || stage === 'failed'}
>
	{#snippet open()}
		{#key id}
			<QuestionDetail {q} {whole} onleave={(now) => (leaving = now)} />
		{/key}
	{/snippet}
</Shell>
