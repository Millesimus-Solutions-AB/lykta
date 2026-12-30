<script lang="ts">
	/* The app's only page: the panel with cards and tabs, and the map. */
	import { onMount } from 'svelte';
	import { app, familyInfo } from '#lib/state.svelte.js';
	import { t, tb } from '#lib/i18n.svelte.js';
	import { when } from '#lib/format.js';
	import { inHomeAssistant } from '#lib/site.svelte.js';
	import { serverInfo } from '#lib/setup.svelte.js';
	import ConnectScreen from '#lib/components/ConnectScreen.svelte';
	import MapView from '#lib/components/MapView.svelte';
	import PersonCard from '#lib/components/PersonCard.svelte';
	import SimpleCard from '#lib/components/SimpleCard.svelte';
	import ActivityPanel from '#lib/components/ActivityPanel.svelte';
	import NodesPanel from '#lib/components/NodesPanel.svelte';
	import ZonesPanel from '#lib/components/ZonesPanel.svelte';
	import HistoryPanel from '#lib/components/HistoryPanel.svelte';
	import SettingsPanel from '#lib/components/SettingsPanel.svelte';
	import GroupCard from '#lib/components/GroupCard.svelte';
	import TripDialog from '#lib/components/TripDialog.svelte';
	import TripCard from '#lib/components/TripCard.svelte';
	import GroupJoin from '#lib/components/GroupJoin.svelte';
	import SetupAdd from '#lib/components/SetupAdd.svelte';
	import GettingStarted from '#lib/components/GettingStarted.svelte';
	import SaveLinkReminder from '#lib/components/SaveLinkReminder.svelte';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import RadioTower from '@lucide/svelte/icons/radio-tower';
	import CloudOff from '@lucide/svelte/icons/cloud-off';
	import RouterIcon from '@lucide/svelte/icons/router';
	import LocateFixed from '@lucide/svelte/icons/locate-fixed';
	import Maximize from '@lucide/svelte/icons/maximize';
	import Route from '@lucide/svelte/icons/route';
	import Bluetooth from '@lucide/svelte/icons/bluetooth';

	let map: any = $state();

	// "Add place" dialog
	let zoneDlg = $state(false);
	let zoneDraft = $state({ name: '', kind: 'school', lat: 0, lon: 0 });
	function onAddZone(lat: number, lon: number) {
		zoneDraft = { name: '', kind: app.pendingZoneKind ?? (app.zones.some((z) => z.kind === 'home') ? 'school' : 'home'), lat, lon };
		app.pendingZoneKind = null;
		zoneDlg = true;
	}
	function saveZone(e: Event) {
		e.preventDefault();
		const name = zoneDraft.name.trim() || t(({ home: 'Home', school: 'School' } as any)[zoneDraft.kind] || 'Place');
		app.tracker.addZone({ ...zoneDraft, name, radius: zoneDraft.kind === 'school' ? 90 : 60 });
		zoneDlg = false;
	}

	const KINDS: Record<string, string> = { home: 'Home', school: 'School', activity: 'Activity', other: 'Other' };
	const TRAILS: Record<string, string> = { '86400': 'Trail: 24 hours', '3600': 'Trail: 1 hour', '0': 'No trail' };
	const statusTone = $derived(
		app.status === 'connected' ? 'bg-success' : app.problem || (app.profile?.kind !== 'mqtt' && (app.status === 'error' || app.status === 'offline')) ? 'bg-destructive' : 'bg-warning'
	);
	const lastDirect = $derived(app.ready && !app.profile ? app.lastDirect() : null);

	onMount(() => {
		void serverInfo(); // whether groups work here, and the address to use in links to other devices
		return void app.boot();
	});

	// Phones: the panel is a bottom sheet. Drag the handle (or tap it) to switch between map, half and full screen.
	const SHEET = { peek: 34, half: 54, full: 90 }; // % of screen height
	let dragH = $state<number | null>(null); // live height while dragging, in px
	let dragStart = { y: 0, h: 0, moved: false };
	let asideEl: HTMLElement | undefined = $state();
	function sheetDown(e: PointerEvent) {
		if (!asideEl || matchMedia('(min-width: 768px)').matches) return;
		dragStart = { y: e.clientY, h: asideEl.getBoundingClientRect().height, moved: false };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function sheetMove(e: PointerEvent) {
		if (!dragStart.h || !(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) return;
		const dy = dragStart.y - e.clientY;
		if (Math.abs(dy) > 6) dragStart.moved = true;
		if (dragStart.moved) dragH = Math.min(innerHeight * 0.92, Math.max(innerHeight * 0.2, dragStart.h + dy));
	}
	function sheetUp() {
		if (!dragStart.h) return;
		if (dragStart.moved && dragH != null) {
			const pct = (dragH / innerHeight) * 100;
			app.sheet = (Object.entries(SHEET).sort((a, b) => Math.abs(a[1] - pct) - Math.abs(b[1] - pct))[0][0]) as any;
		} else app.sheet = app.sheet === 'full' ? 'half' : app.sheet === 'half' ? 'full' : 'half'; // tap
		dragH = null;
		dragStart = { y: 0, h: 0, moved: false };
	}
	const sheetStyle = $derived(dragH != null ? `--sheet-h:${dragH}px` : `--sheet-h:${SHEET[app.sheet]}dvh`);
</script>

{#if !isSecureContext}
	<!-- Browsers only offer encryption (and USB and Bluetooth) on https. -->
	<div class="mx-auto grid h-dvh max-w-md content-center gap-2 p-6 text-sm">
		<h1 class="text-lg font-semibold">{t('Lykta needs a secure address')}</h1>
		<p class="text-muted-foreground">
			{inHomeAssistant
				? t("Your family's key is only ever used on your own devices, and browsers only allow that on addresses starting with https. Open Home Assistant through its https address instead.")
				: t("Your family's key is only ever used on your own devices, and browsers only allow that on addresses starting with https. Open Lykta through its https address instead.")}
		</p>
	</div>
{:else if !app.ready}
	<div class="text-muted-foreground grid h-dvh place-items-center text-sm">{t('Loading…')}</div>
{:else if !app.profile}
	<div class="h-dvh overflow-auto">
		{#if lastDirect}
			<div class="bg-muted flex items-center justify-center gap-3 p-2 text-sm">
				<span>{t('Reconnect to your radio?')}</span>
				<Button size="sm" onclick={() => app.connect(lastDirect)}><Bluetooth />{t('Reconnect')}</Button>
			</div>
		{/if}
		<ConnectScreen />
	</div>
{:else}
	<div class="flex h-dvh flex-col-reverse md:flex-row">
		<!-- side panel (bottom sheet on phones) -->
		<aside
			bind:this={asideEl}
			style={sheetStyle}
			class="bg-background relative z-[600] flex h-(--sheet-h) min-h-0 flex-col rounded-t-2xl border-t shadow-[0_-4px_16px_rgb(0_0_0/0.12)] md:h-auto md:w-[400px] md:shrink-0 md:rounded-none md:border-t-0 md:border-r md:shadow-none {dragH == null
				? 'transition-[height] duration-200 ease-out'
				: ''}"
		>
			<!-- drag handle (phones) -->
			<button
				class="flex h-6 w-full shrink-0 touch-none items-center justify-center md:hidden"
				aria-label={app.sheet === 'full' ? t('Show more map') : t('Show more of the panel')}
				onpointerdown={sheetDown}
				onpointermove={sheetMove}
				onpointerup={sheetUp}
				onpointercancel={sheetUp}
			>
				<span class="bg-muted-foreground/40 h-1 w-10 rounded-full"></span>
			</button>
			<!-- also draggable, as a bigger target than the handle; the handle button is the accessible control -->
			<header
				role="presentation"
				class="flex touch-none items-center gap-2 border-b px-4 pb-2.5 md:touch-auto md:py-2.5"
				onpointerdown={sheetDown}
				onpointermove={sheetMove}
				onpointerup={sheetUp}
				onpointercancel={sheetUp}
			>
				<span class="grid size-7 place-items-center rounded-md bg-[#e5484d] text-white"><RadioTower class="size-4" /></span>
				<span class="shrink-0 font-semibold">Lykta</span>
				{#if app.families.length > 1 && app.profile.kind === 'mqtt'}<span class="text-muted-foreground min-w-0 truncate text-sm">{familyInfo(app.profile).name}</span>{/if}
				<Badge variant="outline" class="ml-auto max-w-[55%] gap-1.5 truncate" title={t(app.statusDetail) || app.connLabel}>
					<span class="size-2 shrink-0 rounded-full {statusTone}"></span>
					<span class="truncate">{app.profile.kind === 'demo' ? t('Demo') : t(app.shownStatus)}</span>
				</Badge>
			</header>

			<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
				{#if app.problem}
					<div class="border-destructive/40 bg-destructive/10 text-destructive mx-3 mt-3 flex items-start gap-2 rounded-xl border p-3 text-sm" role="alert">
						<CloudOff class="mt-0.5 size-4 shrink-0" />
						<p class="min-w-0 break-words">
							<span class="font-medium">{t('Not connected')}.</span>
							{t(app.problem)}
						</p>
					</div>
				{:else if app.lostContact}
					<div class="bg-muted/40 text-muted-foreground mx-3 mt-3 flex items-start gap-2 rounded-xl border p-3 text-sm" role="status">
						<CloudOff class="mt-0.5 size-4 shrink-0" />
						<p>
							<span class="text-foreground font-medium">{t('This device has no contact with Lykta right now.')}</span>
							{t("That doesn't mean anything is wrong with the trackers. You see their last known positions, and new ones appear by themselves when the connection is back. Check this device's internet.")}
						</p>
					</div>
				{/if}
				{#each app.trips.staff as trip (trip.link.t)}<TripCard {trip} />{/each}
				<GettingStarted />
				<SaveLinkReminder />
				{#if app.gatewayDown}
					<div class="border-destructive/40 bg-destructive/10 text-destructive mx-3 mt-3 flex items-start gap-2 rounded-xl border p-3 text-sm" role="alert">
						<RouterIcon class="mt-0.5 size-4 shrink-0" />
						<p>
							<span class="font-medium">{t('Nothing heard from the home gateway since {time}.', { time: when(app.gatewayDown.since) })}</span>
							{t('It may be switched off or without internet. Positions below are the last ones heard; new ones arrive when it is back.')}
						</p>
					</div>
				{/if}
				{#if app.tracked.length}
					<section class="grid grid-cols-1 gap-2 p-3">
						{#each app.tracked as n (n.id)}
							{#if app.simple}
								<SimpleCard {n} />
							{:else}
								<PersonCard {n} />
							{/if}
						{/each}
					</section>
					<GroupCard />
				{:else if app.trips.staff.length}
					<!-- a school may have no trackers of its own -->
					<div class="h-3"></div>
				{:else if app.nodes.length}
					<p class="text-muted-foreground px-4 pt-4 text-sm">
						{#if app.simple}
							{@html tb('Trackers are reporting in, but none is shown yet. Star them under **Settings → Show radios**.')}
						{:else}
							{@html tb('Radios are reporting in. Open the **list of radios** and star your trackers to follow them.')}
						{/if}
					</p>
				{:else}
					<p class="text-muted-foreground px-4 pt-4 text-sm">{t('Waiting for the first packet from your radios…')}</p>
				{/if}

				<Tabs.Root bind:value={app.tab} class="gap-0" onValueChange={(v) => { if (v !== 'zones') app.addZoneMode = false; if (app.isPhone && app.sheet === 'peek') app.sheet = 'half'; }}>
					<div class="bg-background/95 sticky top-0 z-20 border-b px-3 py-2 backdrop-blur">
						<Tabs.List class="w-full max-[359px]:[&>*]:px-1 max-[359px]:[&>*]:text-[13px] {app.simple ? '' : 'max-[430px]:[&>*]:px-1 max-[430px]:[&>*]:text-[13px] max-[359px]:[&>*]:px-0 max-[359px]:[&>*]:text-xs'}">
							<Tabs.Trigger value="activity">{t('Activity')}</Tabs.Trigger>
							{#if !app.simple}<Tabs.Trigger value="nodes">{t('Nodes')}</Tabs.Trigger>{/if}
							<Tabs.Trigger value="zones">{t('Places')}</Tabs.Trigger>
							{#if !app.simple}<Tabs.Trigger value="history">{t('History')}</Tabs.Trigger>{/if}
							<Tabs.Trigger value="settings">{t('Settings')}</Tabs.Trigger>
						</Tabs.List>
					</div>
					<Tabs.Content value="activity"><ActivityPanel /></Tabs.Content>
					<Tabs.Content value="nodes"><NodesPanel /></Tabs.Content>
					<Tabs.Content value="zones"><ZonesPanel /></Tabs.Content>
					<Tabs.Content value="history"><HistoryPanel /></Tabs.Content>
					<Tabs.Content value="settings"><SettingsPanel /></Tabs.Content>
				</Tabs.Root>
			</div>
		</aside>

		<!-- map -->
		<main class="relative min-h-0 flex-1">
			<MapView bind:this={map} {onAddZone} />
			<div
				class="absolute top-[calc(0.75rem+env(safe-area-inset-top))] right-3 left-3 z-[500] flex flex-wrap justify-end gap-2 {app.sheet === 'full'
					? 'max-md:hidden'
					: ''}"
			>
				{#if app.followId}
					<Button size="sm" class="max-w-full min-w-0 shadow-md" onclick={() => (app.followId = null)}>
						<LocateFixed /><span class="truncate">{t('Following {name}', { name: app.mapNodes.find((n) => n.id === app.followId)?.name ?? '' })}</span>
					</Button>
				{/if}
				{#if app.simple && app.tracked.length}
					<Button
						size="sm"
						variant={app.trails ? 'default' : 'secondary'}
						class="border shadow-md"
						aria-pressed={app.trails}
						onclick={() => app.setTrails(!app.trails)}
					>
						<Route />{t('Trails, 24 h')}
					</Button>
				{/if}
				<Button size="sm" variant="secondary" class="border shadow-md" onclick={() => map?.fitAll()}><Maximize />{t('All')}</Button>
				{#if !app.simple}
					<Select.Root type="single" bind:value={app.trail}>
						<Select.Trigger size="sm" class="bg-secondary dark:bg-secondary shadow-md">{t(TRAILS[app.trail])}</Select.Trigger>
						<Select.Content>
							{#each Object.entries(TRAILS) as [v, label]}<Select.Item value={v} label={t(label)} />{/each}
						</Select.Content>
					</Select.Root>
				{/if}
			</div>
			{#if app.addZoneMode}
				<div class="bg-foreground text-background absolute top-[calc(3.5rem+env(safe-area-inset-top))] left-1/2 z-[500] -translate-x-1/2 rounded-full px-4 py-1.5 text-center text-sm shadow">
					{t('Click on the map to place it')}
				</div>
			{/if}
		</main>
	</div>
{/if}

<!-- Simple view: the radios, which have their own tab in the detailed view -->
<Dialog.Root bind:open={app.radiosOpen}>
	<Dialog.Content class="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
		<Dialog.Header class="p-4 pb-0"><Dialog.Title>{t('Radios')}</Dialog.Title></Dialog.Header>
		<div class="min-h-0 overflow-y-auto"><NodesPanel onfollow={() => (app.radiosOpen = false)} /></div>
	</Dialog.Content>
</Dialog.Root>

{#if app.ready}<GroupJoin /><TripDialog /><SetupAdd />{/if}

<Dialog.Root bind:open={zoneDlg}>
	<Dialog.Content class="sm:max-w-sm">
		<form onsubmit={saveZone} class="grid gap-4">
			<Dialog.Header><Dialog.Title>{t('New place')}</Dialog.Title></Dialog.Header>
			<div class="grid gap-1.5"><Label for="zn">{t('Name')}</Label><Input id="zn" bind:value={zoneDraft.name} placeholder={t('e.g. School')} /></div>
			<div class="grid gap-1.5">
				<Label>{t('Type')}</Label>
				<Select.Root type="single" bind:value={zoneDraft.kind}>
					<Select.Trigger class="w-full">{t(KINDS[zoneDraft.kind])}</Select.Trigger>
					<Select.Content>{#each Object.entries(KINDS) as [v, label]}<Select.Item value={v} label={t(label)} />{/each}</Select.Content>
				</Select.Root>
			</div>
			<Dialog.Footer><Button type="submit">{t('Add place')}</Button></Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
