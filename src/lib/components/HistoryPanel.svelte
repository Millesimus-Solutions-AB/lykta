<script lang="ts">
	/* Detailed view: where a tracker has been during a chosen time, with a slider to follow it on the map. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { clock, dec1, dist, dur, kmh, eventText } from '#lib/format.js';
	import { haversine } from '#lib/mesh/geo.js';
	import { steadyTrail } from '#lib/mesh/trail.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Slider } from '#lib/components/ui/slider/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import Play from '@lucide/svelte/icons/play';
	import Pause from '@lucide/svelte/icons/pause';
	import X from '@lucide/svelte/icons/x';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';

	const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
	let nodeId = $state(app.selectedId && app.nodes.some((n) => n.id === app.selectedId) ? app.selectedId : app.tracked[0]?.id ?? app.nodes[0]?.id ?? '');
	let date = $state(today());
	let from = $state('00:00');
	let to = $state('23:59');
	let playing = $state(false);
	let empty = $state(false);
	let timer: any;

	const nodeName = $derived(app.nodes.find((n) => n.id === nodeId)?.name ?? t('Choose…'));
	const pts = $derived(app.history?.points ?? []);
	const cur = $derived(pts[app.historyIdx]);

	const stats = $derived.by(() => {
		if (pts.length < 2) return null;
		let d = 0, moving = 0, max = 0;
		for (let i = 1; i < pts.length; i++) {
			const step = haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
			const dt = pts[i].t - pts[i - 1].t;
			if (dt > 0 && dt < 600 && step / dt > 0.5) moving += dt;
			if (pts[i].speed != null) max = Math.max(max, pts[i].speed);
		}
		const line = steadyTrail(pts, app.zones); // as drawn: GPS drift while lying still isn't a distance
		for (let i = 1; i < line.length; i++) d += haversine(line[i - 1].lat, line[i - 1].lon, line[i].lat, line[i].lon);
		return { d, moving, max, span: pts[pts.length - 1].t - pts[0].t };
	});

	/** Removed on all of the family's devices, so a slip of the finger can be undone. */
	function remove(what: 'p' | 'e', x: any) {
		stop();
		const tracker = app.tracker, { node, t: time, kind } = x;
		void tracker.setRemoved(what, { node, t: time, kind });
		toast(what === 'p' ? t('The position at {time} was removed', { time: clock(time) }) : t('The event was removed'), {
			duration: 10000,
			action: { label: t('Undo'), onClick: () => {
				if (app.tracker !== tracker) return;
				if (what === 'p') app.restoredAt = time;
				void tracker.setRemoved(what, { node, t: time, kind }, false);
			} }
		});
	}

	async function load() {
		const [y, m, d] = date.split('-').map(Number);
		// The wrong way round (23:00 to 01:00): the same day can only mean 01:00 to 23:00.
		if (from > to) [from, to] = [to, from];
		const [fh, fm] = from.split(':').map(Number);
		const [th, tm] = to.split(':').map(Number);
		const t0 = new Date(y, m - 1, d, fh, fm).getTime() / 1000;
		const t1 = new Date(y, m - 1, d, th, tm, 59).getTime() / 1000;
		const n = await app.loadHistory(nodeId, t0, t1);
		empty = n === 0;
	}
	function clear() {
		stop();
		app.history = null;
		empty = false;
	}
	function stop() {
		playing = false;
		clearInterval(timer);
	}
	function play() {
		if (playing) return stop();
		if (app.historyIdx >= pts.length - 1) app.historyIdx = 0;
		playing = true;
		timer = setInterval(() => {
			if (app.historyIdx >= pts.length - 1) return stop();
			app.historyIdx++;
		}, 120);
	}
	$effect(() => () => clearInterval(timer));
	$effect(() => {
		if (app.selectedId) nodeId = app.selectedId;
	});
	$effect(() => {
		if (!app.nodes.some((n) => n.id === nodeId)) nodeId = app.tracked[0]?.id ?? app.nodes[0]?.id ?? ''; // opened before any radio was known, or it has a new ID
	});
</script>

