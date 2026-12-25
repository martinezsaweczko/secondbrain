<script lang="ts">
	import RecordingDetail from '#lib/components/RecordingDetail.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

{#key data.open.id}
	<RecordingDetail open={data.open} />
{/key}
