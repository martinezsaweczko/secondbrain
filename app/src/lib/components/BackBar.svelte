<script lang="ts">
	import { resolve } from '$app/paths';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';

	let { to, label }: { to: '/(save)' | '/ask' | '/settings' | '/history'; label: string } =
		$props();
</script>

<header class="top has-back">
	<a class="iconbtn" href={resolve(to)} aria-label={strings.nav.back}>
		<Icon name="back" size={24} />
	</a>
	<strong>{label}</strong>
</header>
