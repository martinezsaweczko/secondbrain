<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import { came } from '#lib/client/came.ts';
	import { isQuestion } from '#lib/client/device.ts';
	import { recorder } from '#lib/client/recorder.svelte.ts';
	import { local } from '#lib/client/takes.svelte.ts';
	import { forgetTyped, startWith, typed } from '#lib/client/typed.ts';
	import Brand from '#lib/components/Brand.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import LocalScreen from '#lib/components/LocalScreen.svelte';
	import OpenQuestions from '#lib/components/OpenQuestions.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import Sending from '#lib/components/Sending.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const t = strings.ask;

	const screen = $derived(recorder.screen?.purpose === 'question' ? recorder.screen : null);
	const failed = $derived(!!screen && screen.kind !== 'interrupted' && screen.kind !== 'sending');
	const held = $derived(local.takes.filter(isQuestion));
	const flooded = $derived(
		screen?.kind === 'sending' &&
			!local.takes.some((take) => take.id === screen.id && take.problem && take.progress === null)
	);

	$effect(() => {
		came.from = '/ask';
	});

	// without JavaScript a refused question comes back with the page
	let text = $state(untrack(() => form?.text || startWith(data.edit)));
	const editing = untrack(() => !!data.edit || typed.editing);
	typed.editing = false;
	let problem = $state(untrack(() => form?.message ?? ''));
	let sending = $state(false);
	let box = $state<HTMLTextAreaElement>();

	/** The words stay when the request does not get through. */
	const send: SubmitFunction = ({ formData, cancel }) => {
		if (!text.trim()) {
			box?.focus();
			return cancel();
		}
		// so that "yesterday" in the question is this person's yesterday
		formData.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
		sending = true;
		problem = '';
		return async ({ result, update }) => {
			sending = false;
			if (result.type === 'error') problem = t.offline;
			else if (result.type === 'failure') problem = String(result.data?.message ?? '');
			else {
				forgetTyped();
				await update();
			}
		};
	};

	function onkeydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
		if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		if (!sending) event.currentTarget.form?.requestSubmit();
	}
</script>

<PageHead title={t.title} tone={screen?.kind === 'sending' ? 'ask' : 'ground'} />

{#snippet local_screen()}
	{#if screen?.kind === 'sending'}
		{#key screen.id}<Sending id={screen.id} />{/key}
	{:else}
		<LocalScreen />
	{/if}
{/snippet}

<Shell
	open={screen ? local_screen : undefined}
	flood={flooded}
	phoneDock={!screen || failed}
	retry={failed}
>
	{#snippet header()}
		<header class="top">
			<span class="text-save"><Brand /></span>
			<span class="grow"></span>
			<a class="histbtn" href={resolve('/history')}>
				<Icon name="history" size={22} /><span>{strings.nav.history}</span>
			</a>
			<a class="iconbtn" href="{resolve('/settings')}?from=ask" aria-label={strings.nav.settings}>
				<Icon name="gear" size={24} />
			</a>
		</header>
	{/snippet}
	{#if !data.ownsVault}
		<div class="stack narrow">
			<h1 class="t1" tabindex="-1">{t.noVaultTitle}</h1>
			<p>{t.noVaultText}</p>
		</div>
	{:else}
		<div class="stack asking">
			<h1 class="t1" tabindex="-1">{t.title}</h1>
			{#if problem}
				<p class="rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">
					{problem}
				</p>
			{/if}
			<form class="askbox" method="POST" action={resolve('/ask')} use:enhance={send}>
				<label class="sr-only" for="question">{t.label}</label>
				<textarea
					class="edit"
					id="question"
					name="question"
					autocomplete="off"
					enterkeyhint="send"
					placeholder={t.placeholder}
					data-autofocus={editing || undefined}
					bind:this={box}
					bind:value={text}
					oninput={() => (typed.text = text)}
					{onkeydown}></textarea>
				<button type="submit" class="btn ask sm" disabled={sending}>{t.send}</button>
			</form>
			<p class="soft small">{t.help}</p>
		</div>
	{/if}
	<OpenQuestions {held} open={data.open} owner={data.ownsVault} />
</Shell>
