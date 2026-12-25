<script lang="ts">
	import { strings } from '#lib/strings.ts';
</script>

<!-- The mark: the Ask button with a voice inside it. -->
<div class="brand" translate="no">
	<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
		<path fill="currentColor" d="M15 1a14 14 0 1 1 0 28H4a3 3 0 0 1-3-3V15A14 14 0 0 1 15 1Z" />
		<path
			class="bars"
			fill="none"
			stroke-width="3"
			stroke-linecap="round"
			d="M9 13v4M15 9v12M21 12.5v5"
		/>
	</svg>
	{strings.appName}
</div>

<style>
	.bars {
		stroke: var(--mark-bars, var(--t-ground));
	}
</style>
