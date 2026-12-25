<script lang="ts">
	import { duration } from '#lib/recording.ts';
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';
	import VoicePage from './VoicePage.svelte';

	let { src, levels, seconds }: { src: string; levels: string; seconds: number } = $props();

	let audio = $state<HTMLAudioElement>();
	let paused = $state(true);
	let at = $state(0);
	let length = $state(0);
	// recordings straight from a microphone often do not say how long they are
	const total = $derived(Number.isFinite(length) && length > 0 ? length : seconds);

	const toggle = () => (paused ? audio?.play().catch(() => {}) : audio?.pause());
</script>

<div class="player">
	<audio
		bind:this={audio}
		bind:paused
		bind:currentTime={at}
		bind:duration={length}
		{src}
		preload="none"
	></audio>
	<button
		type="button"
		class="iconbtn"
		onclick={toggle}
		aria-label={paused ? strings.review.play : strings.review.pause}
	>
		<Icon name={paused ? 'play' : 'pause'} size={22} />
	</button>
	<div class="min-w-0">
		<VoicePage {levels} line played={at > 0 && total ? at / total : null} />
	</div>
	<span class="soft tabular-nums">{duration(at > 0 ? at : total)}</span>
</div>
