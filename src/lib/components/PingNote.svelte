<script lang="ts">
	/* What happened to the last "where are you?" for this tracker (see PingButton). */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { ago } from '#lib/format.js';

	let { n, class: cls = '' }: { n: any; class?: string } = $props();

	const ping = $derived(app.pingState(n.id));
	const viaGateway = $derived(app.profile?.kind === 'mqtt');
</script>

{#if ping}
	<p class="text-sm {ping.state === 'silent' ? 'text-warning' : 'text-muted-foreground'} {cls}" role="status">
		{#if ping.state === 'waiting'}
			{t('Asked for a position {ago}. Waiting for an answer…', { ago: ago(ping.at, app.now) })}
		{:else if ping.state === 'answered'}
			{t('The tracker answered.')}
		{:else if viaGateway}
			{t('No answer. The tracker may be out of range or switched off. If this keeps happening, set up the home gateway again so it can pass on requests.')}
		{:else}
			{t('No answer. The tracker may be out of range of your radio, or switched off.')}
		{/if}
	</p>
{/if}
