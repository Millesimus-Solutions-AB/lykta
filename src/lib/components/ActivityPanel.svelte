<script lang="ts">
	/* What has happened: who left or arrived where, alarms and messages. */
	import { app } from '#lib/state.svelte.js';
	import { clock, date, eventText } from '#lib/format.js';
	import { t } from '#lib/i18n.svelte.js';
	import House from '@lucide/svelte/icons/house';
	import LogOut from '@lucide/svelte/icons/log-out';
	import MapPinCheck from '@lucide/svelte/icons/map-pin-check';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import BatteryLow from '@lucide/svelte/icons/battery-low';
	import RouterIcon from '@lucide/svelte/icons/router';
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import Send from '@lucide/svelte/icons/send';
	import RadioTower from '@lucide/svelte/icons/radio-tower';
	import Siren from '@lucide/svelte/icons/siren';

	const ICONS: Record<string, any> = {
		arrive: MapPinCheck, enter: House, depart: LogOut, stale: TriangleAlert, battery: BatteryLow, charge: BatteryLow, gateway: RouterIcon, gateway_ok: RouterIcon,
		message: MessageCircle, sent: Send, online: RadioTower, moved: Siren
	};
	const TONE: Record<string, string> = {
		arrive: 'text-success', enter: 'text-success', stale: 'text-destructive', moved: 'text-destructive', battery: 'text-warning', charge: 'text-warning', gateway: 'text-destructive', gateway_ok: 'text-success', depart: 'text-foreground'
	};

	function dayLabel(time: number) {
		const d = new Date(time * 1000), today = new Date();
		const y = new Date(); y.setDate(today.getDate() - 1);
		if (d.toDateString() === today.toDateString()) return t('Today');
		if (d.toDateString() === y.toDateString()) return t('Yesterday');
		return date(d, { weekday: 'long', day: 'numeric', month: 'short' });
	}
	const grouped = $derived.by(() => {
		const out: { day: string; items: any[] }[] = [];
		for (const e of app.events) {
			if (app.simple && (e.kind === 'online' || e.kind === 'charge')) continue; // technical noise
			const day = dayLabel(e.t);
			if (!out.length || out[out.length - 1].day !== day) out.push({ day, items: [] });
			out[out.length - 1].items.push(e);
		}
		return out;
	});

	function open(e: any) {
		const n = app.nodes.find((x) => x.id === e.node);
		if (n?.lat != null) app.follow(n.id);
	}
</script>

{#if !grouped.length}
	<p class="text-muted-foreground p-4 text-sm">
		{t('Nothing yet. Departures, arrivals, messages and warnings for tracked people show up here.')}
	</p>
{/if}
{#each grouped as g (g.day)}
	<div class="text-muted-foreground bg-background/95 sticky top-0 z-10 px-4 pt-3 pb-1 text-xs font-medium backdrop-blur">{g.day}</div>
	<ul>
		{#each g.items as e (e.key ?? 'db' + e.id)}
			{@const Icon = ICONS[e.kind] || RadioTower}
			<li>
				<button class="hover:bg-muted/60 flex w-full items-start gap-3 px-4 py-2 text-left" onclick={() => open(e)}>
					<Icon class="mt-0.5 size-4 shrink-0 {TONE[e.kind] || 'text-muted-foreground'}" />
					<span class="flex-1 text-sm leading-snug">{eventText(e)}</span>
					<span class="text-muted-foreground shrink-0 text-xs tabular-nums">{clock(e.t)}</span>
				</button>
			</li>
		{/each}
	</ul>
{/each}
