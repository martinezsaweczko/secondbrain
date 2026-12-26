<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import { local, say, type LocalTake } from '#lib/client/takes.svelte.ts';
	import { duration } from '#lib/recording.ts';
	import type { OpenQuestion } from '#lib/server/questions/open.ts';
	import { strings } from '#lib/strings.ts';
	import HeldTake from './HeldTake.svelte';
	import Icon from './Icon.svelte';
	import LocalTime from './LocalTime.svelte';
	import Writing from './Writing.svelte';

	/** The questions that are not over: `held` are only on this device, `open` on the server. */
	let { held, open, owner }: { held: LocalTake[]; open: OpenQuestion[]; owner: boolean } = $props();
	const t = strings.ask;
	const EVERY_MS = 3000;

	// what the page loaded with, then what each look finds
	let now = $derived(open);
	const working = $derived(now.filter((q) => q.state !== 'failed'));
	const failed = $derived(now.filter((q) => q.state === 'failed'));

	const name = (q: OpenQuestion) => q.text ?? strings.list.question(duration(q.seconds));
	const href = (q: OpenQuestion) => resolve('/ask/[id]', { id: q.id });

	/** A spoken one that is no question any more was too long for one. */
	const gone = async (q: OpenQuestion) =>
		(await fetch(resolve('/api/questions/[id]', { id: q.id }))).status === 404;

	async function look() {
		if (document.visibilityState !== 'visible') return;
		try {
			const response = await fetch(resolve('/api/questions'));
			// signed out, or blocked: let the server say so
			if (response.status === 401 || response.status === 403) return location.reload();
			if (!response.ok) return;
			const found = (await response.json()) as { userId: number; open: OpenQuestion[] };
			if (found.userId !== local.userId) return location.reload();
			const left = working.filter((q) => !found.open.some((o) => o.id === q.id));
			now = found.open;
			if (left.length === 1 && left[0].text === null && (await gone(left[0]))) say(t.wasLong);
			else if (left.length) say(t.finished(left.length));
		} catch {
			// no connection: try again next time
		}
	}
	const busy = $derived(working.length > 0);
	$effect(() => {
		if (!busy) return;
		const timer = setInterval(() => untrack(look), EVERY_MS);
		return () => clearInterval(timer);
	});
</script>

<svelte:document onvisibilitychange={() => busy && look()} />

{#snippet row(q: OpenQuestion)}
	<li class="need">
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
		<a class="ttl" href={href(q)}>{name(q)}</a>
		<span class="act">
			{#if q.state === 'failed' && owner && q.errorCode !== 'no-speech'}
				<form method="POST" action="{href(q)}?/again" use:enhance>
					<button type="submit" class="btn sm" aria-label="{strings.list.retry}: {name(q)}">
						{strings.list.retry}
					</button>
				</form>
			{:else}
				<a class="btn sm" href={href(q)} aria-label="{strings.list.open} {name(q)}">
					{strings.list.open}
				</a>
			{/if}
		</span>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<span class="meta">
			{#if q.state === 'failed'}
				<span class="st err">
					<Icon name="alert" size={17} />{q.errorCode === 'no-speech'
						? strings.askFailed.silentTitle
						: t.notHeard}
				</span>
			{:else if q.state === 'transcribing' || q.state === 'answering'}
				<span class="st">
					<Writing />{q.state === 'answering'
						? strings.asking.reading
						: strings.asking.transcribing}
				</span>
			{:else}
				<span class="st">
					<Icon name="clock" size={17} />{q.state === 'queued'
						? strings.asking.queued
						: strings.asking.hearingQueued}
				</span>
			{/if}
			<span class="tabular-nums"><LocalTime iso={q.at} time /></span>
		</span>
	</li>
{/snippet}

{#if held.length || failed.length}
	<section class="group asking mt-[22px]">
		<h2 class="t2">{t.needsYou}</h2>
		<ul class="sheet">
			{#each held as take (take.id)}<HeldTake {take} />{/each}
			{#each failed as q (q.id)}{@render row(q)}{/each}
		</ul>
	</section>
{/if}
{#if working.length}
	<section class="group asking mt-[22px]">
		<h2 class="t2">{t.working}</h2>
		<ul class="sheet">
			{#each working as q (q.id)}{@render row(q)}{/each}
		</ul>
	</section>
{/if}
