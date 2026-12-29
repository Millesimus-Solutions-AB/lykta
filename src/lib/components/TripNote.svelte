<script lang="ts">
	/* On a tracker's card while it is shared with a trip, and until it has been changed back. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { ahead } from '#lib/format.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Backpack from '@lucide/svelte/icons/backpack';
	import Undo2 from '@lucide/svelte/icons/undo-2';

	let { n }: { n: any } = $props();
	const s = $derived(app.trips.shareOf(n.id));
	const over = $derived(!!s && (app.now, app.trips.isOver(s)));
	const status = $derived(s ? app.trips.status[s.link.t] : '');
</script>

{#if s}
	<div class="mt-3 grid gap-2 rounded-lg border p-2.5 text-sm {over || s.state === 'start' ? 'border-warning/50 bg-warning/10' : 'bg-muted/40'}" role="status">
		<p class="flex items-start gap-1.5 font-medium">
			<Backpack class="mt-0.5 size-4 shrink-0" />
			{#if over}{t('{trip} is over, but the tracker is still shared', { trip: s.link.n })}
			{:else if s.state === 'start'}{t('The change for {trip} was not finished', { trip: s.link.n })}
			{:else}{t('Shared with {trip} until {time}', { trip: s.link.n, time: ahead(s.link.e) })}{/if}
		</p>
		<p class="text-muted-foreground text-xs">
			{#if over}{t('Connect to the tracker and change it back. Only then is it certain that nobody else can see it, and your own gateway can read it again.')}
			{:else if s.state === 'start'}{t('Connect to the tracker again to finish, or change it back.')}
			{:else}{t("Positions come through the teachers' gateway. You can't ask for one now.")}
				{#if status && status !== 'connected'}{t('Not connected to the trip right now.')}{/if}{/if}
		</p>
		<div class="flex flex-wrap gap-1.5">
			{#if s.state === 'start' && !over}
				<Button size="sm" onclick={() => (app.trips.dialog = { link: s.link })}>{t('Finish')}</Button>
			{/if}
			<Button size="sm" variant={over ? 'default' : 'outline'} onclick={() => (app.trips.dialog = { back: s })}><Undo2 />{t('Change it back')}</Button>
		</div>
	</div>
{/if}
