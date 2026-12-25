<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import BackBar from '#lib/components/BackBar.svelte';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import PageHead from '#lib/components/PageHead.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { strings } from '#lib/strings.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const t = strings.people;

	type Person = (typeof data.pending)[number];

	const ask = (decision: 'allow' | 'block', person: Person) =>
		resolve(`/admin/people?confirm=${decision}&id=${person.id}`);
	const dialog = $derived(
		data.confirm &&
			(data.confirm.decision === 'allow'
				? { ...t.confirmAllow, tone: 'ink' }
				: { ...t.confirmBlock, tone: 'danger' })
	);

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && data.confirm) void goto(resolve('/admin/people'));
	}
</script>

<svelte:window {onkeydown} />

<PageHead title={t.title} />

{#snippet allow(person: Person, style: string)}
	<a
		class={style}
		href={ask('allow', person)}
		aria-label={t.allowNamed(person.name)}
		data-sveltekit-noscroll>{t.allow}</a
	>
{/snippet}

{#snippet block(person: Person)}
	<a
		class="textbtn danger"
		href={ask('block', person)}
		aria-label={t.blockNamed(person.name)}
		data-sveltekit-noscroll>{t.block}</a
	>
{/snippet}

{#snippet who(person: Person, when: string)}
	<div>
		<strong>{person.name}</strong><br />
		<span class="small soft">
			{person.email}<br />
			{when}
			<LocalTime
				iso={person.since}
				time={person.status === 'pending'}
			/>{#if person.role === 'admin'}
				· {t.admin}
			{/if}
		</span>
	</div>
{/snippet}

<Shell inert={data.confirm !== null}>
	{#snippet header()}<BackBar to="/settings" label={strings.settings.title} />{/snippet}
	<div class="people">
		<h1 class="t1" tabindex="-1">{t.title}</h1>
		<p class="mt-2 mb-[22px]">{t.intro}</p>

		{#if form?.message}
			<p class="mb-4 rounded-[18px] bg-error-tint p-4 font-semibold text-error" role="alert">
				{form.message}
			</p>
		{/if}

		<section class="group">
			<h2 class="t2">
				{t.waiting}
				{#if data.pending.length}<span class="soft tabular-nums">{data.pending.length}</span>{/if}
			</h2>
			{#if data.pending.length}
				<ul class="sheet">
					{#each data.pending as person (person.id)}
						<li class="person">
							{@render who(person, t.asked)}
							<div class="acts">
								{@render block(person)}
								{@render allow(person, 'btn ink sm')}
							</div>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="soft">{t.nobodyWaiting}</p>
			{/if}
		</section>

		<section class="group">
			<h2 class="t2">{t.allowed} <span class="soft tabular-nums">{data.allowed.length}</span></h2>
			<ul class="plain">
				{#each data.allowed as person (person.id)}
					<li class="person">
						{#if person.id === data.me}
							<div>
								<strong>{t.you}</strong><br />
								<span class="small soft">{person.email}</span>
							</div>
							<span class="small soft">{t.admin}</span>
						{:else}
							{@render who(person, t.allowedOn)}
							<div class="acts one">{@render block(person)}</div>
						{/if}
					</li>
				{/each}
			</ul>
		</section>

		{#if data.blocked.length}
			<section class="group">
				<h2 class="t2">{t.blocked} <span class="soft tabular-nums">{data.blocked.length}</span></h2>
				<ul class="plain">
					{#each data.blocked as person (person.id)}
						<li class="person">
							{@render who(person, t.blockedOn)}
							<div class="acts one">{@render allow(person, 'btn sm')}</div>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	</div>
</Shell>

{#if data.confirm && dialog}
	{@const person = data.confirm.person}
	<div class="veil">
		<div
			class="dialog"
			role="alertdialog"
			aria-modal="true"
			aria-labelledby="confirm-title"
			aria-describedby="confirm-text"
		>
			<h2 class="t2" id="confirm-title">{dialog.title(person.name)}</h2>
			<p class="small soft">{person.email}</p>
			<p id="confirm-text">{dialog.text}</p>
			<form method="POST" action={resolve('/admin/people')}>
				<input type="hidden" name="id" value={person.id} />
				<input type="hidden" name="decision" value={data.confirm.decision} />
				<button type="submit" class={['btn', dialog.tone]}>{dialog.yes}</button>
			</form>
			<!-- the safe choice has the focus, with or without JavaScript -->
			<!-- svelte-ignore a11y_autofocus -->
			<a
				class="btn"
				href={resolve('/admin/people')}
				autofocus
				data-autofocus
				data-sveltekit-noscroll>{t.cancel}</a
			>
		</div>
	</div>
{:else if data.notice}
	<p class="toast" role="status">{data.notice}</p>
{/if}
