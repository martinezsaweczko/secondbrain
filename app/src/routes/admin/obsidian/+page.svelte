<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import BackBar from '#lib/components/BackBar.svelte';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const t = strings.obsidian;

	let sending = $state(false);
	const status = $derived(data.status);
	const lost = $derived(status?.state === 'waiting' && status.problem === 'login');
	const connected = $derived(!!status && status.state !== 'off' && !lost);
	const settling = $derived(!!status && (!status.installed || status.state === 'starting'));

	// the first download takes a moment
	$effect(() => {
		if (!settling || sending) return;
		const timer = setInterval(() => void invalidateAll(), 3000);
		return () => clearInterval(timer);
	});

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && data.confirm) void goto(resolve('/admin/obsidian'));
	}
</script>

<svelte:window {onkeydown} />

<PageHead title={t.title} />

{#snippet signInAgain()}
	<p class="mb-3">{t.again}</p>
	<a
		class="btn ink"
		href="{resolve('/auth/google')}?next={encodeURIComponent('/admin/obsidian')}"
		data-sveltekit-reload>{t.signInAgain}</a
	>
{/snippet}

<Shell inert={data.confirm}>
	{#snippet header()}<BackBar to="/settings" label={strings.settings.title} />{/snippet}
	<h1 class="t1" tabindex="-1">{t.title}</h1>
	<p class="mt-2 mb-[22px]">{t.intro(data.vault)}</p>

	{#if form?.message}
		<p class="mb-4 rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">
			{form.message}
		</p>
	{/if}

	<section class="group" aria-live="polite">
		{#if !status}
			<h2 class="t2">{t.unreachable}</h2>
			<p class="soft">{t.unreachableHelp}</p>
		{:else if !status.installed}
			<h2 class="t2">{t.installing}</h2>
			<p class="soft">{t.installingHelp}</p>
		{:else if connected}
			<h2 class="t2">{t.states[status.state === 'off' ? 'starting' : status.state]}</h2>
			{#if status.state === 'waiting'}
				<p>{t.problems[status.problem ?? 'unknown']}</p>
			{:else if status.syncedAt}
				<p class="soft">{t.synced} <LocalTime iso={status.syncedAt} time /></p>
			{:else}
				<p class="soft">{t.firstTime}</p>
			{/if}
		{:else}
			<h2 class="t2">{lost ? t.lost : t.off}</h2>
			<p class="soft">{lost ? t.lostHelp : t.offHelp}</p>
		{/if}
	</section>

	{#if status?.installed}
		<section class="group">
			{#if !data.recent}
				{@render signInAgain()}
			{:else if connected}
				<a
					class="btn sm danger"
					href={resolve('/admin/obsidian?confirm=disconnect')}
					data-sveltekit-noscroll>{t.disconnect}</a
				>
			{:else}
				<form
					method="POST"
					action="?/connect"
					class="fields"
					use:enhance={() => {
						sending = true;
						return async ({ update }) => {
							// what was typed stays after a mistake
							await update({ reset: false });
							// after a mistake too: the sign-in may be too old by now
							await invalidateAll();
							sending = false;
						};
					}}
				>
					<label>
						<span>{t.email}</span>
						<input
							name="email"
							type="email"
							required
							maxlength="320"
							autocomplete="off"
							autocapitalize="none"
						/>
					</label>
					<label>
						<span>{t.password}</span>
						<input name="password" type="password" required maxlength="1024" autocomplete="off" />
					</label>
					<label>
						<span>{t.code}</span>
						<input
							name="code"
							inputmode="numeric"
							maxlength="20"
							autocomplete="one-time-code"
							aria-describedby="code-help"
						/>
						<small class="small soft" id="code-help">{t.codeHelp}</small>
					</label>
					<label>
						<span>{t.vaultPassword}</span>
						<input
							name="vaultPassword"
							type="password"
							maxlength="1024"
							autocomplete="off"
							aria-describedby="vault-help"
						/>
						<small class="small soft" id="vault-help">{t.vaultPasswordHelp}</small>
					</label>
					<button type="submit" class="btn ink wide" disabled={sending}>
						{sending ? t.connecting : t.connect}
					</button>
					<p class="small soft">{t.privacy}</p>
				</form>
			{/if}
		</section>
	{/if}
</Shell>

{#if data.confirm}
	<div class="veil">
		<div
			class="dialog"
			role="alertdialog"
			aria-modal="true"
			aria-labelledby="confirm-title"
			aria-describedby="confirm-text"
		>
			<h2 class="t2" id="confirm-title">{t.confirm.title}</h2>
			<p id="confirm-text">{t.confirm.text}</p>
			<form method="POST" action="{resolve('/admin/obsidian')}?/disconnect">
				<button type="submit" class="btn danger">{t.disconnect}</button>
			</form>
			<!-- the safe choice has the focus, with or without JavaScript -->
			<!-- svelte-ignore a11y_autofocus -->
			<a
				class="btn"
				href={resolve('/admin/obsidian')}
				autofocus
				data-autofocus
				data-sveltekit-noscroll>{strings.people.cancel}</a
			>
		</div>
	</div>
{:else if data.notice}
	<p class="toast" role="status">{data.notice}</p>
{/if}
