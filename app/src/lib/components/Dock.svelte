<script lang="ts">
	import { strings } from '#lib/strings.ts';
	import Icon from './Icon.svelte';

	const t = strings.dock;
</script>

<!-- Recording is not built yet: everything here is visible and disabled. -->
<section class="dock" aria-label={t.label}>
	<fieldset class="switch" disabled>
		<legend class="sr-only">{t.question}</legend>
		<label><input type="radio" name="mode" value="save" checked /><Icon name="mic" />{t.save}</label
		>
		<label><input type="radio" name="mode" value="ask" /><Icon name="bubble" />{t.ask}</label>
	</fieldset>
	<button type="button" class="key" disabled aria-label={t.record} aria-describedby="dock-state">
		<Icon name="mic" size={68} width={1.8} />
	</button>
	<p class="say">{t.notReady}</p>
	<p id="dock-state">{t.notReadyWhy}</p>
</section>
