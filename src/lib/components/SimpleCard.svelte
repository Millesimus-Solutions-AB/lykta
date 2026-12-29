<script lang="ts">
	/* The simple view's card: who, where, and when they'll arrive. No signal, satellites, speed or compass.
	 * Warnings only when they matter (no recent position, low battery, movement alarm). */
	import { app } from '#lib/state.svelte.js';
	import { t, tb } from '#lib/i18n.svelte.js';
	import { ago, clock, when, dur, freshness, movement, shownColor, textOn, quietText, oldFixText } from '#lib/format.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import { KINDS, kindOf } from '#lib/kinds.js';
	import PingButton from '#lib/components/PingButton.svelte';
	import PingNote from '#lib/components/PingNote.svelte';
	import TripNote from '#lib/components/TripNote.svelte';
	import SearchBanner from '#lib/components/SearchBanner.svelte';
	import Search from '@lucide/svelte/icons/search';
	import LocateFixed from '@lucide/svelte/icons/locate-fixed';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import Navigation from '@lucide/svelte/icons/navigation';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import BatteryLow from '@lucide/svelte/icons/battery-low';
	import History from '@lucide/svelte/icons/history';
	import WifiOff from '@lucide/svelte/icons/wifi-off';
	import Siren from '@lucide/svelte/icons/siren';

	let { n }: { n: any } = $props();

	const kind = $derived(KINDS[kindOf(n)]);
	const fresh = $derived(freshness(n, app.now));
	const following = $derived(app.followId === n.id);
	const trip = $derived(n.trip);
	const lowBattery = $derived(n.battery != null && n.battery < 20); // the simple view only shows the battery when it is low

	const status = $derived.by(() => {
		if (!n.pos_time) return { icon: null, text: t('Waiting for the first position…'), bad: false };
		if (fresh === 'stale')
			return { icon: TriangleAlert, text: n.zone_name ? t('No update since {time} · last at {place}', { time: when(n.pos_time), place: n.zone_name }) : t('No update since {time}', { time: when(n.pos_time) }), bad: true };
		if (n.zone_name) return { icon: MapPin, text: t('At {place} since {time}', { place: n.zone_name, time: when(n.zone_since) }), bad: false };
		if (trip?.dest) return { icon: Navigation, text: t('On the way to {place}', { place: trip.dest }), bad: false };
		if (trip?.from && trip.start) return { icon: Navigation, text: t('Left {place} {ago}', { place: trip.from, ago: ago(trip.start, app.now) }), bad: false };
		return { icon: Navigation, text: movement(n, app.now).label, bad: false };
	});
	// Counted from the last position, so it doesn't slide forward while the tracker is quiet. Not shown once it has passed.
	const left = $derived(trip?.eta_s != null ? n.pos_time + trip.eta_s - app.now : -1);
	const arrives = $derived(trip?.dest && left > 0 && fresh !== 'stale' && !n.zone_name ? left : null);
</script>

<div
	id="card-{n.id}"
	class="bg-card min-w-0 rounded-2xl border p-4 shadow-sm transition-colors {following ? 'ring-2' : ''}"
	style={following ? `--tw-ring-color:${n.color}` : ''}
>
	<div class="flex items-center gap-3.5">
		<button
			class="grid size-14 shrink-0 place-items-center rounded-full text-lg font-bold shadow"
			style="background:{shownColor(n, fresh)};color:{textOn(shownColor(n, fresh))}"
			onclick={() => app.follow(n.id)}
			aria-label={t('Show {name} on the map', { name: n.name })}
		>
			{#if kindOf(n) === 'person'}
				{[...(n.alias || n.short_name || n.name)].slice(0, 2).join('').toUpperCase()}
			{:else}
				<kind.icon class="size-6" />
			{/if}
		</button>
		<div class="min-w-0 flex-1">
			<div class="flex items-baseline justify-between gap-2">
				<h3 class="truncate text-lg font-semibold">{n.name}</h3>
				{#if n.pos_time}
					<span class="text-muted-foreground flex shrink-0 items-center gap-1.5 text-xs">
						<span class="size-2 rounded-full {fresh === 'fresh' ? 'bg-success' : fresh === 'aging' ? 'bg-warning' : 'bg-destructive'}"></span>
						{ago(n.pos_time, app.now)}
					</span>
				{/if}
			</div>
			<p class="mt-0.5 flex items-start gap-1.5 text-base leading-snug {status.bad ? 'text-destructive' : 'text-foreground/90'}">
				{#if status.icon}<status.icon class="mt-[3px] size-4 shrink-0 {status.bad ? '' : 'text-muted-foreground'}" />{/if}
				<span class="min-w-0">{status.text}</span>
			</p>
		</div>
	</div>

	{#if n.pos_time && fresh !== 'fresh'}
		<p class="bg-muted text-muted-foreground mt-3 flex items-start gap-2 rounded-lg px-2.5 py-2 text-sm">
			<WifiOff class="mt-0.5 size-4 shrink-0" />{quietText(n, app.now)}
		</p>
	{:else if oldFixText(n, app.now)}
		<p class="bg-muted text-muted-foreground mt-3 flex items-start gap-2 rounded-lg px-2.5 py-2 text-sm">
			<History class="mt-0.5 size-4 shrink-0" />{oldFixText(n, app.now)}
		</p>
	{/if}

	{#if arrives != null}
		<div class="mt-3.5">
			{#if trip.progress != null}<Progress value={trip.progress * 100} class="h-2" />{/if}
			<p class="text-muted-foreground mt-2 text-sm">
				{@html tb('Arrives around **{time}** · in {dur}', { time: clock(app.now + arrives), dur: dur(arrives) })}
			</p>
		</div>
	{/if}

	{#if n.guard_alarm}
		<div class="border-destructive/40 bg-destructive/10 mt-3.5 grid gap-2 rounded-xl border p-3 text-sm">
			<p class="text-destructive flex items-center gap-1.5 font-medium"><Siren class="size-4 shrink-0" />{t('{name} started moving {time}', { name: n.name, time: when(n.guard_alarm) })}</p>
			<div class="flex flex-wrap gap-1.5">
				<Button size="sm" onclick={() => app.follow(n.id)}><LocateFixed />{t('Follow it')}</Button>
				<Button size="sm" variant="outline" onclick={() => app.tracker.edit(n.id, { guard: true })}>{t("It's fine, watch it here")}</Button>
			</div>
		</div>
	{/if}

	{#if lowBattery && fresh !== 'stale'}
		<p class="text-warning mt-3 flex items-center gap-1.5 text-sm">
			<BatteryLow class="size-4 shrink-0" />{t('Battery low ({pct} %). Charge it tonight.', { pct: n.battery })}
		</p>
	{/if}

	<div class="mt-3.5 flex gap-2">
		<Button variant={following ? 'default' : 'outline'} class="flex-1" onclick={() => app.follow(following ? null : n.id)}>
			<LocateFixed />{following ? t('Following') : t('Show on map')}
		</Button>
		<PingButton {n} />
		{#if !n.search && !app.trips.shareOf(n.id)}
			<Button size="icon" variant="outline" onclick={() => app.startSearch(n.id)} aria-label={t('Start a search')} title={t('Start a search')}><Search /></Button>
		{/if}
	</div>
	<SearchBanner {n} />
	<TripNote {n} />
	<PingNote {n} class="mt-2.5" />
</div>
