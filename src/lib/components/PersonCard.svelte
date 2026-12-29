<script lang="ts">
	import { app } from '#lib/state.svelte.js';
	import { i18n, t, tb } from '#lib/i18n.svelte.js';
	import { dec1, ago, ahead, clock, when, dist, dur, kmh, compass, freshness, movement, shownColor, textOn, quietText, oldFixText } from '#lib/format.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import LocateFixed from '@lucide/svelte/icons/locate-fixed';
	import History from '@lucide/svelte/icons/history';
	import BatteryMedium from '@lucide/svelte/icons/battery-medium';
	import BatteryLow from '@lucide/svelte/icons/battery-low';
	import PlugZap from '@lucide/svelte/icons/plug-zap';
	import Signal from '@lucide/svelte/icons/signal';
	import Satellite from '@lucide/svelte/icons/satellite';
	import Route from '@lucide/svelte/icons/route';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import Footprints from '@lucide/svelte/icons/footprints';
	import Bike from '@lucide/svelte/icons/bike';
	import Car from '@lucide/svelte/icons/car';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import PawPrint from '@lucide/svelte/icons/paw-print';
	import Move from '@lucide/svelte/icons/move';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import WifiOff from '@lucide/svelte/icons/wifi-off';
	import Siren from '@lucide/svelte/icons/siren';
	import { KINDS, kindOf } from '#lib/kinds.js';
	import PingButton from '#lib/components/PingButton.svelte';
	import PingNote from '#lib/components/PingNote.svelte';
	import TripNote from '#lib/components/TripNote.svelte';
	import SearchBanner from '#lib/components/SearchBanner.svelte';
	import Search from '@lucide/svelte/icons/search';

	let { n }: { n: any } = $props();

	const fresh = $derived(freshness(n, app.now));
	const mv = $derived(movement(n, app.now));
	const following = $derived(app.followId === n.id);
	const trip = $derived(n.trip);
	// Counted from the last position, so it doesn't slide forward while the tracker is quiet. Not shown once it has passed.
	const left = $derived(trip?.eta_s != null && fresh !== 'stale' ? n.pos_time + trip.eta_s - app.now : -1);
	const etaClock = $derived(left > 0 ? clock(app.now + left) : null);
	const kind = $derived(KINDS[kindOf(n)]);
	const signalQuality = $derived(n.snr == null ? null : n.snr > 5 ? 'good' : n.snr > -5 ? 'ok' : 'weak');

	function showHistory() {
		app.selectedId = n.id;
		app.tab = 'history';
	}
</script>

<div
	id="card-{n.id}"
	class="bg-card rounded-xl border p-3 shadow-sm transition-colors {following ? 'ring-2' : ''}"
	style={following ? `--tw-ring-color:${n.color}` : ''}
