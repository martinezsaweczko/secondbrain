<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { unsavedCorrections } from '#lib/client/drafts.ts';
	import { deleteAll, sendAll, unsentTakes } from '#lib/client/takes.svelte.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';

	/**
	 * A sign-out form that first asks about unsaved corrections and about recordings only this
	 * device has. Without JavaScript there can be neither, and it signs out at once.
	 */
	let {
		action,
		class: style,
		children
	}: { action: string; class?: string; children: Snippet } = $props();
	const t = strings.signOut;

	let form = $state<HTMLFormElement>();
	let count = $state(0);
	let unsaved = $state(0);
	let busy = $state(false);
	let problem = $state('');
	/** Counts the dialogs: closing one stops what it started from signing out. */
	let asked = 0;

	function onsubmit(event: SubmitEvent) {
		event.preventDefault();
		unsaved = unsavedCorrections();
		if (!unsaved) void askAboutRecordings();
	}

	async function askAboutRecordings() {
		unsaved = 0;
		const user = page.data.signedIn;
		const unsent = user === null ? [] : await unsentTakes(user).catch(() => []);
		if (!unsent.length) return form!.submit();
		asked++;
		problem = '';
		busy = false;
		count = unsent.length;
	}

	/** Signs out only if nothing is left behind unintentionally. */
	async function first(deal: (user: number) => Promise<number>, failed: (left: number) => string) {
		const mine = asked;
		busy = true;
		problem = '';
		const left = await deal(page.data.signedIn).catch(() => count);
		if (mine !== asked) return;
		busy = false;
		if (left) {
			count = left;
			problem = failed(left);
		} else form!.submit();
	}

	function stay() {
		asked++;
		count = 0;
		unsaved = 0;
	}
</script>

<form method="POST" {action} class={style} bind:this={form} {onsubmit}>
	{@render children()}
</form>

{#if unsaved}
	<Confirm title={t.unsavedTitle} text={t.unsavedText(unsaved)} no={t.stay} onno={stay}>
		{#snippet yes()}
			<button type="button" class="btn danger" onclick={askAboutRecordings}>{t.unsavedGo}</button>
		{/snippet}
	</Confirm>
{/if}

{#if count}
	{@const text = page.data.userId === null ? t.textNotIn : t.text}
	<Confirm title={t.title(count)} {text} no={t.stay} onno={stay}>
		{#snippet yes()}
			{#if problem}<p class="font-semibold text-error" role="alert">{problem}</p>{/if}
			<!-- only someone let in can upload -->
			{#if page.data.userId !== null}
				<button
					type="button"
					class="btn save"
					disabled={busy}
					onclick={() => first(sendAll, t.notSent)}>{busy ? t.sending : t.send}</button
				>
			{/if}
			<button type="button" class="btn" disabled={busy} onclick={() => form!.submit()}>
				{t.keep}
			</button>
			<button
				type="button"
				class="btn danger"
				disabled={busy}
				onclick={() => first(deleteAll, () => t.notDeleted)}>{t.delete(count)}</button
			>
		{/snippet}
	</Confirm>
{/if}
