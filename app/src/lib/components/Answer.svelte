<script lang="ts">
	import { languageOf, parseAnswer, type Inline } from '#lib/answer.ts';
	import type { QuestionView } from '#lib/server/questions/view.ts';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';

	/** An answer and the notes it used. Everything in it is drawn as text, never as HTML. */
	let {
		answer,
		sources,
		growing = false,
		level = 'h2'
	}: {
		answer: string;
		sources: QuestionView['sources'];
		/** More of it is coming. */
		growing?: boolean;
		level?: 'h2' | 'h3';
	} = $props();
	const t = strings.answer;
	const id = $props.id();

	const blocks = $derived(parseAnswer(answer, sources.length, growing));
	const lang = $derived(languageOf(answer));

	// a date without a time: no time zone may move it to the day before
	const day = (date: string) => {
		const at = new Date(`${date}T00:00:00Z`);
		return isNaN(+at)
			? date
			: new Intl.DateTimeFormat(strings.locale, {
					day: 'numeric',
					month: 'short',
					year: 'numeric',
					timeZone: 'UTC'
				}).format(at);
	};

	function show(event: MouseEvent, n: number) {
		const source = document.getElementById(`${id}-${n}`);
		if (!source) return;
		// not a new step in the browser's history
		event.preventDefault();
		source.scrollIntoView({ block: 'nearest' });
		source.focus({ preventScroll: true });
	}
</script>

{#snippet inline(parts: Inline[])}
	{#each parts as part, i (i)}{#if part.kind === 'text'}{part.text}{:else if part.kind === 'bold'}<strong
				>{@render inline(part.parts)}</strong
			>{:else}<span class="whitespace-nowrap"
				>{part.word}{#each part.notes as n (n)}&nbsp;<a
						class="cite"
						href="#{id}-{n}"
						onclick={(event) => show(event, n)}><span class="sr-only">{t.note} </span>{n}</a
					>{/each}</span
			>{/if}{/each}
{/snippet}

{#snippet source(
	{ title, folder, date, excerpt, href }: QuestionView['sources'][number],
	n: number
)}
	<span class="cite">{n}</span>
	<span>
		<strong>{title}</strong><br />
		<span class="soft small">{folder || t.top}{date ? `, ${day(date)}` : ''}</span>
	</span>
	{#if href}<Icon name="out" />{/if}
	{#if excerpt}<span class="x" lang={languageOf(excerpt)}>{excerpt}</span>{/if}
	{#if href}<span class="sr-only">{t.openInObsidian}</span>{/if}
{/snippet}

<div class={['replied', sources.length > 0 && 'has-sources']}>
	<div class="answer" {lang}>
		{#each blocks as block, i (i)}
			{#if block.kind === 'p'}
				<p>{@render inline(block.parts)}</p>
			{:else if block.kind === 'ul'}
				<ul>
					{#each block.items as item, j (j)}<li>{@render inline(item)}</li>{/each}
				</ul>
			{:else}
				<ol start={block.start}>
					{#each block.items as item, j (j)}<li>{@render inline(item)}</li>{/each}
				</ol>
			{/if}
		{/each}
	</div>
	{#if sources.length}
		<div class="sources">
			<svelte:element this={level} class="t2">{t.sources}</svelte:element>
			<ol class="plain">
				{#each sources as s, i (i)}
					<li>
						{#if s.href}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another app -->
							<a class="src" id="{id}-{i + 1}" href={s.href}>{@render source(s, i + 1)}</a>
						{:else}
							<div class="src" id="{id}-{i + 1}" tabindex="-1">{@render source(s, i + 1)}</div>
						{/if}
					</li>
				{/each}
			</ol>
		</div>
	{/if}
</div>
