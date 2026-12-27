<script lang="ts">
	/* Search mode on a tracker's card (lost pet, missing bike): how long the search has run, what Lykta is doing, and
	 * the radio side: switch the tracker to the search profile for faster positions, and back again once found. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { when } from '#lib/format.js';
	import { PROFILE_LIST, SEARCH_PROFILE, type ProfileId } from '#lib/profiles.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import TrackerProfileDialog from './TrackerProfileDialog.svelte';
	import Search from '@lucide/svelte/icons/search';
	import Zap from '@lucide/svelte/icons/zap';
	import Check from '@lucide/svelte/icons/check';

	let { n }: { n: any } = $props();

	let dialog = $state<null | 'faster' | 'back'>(null);
	let open = $state(false);
	$effect(() => {
		if (!open) dialog = null;
	});

	const fast = $derived(n.profile === 'search');
	const asking = $derived(app.searchingHere.has(n.id) && app.canPing);
	const back = $derived((n.search?.prev ?? 'battery') as ProfileId);

	function found() {
		app.stopSearch(n.id);
		// Still on the search profile: offer to switch back, or the battery is flat in hours.
		if (fast && !app.simple) {
			dialog = 'back';
			open = true;
		}
	}
</script>

{#if n.search}
	<div class="border-primary/40 bg-primary/5 mt-3 grid gap-2 rounded-lg border p-2.5 text-sm" role="status">
		<p class="flex items-start gap-1.5 font-medium">
			<Search class="mt-0.5 size-4 shrink-0" />{t('Searching for {name} since {time}', { name: n.name, time: when(n.search.since) })}
		</p>
		<p class="text-muted-foreground text-xs">
			{asking ? t('The map follows it, and Lykta asks for its position every 3 minutes.') : t('The map follows it.')}
			{fast ? t('The tracker reports often (search profile): it drains the battery in hours.') : ''}
		</p>
		<div class="flex flex-wrap gap-1.5">
			<Button size="sm" onclick={found}><Check />{t('Found it')}</Button>
			{#if !fast && !app.simple}
				<Button size="sm" variant="outline" onclick={() => { dialog = 'faster'; open = true; }}><Zap />{t('Faster updates')}</Button>
			{/if}
		</div>
	</div>
{:else if fast && !app.simple}
	<div class="text-warning mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
		<span>{t('Still on the search profile: the battery drains in hours.')}</span>
		<Button size="xs" variant="outline" onclick={() => { dialog = 'back'; open = true; }}>{t('Switch back')}</Button>
	</div>
{/if}

{#if dialog === 'faster'}
	<TrackerProfileDialog node={n} bind:open profiles={[SEARCH_PROFILE]} preset="search"
		intro={t('Makes the tracker itself report much more often until you switch it back. It needs your own radio within reach of the tracker, or the tracker in hand.')} />
{:else if dialog === 'back'}
	<TrackerProfileDialog node={n} bind:open profiles={PROFILE_LIST} preset={back}
		intro={t('{name} is still on the search profile. Switch it back so the battery lasts.', { name: n.name })} />
{/if}