>
	<div class="flex items-start gap-3">
		<button
			class="grid size-11 shrink-0 place-items-center rounded-full text-sm font-bold shadow"
			style="background:{shownColor(n, fresh)};color:{textOn(shownColor(n, fresh))}"
			onclick={() => app.follow(n.id)}
			aria-label={t('Show {name} on the map', { name: n.name })}
		>
			{#if kindOf(n) === 'person'}
				{[...(n.alias || n.short_name || n.name)].slice(0, 2).join('').toUpperCase()}
			{:else}
				<kind.icon class="size-5" />
			{/if}
		</button>
		<div class="min-w-0 flex-1">
			<div class="flex items-center justify-between gap-2">
				<h3 class="flex min-w-0 items-center gap-1.5 text-base font-semibold">
					<span class="truncate">{n.name}</span>
					{#if n.guard && !n.guard_alarm}<ShieldCheck class="text-success size-4 shrink-0" aria-label={t('Movement alarm on')} />{/if}
				</h3>
				<Badge
					variant="outline"
					class="shrink-0 gap-1.5 {!n.pos_time ? 'text-muted-foreground' : fresh === 'fresh' ? 'text-success' : fresh === 'aging' ? 'text-warning' : 'text-destructive'}"
				>
					<span class="size-1.5 rounded-full bg-current"></span>
					{n.pos_time ? ago(n.pos_time, app.now) : t('not yet')}
				</Badge>
			</div>
			<div class="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-sm">
				{#if !n.pos_time}
					<span>{t('Waiting for the first position…')}</span>
				{:else if fresh === 'stale'}
					<TriangleAlert class="text-destructive size-3.5" />
					<span class="text-destructive">{n.zone_name ? t('No recent position · last at {place}', { place: n.zone_name }) : t('No recent position')}</span>
				{:else if n.zone_name}
					<MapPin class="size-3.5" />
					<span>{@html tb('At **{place}** since {time}', { place: n.zone_name, time: when(n.zone_since) })}</span>
				{:else}
					{#if mv.mode === 'walk'}<Footprints class="size-3.5" />{:else if mv.mode === 'bike'}<Bike class="size-3.5" />{:else if mv.mode === 'car'}<Car class="size-3.5" />{:else if mv.mode === 'pet'}<PawPrint class="size-3.5" />{:else if mv.mode === 'move'}<Move class="size-3.5" />{/if}
					<span>{mv.label}{mv.mode !== 'still' && mv.current ? ` · ${kmh(n.trip?.avg_speed ?? n.speed)} ${compass(n.heading)}` : ''}</span>
				{/if}
			</div>
		</div>
	</div>

	{#if n.pos_time && fresh !== 'fresh'}
		<p class="bg-muted text-muted-foreground mt-3 flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs">
			<WifiOff class="mt-px size-3.5 shrink-0" />{quietText(n, app.now)}
		</p>
	{:else if oldFixText(n, app.now)}
		<p class="bg-muted text-muted-foreground mt-3 flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs">
			<History class="mt-px size-3.5 shrink-0" />{oldFixText(n, app.now)}
		</p>
	{/if}

	{#if n.guard_alarm}
		<div class="border-destructive/40 bg-destructive/10 mt-3 grid gap-2 rounded-lg border p-2.5 text-sm">
			<p class="text-destructive flex items-start gap-1.5 font-medium">
				<Siren class="mt-0.5 size-4 shrink-0" />
				{t('{name} started moving {time}', { name: n.name, time: when(n.guard_alarm) })}
			</p>
			<div class="flex flex-wrap gap-1.5">
				<Button size="sm" onclick={() => app.follow(n.id)}><LocateFixed />{t('Follow it')}</Button>
				<Button size="sm" variant="outline" onclick={() => app.tracker.edit(n.id, { guard: true })}>{t("It's fine, watch it here")}</Button>
			</div>
		</div>
	{/if}

	{#if trip && (trip.from || trip.dest)}
		<div class="bg-muted/60 mt-3 rounded-lg p-2.5">
			<div class="flex items-center justify-between text-sm">
				<span class="flex items-center gap-1.5 font-medium">
					<Route class="size-3.5" />
					{#if trip.dest}{trip.from ?? t('Out')} → {trip.dest}{:else if trip.from}{t('Left {place}', { place: trip.from })}{:else}{t('Out')}{/if}
					{#if trip.basis === 'usual'}<span class="text-muted-foreground text-xs font-normal">{t('usual trip')}</span>{/if}
				</span>
				{#if trip.start}<span class="text-muted-foreground text-xs">{t('left {time}', { time: when(trip.start) })}</span>{/if}
			</div>
			{#if trip.progress != null}
				<Progress value={trip.progress * 100} class="mt-2 h-1.5" />
			{/if}
			<div class="text-muted-foreground mt-1.5 text-xs">
				{#if trip.dest && trip.dist_m != null}
					{t('{dist} left', { dist: dist(trip.dist_m) })}
					{#if etaClock}· {@html tb('arrives ~**{time}** ({dur})', { time: etaClock, dur: dur(left) })}{/if}
				{:else if trip.start}
					{t('Out for {dur}', { dur: dur(app.now - trip.start) })}
				{/if}
				{#if trip.usual_s && trip.usual_n >= 2}
					<div>{t('Usually takes {dur} · learned from {n} trips', { dur: dur(trip.usual_s), n: trip.usual_n })}</div>
				{/if}
			</div>
		</div>
	{/if}

	<div class="text-muted-foreground mt-3 grid grid-cols-3 gap-2 text-xs">
		<Tooltip.Root>
			<Tooltip.Trigger class="flex items-center gap-1">
				{#if n.battery > 100}<PlugZap class="size-3.5" />USB
				{:else if n.battery != null}
					{#if n.battery <= 20}<BatteryLow class="text-destructive size-3.5" />{:else}<BatteryMedium class="size-3.5" />{/if}
					{n.battery}%
				{:else}<BatteryMedium class="size-3.5" />–{/if}
			</Tooltip.Trigger>
			<Tooltip.Content>
				{t('Battery')}{n.voltage ? ` · ${n.voltage.toLocaleString(i18n.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} V` : ''}
				{#if n.battery_forecast}<br />{t('About {n} % an hour · lasts until about {time}', { n: n.battery_forecast.per_h, time: ahead(n.battery_forecast.empty_at) })}{/if}
			</Tooltip.Content>
		</Tooltip.Root>
		<Tooltip.Root>
			<Tooltip.Trigger class="flex items-center gap-1">
				<Signal class="size-3.5 {signalQuality === 'weak' ? 'text-warning' : ''}" />
				{n.snr != null ? `${dec1(n.snr)} dB` : '–'}
			</Tooltip.Trigger>
			<Tooltip.Content>
				SNR {n.snr != null ? dec1(n.snr) : '–'} dB · RSSI {n.rssi ?? '–'} dBm · {n.hops === 1 ? t('1 hop') : t('{n} hops', { n: n.hops ?? '?' })}
			</Tooltip.Content>
		</Tooltip.Root>
		<Tooltip.Root>
			<Tooltip.Trigger class="flex items-center gap-1">
				<Satellite class="size-3.5" />{t('{n} sats', { n: n.sats ?? '–' })}
			</Tooltip.Trigger>
			<Tooltip.Content>{t('GPS satellites')}{n.alt != null ? ` · ${t('altitude {m} m', { m: Math.round(n.alt) })}` : ''}</Tooltip.Content>
		</Tooltip.Root>
	</div>

	{#if n.precision_m}
		<p class="text-warning mt-2 flex items-start gap-1.5 text-xs">
			<TriangleAlert class="mt-px size-3.5 shrink-0" />
			{t("Position rounded to ~{dist} by the channel's precision setting. Set it to full precision for tracking.", { dist: dist(n.precision_m) })}
		</p>
	{/if}

	{#if n.battery_forecast && n.battery_forecast.empty_at - app.now < 36 * 3600 && fresh !== 'stale'}
		<p class="text-warning mt-2 flex items-center gap-1.5 text-xs">
			<BatteryLow class="size-3.5 shrink-0" />{t('Battery lasts until about {time}', { time: ahead(n.battery_forecast.empty_at) })}
		</p>
	{/if}

	<div class="mt-3 flex gap-1.5">
		<Button size="sm" variant={following ? 'default' : 'outline'} class="flex-1" onclick={() => app.follow(following ? null : n.id)}>
			<LocateFixed />{following ? t('Following') : t('Follow')}
		</Button>
		<Button size="sm" variant="outline" class="flex-1" onclick={showHistory}><History />{t('History')}</Button>
		<PingButton {n} size="icon-sm" />
		{#if !n.search && !app.trips.shareOf(n.id)}
			<Button size="icon-sm" variant="outline" onclick={() => app.startSearch(n.id)} aria-label={t('Start a search')} title={t('Start a search')}><Search /></Button>
		{/if}
	</div>
	<SearchBanner {n} />
	<TripNote {n} />
	<PingNote {n} class="mt-2 text-xs" />
</div>
