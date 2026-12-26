<script lang="ts">
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount, tick, untrack } from 'svelte';
	import { languageOf } from '#lib/answer.ts';
	import { calendar } from '#lib/calendar.ts';
	import { focusNext } from '#lib/client/focus.ts';
	import { keepShelf, takeShelf } from '#lib/client/shelf.ts';
	import { local } from '#lib/client/takes.svelte.ts';
	import type { Period } from '#lib/history.ts';
	import type { PageView, Row } from '#lib/server/history/view.ts';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';
	import Writing from './Writing.svelte';

	/**
	 * The list, with its search. It takes the first page from the server and then looks after
	 * itself: opening an entry beside it, or deleting one, does not lose the place in it.
	 */
	let {
		first,
		asked,
		months,
		current,
		home,
		bare = $bindable(false)
	}: {
		first: PageView | null | Promise<PageView | null>;
		/** What the address asked for: only without JavaScript. */
		asked: { find: string; after: string };
		months: Period;
		/** The open entry. */
		current: string | undefined;
		/** This list is the screen, so it has the page's heading. */
		home: boolean;
		/** Nothing to open: no entries, and no search that hides them. */
		bare?: boolean;
	} = $props();
	const t = strings.history;
	const DELAY_MS = 300;

	const start = untrack(() => (first instanceof Promise ? undefined : first));
	let entries = $state.raw<Row[]>(start?.entries ?? []);
	let next = $state<string | null>(start?.next ?? null);
	let status = $state<'loading' | 'failed' | 'ready'>(
		start === undefined ? 'loading' : start ? 'ready' : 'failed'
	);
	let older = $state<'' | 'loading' | 'failed'>('');
	/** As typed, and as the entries on screen were looked for. */
	let find = $state(untrack(() => asked.find));
	let shown = $state(untrack(() => asked.find.trim()));
	let after = $state(untrack(() => asked.after));
	let said = $state('');

	let zone = $state<string | undefined>('UTC');
	let now = $state(new Date());
	let mounted = $state(false);
	onMount(() => {
		zone = undefined;
		now = new Date();
		mounted = true;
		if (!home) rowOf(current)?.scrollIntoView({ block: 'nearest' });
	});
	// without JavaScript an entry's address brings the search along, for the list beside it
	const query = $derived.by(() => {
		if (mounted) return '';
		const given = Object.entries(asked).filter(([, value]) => value);
		return given.length ? `?${new URLSearchParams(given)}` : '';
	});

	const groups = $derived.by(() => {
		const place = calendar(now, zone);
		const all: { name: string; rows: { e: Row; when: string }[] }[] = [];
		for (const e of entries) {
			const { group, when } = place(new Date(e.at));
			if (all.at(-1)?.name !== group) all.push({ name: group, rows: [] });
			all.at(-1)!.rows.push({ e, when });
		}
		return all;
	});
	const about = (e: Row) => {
		const what =
			e.kind === 'question'
				? e.result === 'nothing'
					? t.nothingFound
					: e.result === 'failed'
						? t.noAnswer
						: t.used(e.notes)
				: e.result === 'undone'
					? t.undone
					: t.notes(e.notes);
		return `${t.kinds[e.kind]}, ${what}`;
	};

	$effect(() => {
		bare = status === 'ready' && !entries.length && !shown && !after;
	});

	let box = $state<HTMLElement>();
	let input = $state<HTMLInputElement>();
	let looking: AbortController | undefined;
	const rowOf = (id = '') => box?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(id)}"]`);

	/** Null when it did not work; undefined when a later look took its place. */
	async function look(body: { find: string; after?: string; size?: number }) {
		looking?.abort();
		const mine = (looking = new AbortController());
		try {
			const response = await fetch(resolve('/api/history'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
				signal: AbortSignal.any([mine.signal, AbortSignal.timeout(15_000)])
			});
			// signed out, or blocked: let the server say so
			if (response.redirected || response.status === 401 || response.status === 403) {
				location.reload();
				return undefined;
			}
			if (!response.ok) throw new Error('refused');
			const page = (await response.json()) as PageView & { userId: number };
			if (mine !== looking) return undefined;
			if (page.userId !== local.userId) {
				location.reload();
				return undefined;
			}
			return page;
		} catch {
			return mine === looking ? null : undefined;
		}
	}

	/** Looks from the start: for other words, or again. The old entries stay until it answers. */
	async function search(size?: number) {
		clearTimeout(timer);
		const words = find.trim();
		older = '';
		if (status === 'failed') status = 'loading';
		const page = await look({ find: words, size });
		if (page === undefined) return;
		if (page === null) {
			status = 'failed';
			return;
		}
		({ entries, next } = page);
		shown = words;
		after = '';
		status = 'ready';
		if (size === undefined && box) box.scrollTop = 0;
		if (words) said = t.found(entries.length, next !== null);
		else said = '';
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	function oninput() {
		clearTimeout(timer);
		timer = setTimeout(search, DELAY_MS);
	}
	function clear() {
		find = '';
		void search();
		input?.focus();
	}

	async function more(event: Event) {
		event.preventDefault();
		if (!next || older === 'loading') return;
		older = 'loading';
		const from = entries.length;
		const page = await look({ find: shown, after: next });
		if (page === undefined) return;
		// whoever went elsewhere in the meantime is not pulled back
		const waiting = !document.activeElement || document.activeElement === document.body;
		if (page === null) older = 'failed';
		else {
			entries = [...entries, ...page.entries];
			next = page.next;
			older = '';
			said = t.olderLoaded;
		}
		await tick();
		if (!waiting) return;
		if (page) box?.querySelectorAll<HTMLElement>('.hrow')[from]?.focus();
		else box?.querySelector<HTMLElement>('.more button')?.focus();
	}

	/** It was deleted: the rest stays as it is. */
	export function drop(id: string) {
		entries = entries.filter((e) => e.id !== id);
		if (!entries.length && next) void search();
	}

	onMount(() => {
		if (first instanceof Promise) {
			void first
				.catch(() => null)
				.then((page) => {
					// not over what was looked for in the meantime
					if (looking || status !== 'loading') return;
					if (page) ({ entries, next } = page);
					status = page ? 'ready' : 'failed';
				});
		}
		return () => {
			clearTimeout(timer);
			looking?.abort();
			looking = undefined;
		};
	});

	// a phone hides the list behind an entry, and a hidden box forgets how far it was scrolled
	let top = 0;
	function onscroll() {
		if (box?.offsetParent) top = box.scrollTop;
	}
	beforeNavigate(({ to, from }) => {
		if (from?.params?.id && to?.route.id === '/history') {
			focusNext.selector ??= `[data-entry="${from.params.id}"]`;
		}
		if (to && !to.route.id?.startsWith('/history') && status === 'ready' && local.userId !== null) {
			keepShelf({ userId: local.userId, find, shown, entries, next, top });
		}
	});
	afterNavigate(async ({ type, from }) => {
		if (type === 'popstate' && !from?.route.id?.startsWith('/history')) {
			const kept = takeShelf(local.userId);
			if (kept) {
				({ find, shown, entries, next, top } = kept);
				status = 'ready';
				await tick();
				// shown as it was, then as it is
				void search(Math.max(entries.length, 1));
			}
		}
		if (box?.offsetParent) box.scrollTop = top;
	});
</script>

{#snippet heading()}
	{#if home}
		<h1 class="t1" tabindex="-1">{t.title}</h1>
	{:else}
		<h2 class="t1">{t.title}</h2>
	{/if}
{/snippet}

{#snippet settings()}
	<a
		class="textbtn"
		href="{resolve('/settings')}?from=history#keep"
		onclick={() => (focusNext.selector = '#keep')}>{t.change}</a
	>
{/snippet}

<!-- the same element on both screens, so that it keeps its place and the focus -->
<div class="main" role={home ? 'main' : undefined} bind:this={box} {onscroll}>
	{@render heading()}
	<p class="sr-only" role="status">{status === 'loading' ? t.loading : said}</p>

	{#if status === 'ready' && !entries.length && !shown && !after}
		<div class="stack mt-2 max-w-[640px]">
			<p>{t.empty}</p>
			<p class="soft small">{t.kept(months)} {t.emptyKept}</p>
		</div>
	{:else if status === 'loading' && !shown && !find}
		<div class="mt-6" aria-hidden="true">
			{#each ['w-3/4', 'w-1/2', 'w-4/5', 'w-2/5', 'w-3/5'] as width (width)}
				<div class="hrow">
					<span class="bone k"></span>
					<span>
						<span class={['bone', width]}></span>
						<span class="bone mt-2 w-2/5"></span>
					</span>
				</div>
			{/each}
		</div>
	{:else}
		<p class="soft small kept">{t.kept(months)} {@render settings()}</p>
		<form
			class="find"
			role="search"
			method="GET"
			action={resolve('/history')}
			onsubmit={(event) => {
				event.preventDefault();
				void search();
			}}
		>
			<Icon name="search" size={22} />
			<label class="sr-only" for="find">{t.label}</label>
			<input
				id="find"
				name="find"
				type="search"
				autocomplete="off"
				enterkeyhint="search"
				maxlength="200"
				placeholder={t.placeholder}
				bind:this={input}
				bind:value={find}
				{oninput}
			/>
			<noscript><button type="submit" class="btn sm mt-2">{t.search}</button></noscript>
		</form>

		{#if status === 'failed'}
			<div class="alert" role="alert">
				<svelte:element this={home ? 'h2' : 'h3'} class="t2">
					<Icon name="alert" size={24} />{t.failedTitle}
				</svelte:element>
				<p>{t.failed}</p>
				<div class="acts">
					<a
						class="btn ink sm"
						href={resolve('/history')}
						onclick={(event) => {
							event.preventDefault();
							void search();
						}}>{t.retry}</a
					>
				</div>
			</div>
		{:else if !entries.length && status === 'ready'}
			<div class="stack">
				<svelte:element this={home ? 'h2' : 'h3'} class="t2">{t.noMatches}</svelte:element>
				<p class="wrap-anywhere">{t.noMatchesText(shown)}</p>
				<a
					class="btn sm"
					href={resolve('/history')}
					onclick={(event) => {
						event.preventDefault();
						clear();
					}}>{t.clear}</a
				>
			</div>
		{:else}
			{#each groups as group (group.name)}
				<section class="group">
					<svelte:element this={home ? 'h2' : 'h3'} class="t2 day">{group.name}</svelte:element>
					<ul class="plain">
						{#each group.rows as { e, when } (e.id)}
							<li>
								<a
									class={['hrow', home && e.id === current && 'beside']}
									href="{resolve('/history/[id]', { id: e.id })}{query}"
									data-entry={e.id}
									aria-current={!home && e.id === current ? 'page' : undefined}
								>
									<span class={['kind', e.kind === 'question' && 'asked']}>
										<Icon name={e.kind === 'question' ? 'ask' : 'mic'} size={18} width={2.2} />
									</span>
									<span>
										<span class="ttl" lang={languageOf(e.title)}>{e.title}</span>
										<span class="meta">{about(e)}</span>
									</span>
									<time class="when tabular-nums" datetime={e.at}>{when}</time>
								</a>
							</li>
						{/each}
					</ul>
				</section>
			{/each}
			<div class="more">
				{#if older === 'loading'}
					<p class="st" role="status"><Writing />{t.olderLoading}</p>
				{:else if older === 'failed'}
					<p class="st err mb-2.5 flex" role="alert">
						<Icon name="alert" size={18} />{t.olderFailed}
					</p>
					<button type="button" class="btn sm" onclick={more}>{t.retry}</button>
				{:else if next}
					<a
						class="btn"
						href="{resolve('/history')}?{new URLSearchParams({ find: shown, after: next })}"
						onclick={more}>{t.older}</a
					>
				{:else if status === 'ready' && !shown}
					<p class="soft small">{t.everything} {months ? t.expires(months) : ''}</p>
				{/if}
				{#if after}
					<p class="mt-2"><a class="textbtn" href={resolve('/history')}>{t.newest}</a></p>
				{/if}
			</div>
		{/if}
	{/if}
</div>
