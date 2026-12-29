<script lang="ts">
	/* "Where are you?": asks a tracker for its position now, through the home gateway or a radio this device is
	 * connected to. Works whatever the tracker's profile: its radio keeps listening even when the GPS sleeps. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';

	let { n, size = 'icon' }: { n: any; size?: 'icon' | 'icon-sm' } = $props();

	const ping = $derived(app.pingState(n.id));
	const resting = $derived(!!ping && !ping.ready);
	const label = $derived(resting ? t('You can ask again in a few minutes') : t('Ask for position now'));
</script>

{#if app.canPing && !app.trips.shareOf(n.id)}
	<Button {size} variant="outline" disabled={resting} onclick={() => app.ping(n.id)} aria-label={label} title={label}>
		<RefreshCw class={ping?.state === 'waiting' ? 'animate-spin' : ''} />
	</Button>
{/if}
