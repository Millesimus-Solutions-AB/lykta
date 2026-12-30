<script lang="ts">
	/* All radios Lykta has heard: which to track, their names, colours and settings. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { ago } from '#lib/format.js';
	import { PALETTE } from '#lib/mesh/tracker.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Star from '@lucide/svelte/icons/star';
	import Pencil from '@lucide/svelte/icons/pencil';
	import CircleArrowUp from '@lucide/svelte/icons/circle-arrow-up';
	import BatteryMedium from '@lucide/svelte/icons/battery-medium';
	import Lightbulb from '@lucide/svelte/icons/lightbulb';
	import MeshtasticDialog from './setup/MeshtasticDialog.svelte';
	import MoveHistoryDialog from './setup/MoveHistoryDialog.svelte';
	import History from '@lucide/svelte/icons/history';
	import RadioSettingDialog from './setup/RadioSettingDialog.svelte';
	import { isNeutral } from '#lib/mesh/radio.js';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import TrackerProfileDialog from './TrackerProfileDialog.svelte';
	import { profileLabel } from '#lib/profiles.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { KINDS, KIND_LIST, kindOf } from '#lib/kinds.js';
	import { isLykta } from '#lib/flash.js';
	import { firmwareOf, latestFirmware, canUpdate, shortVersion } from '#lib/firmware.svelte.js';

	let { onfollow }: { onfollow?: () => void } = $props();
	let q = $state('');
	let profileFor = $state<string | null>(null);
	const profileNode = $derived(app.nodes.find((n) => n.id === profileFor) ?? null);
	let profileOpen = $state(false);
	let settingFor = $state<string | null>(null);
	const settingNode = $derived(app.nodes.find((n) => n.id === settingFor) ?? null);
	let setting = $state<'light' | 'name'>('light');
	let settingOpen = $state(false);
	function openSetting(id: string, what: 'light' | 'name') {
		menuFor = null;
		settingFor = id;
		setting = what;
		settingOpen = true;
	}
	let updateOpen = $state(false);
	let moveFor = $state<any>(null); // as it was when chosen: it disappears from the list
	let moveOpen = $state(false);
	let menuFor = $state<string | null>(null); // the radio whose menu is open. It closes when a window opens, or it would cover it
	const list = $derived(
		app.nodes.filter((n) => !q || `${n.name} ${n.id} ${n.short_name ?? ''}`.toLowerCase().includes(q.toLowerCase()))
	);
	const colorNames: Record<string, string> = $derived(Object.fromEntries(
		[t('red'), t('blue'), t('green'), t('orange'), t('purple'), t('teal'), t('pink'), t('yellow')].map((name, i) => [PALETTE[i], name])
	));
	const edit = (id: string, patch: any) => app.tracker.edit(id, patch);
	const latest = $derived(latestFirmware()?.latest ?? null);
	const outdated = (id: string) => {
		const fw = firmwareOf(id);
		return !!(fw && latest && !isLykta(fw.version) && canUpdate(fw, latest)); // Lykta's own is updated under Settings → Group
	};
	const outdatedCount = $derived(app.nodes.filter((n) => outdated(n.id)).length);
</script>

<div class="p-4 pb-2">
	<p class="text-muted-foreground mb-3 text-sm">{t("Star a radio to track it: it gets a card, a trail, trips and alerts. Use the pencil to say what it's on (a person, a pet, a bike…).")}</p>
	<Input placeholder={t('Search {n} nodes…', { n: app.nodes.length })} bind:value={q} />
	{#if outdatedCount}
		<div class="bg-muted/60 mt-3 flex gap-2.5 rounded-lg p-3 text-xs">
			<CircleArrowUp class="text-primary mt-0.5 size-4 shrink-0" />
			<div class="grid gap-1">
				<p class="text-foreground font-medium">
					{outdatedCount === 1
						? t('Firmware {v} is out: 1 of your radios runs an older version', { v: latest })
						: t('Firmware {v} is out: {n} of your radios run an older version', { v: latest, n: outdatedCount })}
				</p>
				<p class="text-muted-foreground">{t('Lykta can update them over USB, from Chrome or Edge on a computer.')}</p>
				<Button variant="outline" size="sm" class="mt-1 justify-self-start" onclick={() => (updateOpen = true)}><CircleArrowUp />{t('Update a radio')}</Button>
			</div>
		</div>
	{/if}
</div>
<ul class="divide-y">
	{#each list as n (n.id)}
		<li class="flex items-center gap-3 px-4 py-2.5">
			<button
				class="shrink-0 {n.tracked ? 'text-warning' : 'text-muted-foreground hover:text-foreground'}"
				onclick={() => edit(n.id, { tracked: !n.tracked })}
				aria-label={n.tracked ? t('Stop tracking') : t('Track')}
			>
				<Star class="size-5" fill={n.tracked ? 'currentColor' : 'none'} />
			</button>
			<button class="min-w-0 flex-1 text-left" onclick={() => { if (n.lat != null) { app.follow(n.id); onfollow?.(); } }}>
				<div class="flex items-center gap-2">
					{#if n.tracked && kindOf(n) !== 'person'}
						{@const K = KINDS[kindOf(n)].icon}
						<K class="size-3.5 shrink-0" style="color:{n.color}" />
					{:else}
						<span class="size-2.5 shrink-0 rounded-full" style="background:{n.color}"></span>
					{/if}
					<span class="truncate text-sm font-medium">{n.name}</span>
				</div>
				<div class="text-muted-foreground text-xs">
					{n.id} · {t('heard {ago}', { ago: ago(n.last_heard, app.now) })}{n.battery != null ? ` · ${n.battery > 100 ? 'USB' : n.battery + '%'}` : ''}{n.hops != null ? ` · ${n.hops === 1 ? t('1 hop') : t('{n} hops', { n: n.hops })}` : ''}{n.lat == null ? ` · ${t('no position')}` : ''}
				</div>
				{#if firmwareOf(n.id)}
					{@const fw = firmwareOf(n.id)!}
					<div class="text-muted-foreground flex flex-wrap items-center gap-x-1 text-xs">
						{t('Firmware {v}', { v: isLykta(fw.version) ? fw.version : shortVersion(fw.version) })}
						{#if outdated(n.id)}<span class="text-primary inline-flex items-center gap-0.5 font-medium"><CircleArrowUp class="size-3" />{t('{v} available', { v: latest })}</span>
						{:else if latest && !isLykta(fw.version)}<span>· {t('up to date')}</span>{/if}
						<span>· {t('checked {ago}', { ago: ago(fw.seenAt / 1000, app.now) })}</span>
					</div>
				{/if}
			</button>
			<Popover.Root bind:open={() => menuFor === n.id, (v) => { if (v) menuFor = n.id; else if (menuFor === n.id) menuFor = null; }}>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button {...props} size="icon-sm" variant="ghost" aria-label={t('Edit')}><Pencil /></Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content class="grid max-h-[calc(var(--bits-floating-available-height)-8px)] w-72 gap-3 overflow-y-auto">
					{#if n.is_gateway && !n.tracked}
						<div class="grid gap-0.5">
							<span class="text-sm font-medium">{t('Home gateway')}</span>
							<span class="text-muted-foreground text-xs">{t('Picks up your trackers and sends what it hears to your server. It stays at home, so it has no tracker settings.')}</span>
						</div>
					{:else}
						<div class="grid gap-1.5">
							<Label>{t('What is it on?')}</Label>
							<div class="grid grid-cols-2 gap-1.5">
								{#each KIND_LIST as k}
									{@const K = KINDS[k].icon}
									<Button
										size="sm"
										variant={kindOf(n) === k ? 'default' : 'outline'}
										class="justify-start"
										onclick={() => edit(n.id, { kind: k })}
									>
										<K />{KINDS[k].short}
									</Button>
								{/each}
							</div>
						</div>
						<label class="flex items-start justify-between gap-3">
							<span class="grid gap-0.5">
								<span class="text-sm font-medium">{t('Movement alarm')}</span>
								<span class="text-muted-foreground text-xs">{t('Alert if it moves more than about 60 m from where it is now. For a parked bike, a car, a bag.')}</span>
							</span>
							<Switch checked={!!n.guard} onCheckedChange={(v) => edit(n.id, { guard: v, ...(v ? { tracked: true } : {}) })} />
						</label>
					{/if}
					{#if n.tracked && !n.is_gateway}
						<Button variant="outline" size="sm" class="h-auto min-h-8 justify-start py-1.5 text-left whitespace-normal" onclick={() => { menuFor = null; profileFor = n.id; profileOpen = true; }}>
							<BatteryMedium />
							<span class="grid min-w-0">
								{t('Battery and updates')}
								{#if profileLabel(n.profile)}<span class="text-muted-foreground text-xs font-normal">{profileLabel(n.profile)}</span>{/if}
							</span>
						</Button>
					{/if}
					<Button variant="outline" size="sm" class="justify-start" onclick={() => openSetting(n.id, 'light')}><Lightbulb />{t('Status light')}</Button>
					{#if n.tracked && !n.is_gateway && !isNeutral(n.short_name)}
						<Button variant="outline" size="sm" class="justify-start" onclick={() => openSetting(n.id, 'name')}><EyeOff />{t('Hide the name on the radio')}</Button>
					{/if}
					<Button variant="outline" size="sm" class="justify-start" onclick={() => { menuFor = null; updateOpen = true; }}><CircleArrowUp />{t('Update Meshtastic')}</Button>
					{#if !n.tracked && !n.is_gateway && n.su && app.tracked.some((x) => !x.is_gateway)}
						<Button variant="outline" size="sm" class="justify-start" onclick={() => { menuFor = null; moveFor = n; moveOpen = true; }}><History />{t('Move the history to…')}</Button>
					{/if}
					<div class="grid gap-1.5">
						<Label>{t('Display name')}</Label>
						<Input value={n.alias ?? ''} placeholder={n.long_name ?? n.id} onchange={(e) => edit(n.id, { alias: e.currentTarget.value.trim() || null })} />
					</div>
					{#if !n.is_gateway || n.tracked}
						<div class="grid gap-1.5">
							<Label>{t('Colour')}</Label>
							<div class="flex flex-wrap gap-1.5">
								{#each PALETTE as c}
									<button
										class="size-6 rounded-full border-2 {n.color === c ? 'border-foreground' : 'border-transparent'}"
										style="background:{c}"
										onclick={() => edit(n.id, { color: c })}
										aria-label={t('Colour {c}', { c: colorNames[c] ?? c })}
										aria-pressed={n.color === c}
									></button>
								{/each}
							</div>
						</div>
					{/if}
				</Popover.Content>
			</Popover.Root>
		</li>
	{/each}
</ul>

{#if profileNode}<TrackerProfileDialog node={profileNode} bind:open={profileOpen} />{/if}

<MeshtasticDialog bind:open={updateOpen} />
{#if moveFor}<MoveHistoryDialog from={moveFor} bind:open={moveOpen} />{/if}
{#if settingNode}<RadioSettingDialog node={settingNode} {setting} bind:open={settingOpen} />{/if}
