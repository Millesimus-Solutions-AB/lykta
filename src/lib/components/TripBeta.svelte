<script lang="ts">
	/* Trips haven't been tried with real trackers yet (docs/design/trips.md, "Try first"). Remove this when they have. */
	import { t } from '#lib/i18n.svelte.js';
	import { Badge } from '#lib/components/ui/badge/index.js';

	let { note = false }: { note?: boolean } = $props();
</script>

{#if note}
	<p class="border-warning/40 bg-warning/10 rounded-lg border px-2.5 py-2 text-xs">
		<b>{t('Beta')}.</b> {t("Not tested with real trackers yet. Try it at home first, and don't rely on it on a real trip.")}
	</p>
{:else}
	<Badge variant="outline" class="align-middle">{t('Beta')}</Badge>
{/if}
