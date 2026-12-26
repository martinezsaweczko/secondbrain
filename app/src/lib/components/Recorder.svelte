<script lang="ts">
	import { cancel, pause, recorder, resume, stop } from '#lib/client/recorder.svelte.ts';
	import { duration } from '#lib/recording.ts';
	import { strings } from '#lib/strings.ts';
	import Confirm from './Confirm.svelte';
	import Icon from './Icon.svelte';
	import VoicePage from './VoicePage.svelte';

	const t = strings.recording;
	const question = $derived(recorder.purpose === 'question');
	const mine = $derived(question ? t.question : t.note);

	let asking = $state(false);
	const time = $derived(duration(recorder.seconds));
	const heard = $derived.by(() => {
		if (recorder.phase === 'paused') return t.paused;
		if (recorder.seconds <= 1) return t.listening;
		return /[1-9]/.test(recorder.levels.slice(-15)) ? t.hearing : t.quiet;
	});
	const dialog = $derived(t.confirmCancel(time));

	function ask() {
		asking = true;
		pause();
	}
	function carryOn() {
		asking = false;
		resume();
	}
	const focus = (node: HTMLElement) => node.focus({ preventScroll: true });
</script>

<section class={['dock rec', question && 'ask']} aria-label={mine.label}>
	<h1 class="head" tabindex="-1" {@attach focus}>
		<Icon name={question ? 'bubble' : 'mic'} size={22} />{mine.label}
	</h1>
	<p class="time" role="timer">{time}</p>
	<p class="small" role="status">{heard}</p>
	<p class="small font-bold" role="status">
		{#if recorder.soon}{mine.stopsAt(duration(recorder.maxMinutes * 60 - 10))}{/if}
	</p>
	<div class="page"><VoicePage levels={recorder.levels} rowHeight={38} follow /></div>
	<p class="keep">
		<Icon name="phone" size={22} />
		<span>
			{#if recorder.unsaved}{t.unsaved}{:else}
				<span class="phone-only">{t.keepPhone}</span><span class="wide-only">{t.keepTab}</span>
			{/if}
		</span>
	</p>
	<div class="ctl">
		<button type="button" class="cancel textbtn" onclick={ask}>{t.cancel}</button>
		<button type="button" class="key" onclick={stop} aria-label={mine.stopNamed}>
			<svg width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
				<rect x="5" y="5" width="42" height="42" rx="9" fill="currentColor" />
			</svg>
		</button>
		<span></span>
		<div class="after">
			<p class="say">{mine.stop}</p>
			<p>{mine.stopNext}</p>
		</div>
	</div>
</section>

{#if asking}
	<Confirm title={dialog.title} text={dialog.text} no={dialog.no} onno={carryOn}>
		{#snippet yes()}
			<button type="button" class="btn danger" onclick={cancel}>{dialog.yes}</button>
		{/snippet}
	</Confirm>
{/if}
