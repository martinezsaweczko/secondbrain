<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { focusNext } from '#lib/client/focus.ts';
	import BackBar from '#lib/components/BackBar.svelte';
	import Confirm from '#lib/components/Confirm.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import SignOut from '#lib/components/SignOut.svelte';
	import { PERIODS } from '#lib/history.ts';
	import { SPEECH_MODELS } from '#lib/speech.ts';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const t = strings.settings;

	const from = $derived(page.url.searchParams.get('from'));
	const back = $derived(
		from === 'history'
			? ({ to: '/history', label: strings.nav.history } as const)
			: ({ to: from === 'ask' ? '/ask' : '/(save)', label: strings.nav.home } as const)
	);
	/** This page in another state, still knowing where it was opened from. */
	const here = (state = '') => {
		const query = [state, from && `from=${from}`].filter(Boolean).join('&');
		return `${resolve('/settings')}${query && `?${query}`}`;
	};

	type About = 'model' | 'keep' | 'folders';
	let failure = $state<{ message: string; about: About } | null>(null);
	const problem = $derived(failure ?? form);
	let sending = $state(false);

	/** The choice on screen is the one that holds: refused or not sent, it goes back. */
	const send: SubmitFunction = ({ action, formElement }) => {
		const about = (['model', 'folders'] as const).find((a) => action.search.startsWith(`?/${a}`));
		const section: About = about ?? 'keep';
		sending = true;
		failure = null;
		return async ({ result }) => {
			sending = false;
			if (result.type === 'redirect') {
				// a confirmation takes the focus itself
				if (result.location.includes('done=')) focusNext.selector = `#${section}`;
				// Back leaves the settings, not one step of a confirmation
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- the server's address
				return goto(result.location, { replaceState: true, invalidateAll: true });
			}
			const message = String((result.type === 'failure' && result.data?.message) || t.offline);
			failure = { message, about: section };
			// a list that was typed stays, to be corrected or sent again
			if (section !== 'folders') formElement.reset();
			if (data.confirm) await leave();
		};
	};
	const leave = () => {
		focusNext.selector = '#keep';
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above
		return goto(here(), { replaceState: true });
	};
</script>

{#snippet trouble(about: About)}
	{#if problem?.about === about}
		<p class="mb-3 rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">
			{problem.message}
		</p>
	{/if}
{/snippet}

<PageHead title={t.title} />

<Shell inert={data.confirm !== null}>
	{#snippet header()}
		<BackBar to={back.to} label={back.label} />
	{/snippet}
	<h1 class="t1" tabindex="-1">{t.title}</h1>

	<section class="set">
		<div>
			<h2 class="t2">{t.speech}</h2>
			<p class="small soft help">{t.speechHelp}</p>
		</div>
		<div class="body">
			{@render trouble('model')}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
			<form method="POST" action={here('/model')} use:enhance={send}>
				<label for="model"><strong>{t.model}</strong></label>
				{#key data}
					<select
						class="pick"
						id="model"
						name="model"
						autocomplete="off"
						disabled={sending}
						onchange={(event) => event.currentTarget.form?.requestSubmit()}
					>
						{#each SPEECH_MODELS as model (model)}
							<option value={model} selected={model === data.model}>
								{strings.speech.names[model]}
							</option>
						{/each}
					</select>
				{/key}
				<noscript><button type="submit" class="btn sm mb-4">{t.keepSave}</button></noscript>
			</form>
		</div>
	</section>

	<section class="set">
		<div>
			<h2 class="t2">{strings.nav.history}</h2>
			<p class="small soft help">{t.historyHelp}</p>
		</div>
		<div class="body">
			{@render trouble('keep')}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
			<form method="POST" action={here('/keep')} use:enhance={send}>
				<label for="keep"><strong>{t.keep}</strong></label>
				{#key data}
					<select
						class="pick"
						id="keep"
						name="months"
						autocomplete="off"
						disabled={sending}
						onchange={(event) => event.currentTarget.form?.requestSubmit()}
					>
						{#each PERIODS as months (months)}
							<option value={months} selected={months === data.months}>
								{strings.history.periods[months]}
							</option>
						{/each}
					</select>
				{/key}
				<noscript><button type="submit" class="btn sm mb-4">{t.keepSave}</button></noscript>
			</form>
			{#if data.total}
				<a class="btn sm danger" href={here('clear')} data-sveltekit-noscroll>{t.deleteAll}</a>
			{:else}
				<p class="soft">{data.stuck ? t.historyStuck : t.historyEmpty}</p>
			{/if}
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>
	</section>

	{#if data.vault}
		{@const f = t.folders}
		<section class="set">
			<div>
				<h2 class="t2" id="folders" tabindex="-1">{f.title}</h2>
				<p class="small soft help">{f.help}</p>
			</div>
			<div class="body">
				{@render trouble('folders')}
				{#if data.vault.recent}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
					<form method="POST" action={here('/folders')} class="fields" use:enhance={send}>
						<label>
							<span>{f.label}</span>
							{#key data}
								<textarea
									name="folders"
									rows="5"
									autocomplete="off"
									autocapitalize="none"
									spellcheck="false"
									aria-describedby="folders-example"
									value={form?.about === 'folders' && 'typed' in form
										? String(form.typed)
										: data.vault.folders.join('\n')}></textarea>
							{/key}
							<small class="small soft" id="folders-example">{f.example}</small>
						</label>
						<button type="submit" class="btn sm justify-self-start" disabled={sending}>
							{f.save}
						</button>
					</form>
				{:else}
					{#if data.vault.folders.length}
						<ul class="mb-3 wrap-anywhere">
							{#each data.vault.folders as folder (folder)}<li>{folder}</li>{/each}
						</ul>
					{:else}
						<p class="mb-3">{f.none}</p>
					{/if}
					<p class="mb-3">{f.again}</p>
					<a
						class="btn sm"
						href="{resolve('/auth/google')}?next={encodeURIComponent('/settings')}"
						data-sveltekit-reload>{strings.obsidian.signInAgain}</a
					>
				{/if}
			</div>
		</section>
	{/if}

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

{#if data.confirm}
	{@const c = data.confirm}
	{@const all = c.months === null}
	<Confirm
		title={c.months === null ? t.confirmAll.title : t.confirmKeep.title(c.months)}
		text={(all ? t.confirmAll : t.confirmKeep).text(c.n)}
		no={all ? t.confirmAll.no : t.confirmKeep.no(data.months)}
		away={here()}
		onno={leave}
	>
		{#snippet yes()}
			<form method="POST" action={here(all ? '/clear' : '/keep')} use:enhance={send}>
				<!-- what was counted: nothing that is newer can go -->
				{#if all}
					<input type="hidden" name="n" value={c.n} />
				{:else}
					<input type="hidden" name="before" value={c.before} />
					<input type="hidden" name="months" value={c.months} />
				{/if}
				<button type="submit" class="btn danger" disabled={sending}>{t.confirmYes(c.n)}</button>
			</form>
		{/snippet}
	</Confirm>
{:else if data.notice}
	<p class="toast" role="status">{data.notice}</p>
{/if}
