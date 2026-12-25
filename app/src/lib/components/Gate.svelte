<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { strings } from '#lib/strings.ts';
	import Brand from './Brand.svelte';
	import SignOut from './SignOut.svelte';
	import VoiceArt from './VoiceArt.svelte';

	/** The notice for someone who is signed in but not let in: the voice page as silence. */
	let {
		off = false,
		title,
		signedInAs,
		email,
		text,
		children
	}: {
		off?: boolean;
		title: string;
		signedInAs: string;
		email: string;
		text: string;
		children?: Snippet;
	} = $props();
</script>

<div class={['gate', off && 'off']}>
	<div class="field">
		<Brand />
		<VoiceArt quiet />
	</div>
	<main class="in">
		<div class="stack">
			<h1 class="t1" tabindex="-1">{title}</h1>
			<p>{signedInAs} <strong class="break-words">{email}</strong>.</p>
			<p>{text}</p>
		</div>
		<div class="mt-[22px]">
			{@render children?.()}
			<SignOut action={resolve('/logout')}>
				<button type="submit" class={children ? 'textbtn mt-2.5' : 'btn wide'}>
					{strings.settings.signOut}
				</button>
			</SignOut>
		</div>
	</main>
</div>