<div class="grid gap-3 p-4">
	<div class="grid gap-1.5">
		<Label>{t('Who')}</Label>
		<Select.Root type="single" bind:value={nodeId}>
			<Select.Trigger class="w-full">{nodeName}</Select.Trigger>
			<Select.Content>
				{#each app.nodes as n (n.id)}<Select.Item value={n.id} label={n.name} />{/each}
			</Select.Content>
		</Select.Root>
	</div>
	<div class="grid grid-cols-2 gap-2">
		<div class="col-span-2 grid gap-1.5"><Label for="hd">{t('Day')}</Label><Input id="hd" type="date" bind:value={date} max={today()} /></div>
		<div class="grid gap-1.5"><Label for="hf">{t('From')}</Label><Input id="hf" type="time" bind:value={from} /></div>
		<div class="grid gap-1.5"><Label for="ht">{t('To')}</Label><Input id="ht" type="time" bind:value={to} /></div>
	</div>
	<div class="flex gap-2">
		<Button class="flex-1" onclick={load} disabled={!nodeId || !date || !from || !to}>{t('Show on map')}</Button>
		{#if app.history}<Button variant="outline" onclick={clear}><X />{t('Clear')}</Button>{/if}
	</div>

	{#if empty}
		<p class="text-muted-foreground text-sm">
			{t('No positions stored for that time. History only covers times when this app was open on this device.')}
		</p>
	{/if}

	{#if app.history && pts.length}
		{#if stats}
			<div class="grid grid-cols-2 gap-2 text-sm">
				<div class="bg-muted/60 rounded-lg p-2"><div class="text-muted-foreground text-xs">{t('Distance')}</div><b>{dist(stats.d)}</b></div>
				<div class="bg-muted/60 rounded-lg p-2"><div class="text-muted-foreground text-xs">{t('Moving')}</div><b>{dur(stats.moving)}</b></div>
				<div class="bg-muted/60 rounded-lg p-2"><div class="text-muted-foreground text-xs">{t('Top speed')}</div><b>{kmh(stats.max)}</b></div>
				<div class="bg-muted/60 rounded-lg p-2"><div class="text-muted-foreground text-xs">{t('Positions')}</div><b>{pts.length}</b></div>
			</div>
		{/if}
		<div class="grid gap-2 rounded-lg border p-3">
			<div class="flex items-center gap-3">
				<Button size="icon-sm" variant="outline" onclick={play} aria-label={playing ? t('Pause') : t('Play')}>
					{#if playing}<Pause />{:else}<Play />{/if}
				</Button>
				<Slider type="single" min={0} max={pts.length - 1} step={1} bind:value={app.historyIdx} aria-label={t('Time')} />
				{#if app.fixHistory}
					<div class="flex shrink-0">
						<Button size="icon-sm" variant="ghost" disabled={app.historyIdx <= 0} onclick={() => { stop(); app.historyIdx--; }} aria-label={t('Previous position')}><ChevronLeft /></Button>
						<Button size="icon-sm" variant="ghost" disabled={app.historyIdx >= pts.length - 1} onclick={() => { stop(); app.historyIdx++; }} aria-label={t('Next position')}><ChevronRight /></Button>
					</div>
				{/if}
			</div>
			{#if cur}
				<div class="text-muted-foreground flex justify-between text-xs tabular-nums">
					<span><b class="text-foreground">{clock(cur.t)}</b> · {kmh(cur.speed)}</span>
					<span>{cur.battery != null ? `${cur.battery}% · ` : ''}{cur.snr != null ? `SNR ${dec1(cur.snr)}` : ''}</span>
				</div>
				{#if app.fixHistory}<Button variant="ghost" size="sm" class="text-muted-foreground justify-self-start" onclick={() => remove('p', cur)}><Trash2 />{t('Remove this position')}</Button>{/if}
			{/if}
		</div>
		{#if app.history.events.length}
			<ul class="grid gap-1 text-sm">
				{#each app.history.events as e}
					<li class="flex gap-2"><span class="text-muted-foreground w-11 shrink-0 tabular-nums">{clock(e.t)}</span><span class="min-w-0 flex-1">{eventText(e)}</span>
						{#if app.fixHistory}<Button size="icon-sm" variant="ghost" class="text-muted-foreground -my-1 shrink-0" onclick={() => remove('e', e)} aria-label={t('Remove this event')}><X /></Button>{/if}</li>
				{/each}
			</ul>
		{/if}
	{/if}
</div>
