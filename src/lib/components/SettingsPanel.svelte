<script lang="ts">
	import { catchUpHours, groupsWork, mustPaste } from '#lib/site.svelte.js';
	import CatchUpChoice from './CatchUpChoice.svelte';
	import { app, savedFamilies } from '#lib/state.svelte.js';
	import { andList } from '#lib/format.js';
	import { t, tb, i18n, LANGS, type Lang } from '#lib/i18n.svelte.js';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import Share2 from '@lucide/svelte/icons/share-2';
	import Unplug from '@lucide/svelte/icons/unplug';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import RadioIcon from '@lucide/svelte/icons/radio';
	import Copy from '@lucide/svelte/icons/copy';
	import QrCode from '@lucide/svelte/icons/qr-code';
	import QRCode from 'qrcode';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import { ago } from '#lib/format.js';
	import { install } from '#lib/install.svelte.js';
	import Smartphone from '@lucide/svelte/icons/smartphone';
	import Share from '@lucide/svelte/icons/share';
	import RadioTower from '@lucide/svelte/icons/radio-tower';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import AddRadioDialog from './setup/AddRadioDialog.svelte';
	import TripPanel from './TripPanel.svelte';
	import GroupPanel from './GroupPanel.svelte';
	import MeshtasticDialog from './setup/MeshtasticDialog.svelte';
	import CircleArrowUp from '@lucide/svelte/icons/circle-arrow-up';
	import { familyPin } from '#lib/mesh/radio.js';
	import * as M from '#lib/mesh/protocol.js';
	import X from '@lucide/svelte/icons/x';

	let confirmForget = $state(false);
	let addRadio = $state(false);
	const p = $derived(app.profile);

	// Radios: the family's Bluetooth PIN (derived from the channel key) and the radios trusted on this device.
	let pin = $state<number | null>(null);
	$effect(() => {
		const ch = (p as any)?.kind === 'mqtt' ? (p as any).channels.find((c: any) => c.key) : null;
		pin = null;
		if (ch) familyPin(M.b64decode(ch.key)).then((v: number) => (pin = v));
	});
	let trusted = $state<{ id: string; name: string; key: string; added: number }[]>([]);
	$effect(() => {
		void app.nodes; // re-read when the tracker reports settings changes
		trusted = app.tracker?.trustedRadios() ?? [];
	});
	function untrust(id: string) {
		app.tracker?.untrustRadio(id);
		trusted = app.tracker?.trustedRadios() ?? [];
	}

	let shareOpen = $state(false);
	let shareUrl = $state('');
	let shareQr = $state('');

	async function openShare() {
		const link = app.shareLink();
		if (!link) return;
		shareUrl = link;
		shareQr = '';
		shareOpen = true;
		try {
			shareQr = await QRCode.toDataURL(link, { margin: 2, width: 320, errorCorrectionLevel: 'L' });
		} catch {
			shareQr = '';
		}
	}
	async function copyLink() {
		try {
			await navigator.clipboard.writeText(shareUrl);
			app.markLinkSaved();
			toast.success(t('Setup link copied'), { description: t('Send it privately: it contains your channel key.') });
		} catch {
			toast.error(t("Couldn't copy the link"));
		}
	}
	async function nativeShare() {
		try {
			await navigator.share({ title: t('Lykta setup'), url: shareUrl });
			app.markLinkSaved();
		} catch {
			/* share sheet dismissed */
		}
	}
	function closeShare(o: boolean) {
		if (!o) {
			shareUrl = '';
			shareQr = '';
		}
	}
	async function toggleNotify(on: boolean) {
		if (on) await app.enableNotifications();
		else app.setNotify(false);
	}

	let updateRadio = $state(false);
	const demo = $derived(app.profile?.kind === 'demo');
	/** Families left with "Disconnect": forgetting takes them too. */
	const others = $derived.by(() => {
		const now = app.profile as any;
		if (!confirmForget || demo) return [];
		return (savedFamilies() as any[]).filter((f) => f.topic !== now?.topic || f.broker !== now?.broker).map((f) => f.family?.name ?? f.channels?.[0]?.name ?? f.topic);
	});
</script>

{#snippet advanced()}
	<section class="grid gap-2">
		<h4 class="font-semibold">{t('Connection')}</h4>
		<div class="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
			<span>{t('Source')}</span><span class="text-foreground break-all">{app.connLabel}</span>
			<span>{t('Status')}</span><span class="text-foreground">{t(app.shownStatus)}{app.statusDetail ? ` · ${t(app.statusDetail)}` : ''}</span>
			{#if p?.kind === 'mqtt'}
				<span>{t('Channels')}</span><span class="text-foreground">{p.channels.map((c) => c.name).join(', ')}</span>
			{/if}
			<span>{t('Packets')}</span>
			<span class="text-foreground">
				{t('{n} yours', { n: app.stats.decoded })}{p?.kind === 'mqtt' || p?.kind === 'demo' ? ` · ${t('{n} from other families (unreadable, ignored)', { n: app.stats.foreign })}` : ''}
			</span>
		</div>
		{#if app.warning}
			<Alert.Root variant="destructive"><TriangleAlert /><Alert.Description>{t(app.warning)}</Alert.Description></Alert.Root>
		{/if}
	</section>

	{#if p?.kind === 'mqtt'}
		<section class="grid gap-2">
			<h4 class="font-semibold">{t('Radios')}</h4>
			<p class="text-muted-foreground text-xs">{t('Add another tracker (a child, a pet, a bike…), replace the gateway, or give a parent a radio.')}</p>
			<Button variant="outline" onclick={() => (addRadio = true)}><RadioIcon />{t('Set up another radio')}</Button>
			{#if pin}
				<div class="bg-muted/60 mt-1 grid gap-0.5 rounded-lg p-3 text-xs">
					<div class="flex items-center justify-between gap-2">
						<span class="font-medium">{t('Bluetooth PIN for your radios')}</span>
						<span class="font-mono text-sm tracking-widest">{pin}</span>
					</div>
					<p class="text-muted-foreground">
						{t("Radios Lykta sets up only pair with this PIN instead of the well-known 123456, so nobody nearby can connect to a child's tracker. Every phone with your family's setup link sees the same PIN.")}
					</p>
				</div>
			{/if}
			<div class="mt-1 grid gap-1.5">
				<p class="text-xs font-medium">{t('Radios that may change trackers over the air')}</p>
				{#if trusted.length}
					<ul class="divide-y rounded-lg border text-xs">
						{#each trusted as r (r.id)}
							<li class="flex items-center gap-2 px-3 py-2">
								<div class="min-w-0 flex-1">
									<div class="truncate font-medium">{r.name}</div>
									<div class="text-muted-foreground truncate">{r.id} · {t('key {fp}…', { fp: r.key.slice(0, 8) })}</div>
								</div>
								<Button size="icon-sm" variant="ghost" aria-label={t('Stop trusting {name}', { name: r.name })} onclick={() => untrust(r.id)}><X /></Button>
							</li>
						{/each}
					</ul>
				{/if}
				<p class="text-muted-foreground text-xs">
					{trusted.length
						? t("Trackers set up from this device accept changes sent through these radios (at most 3). The list stays on this device. Removing a radio here affects trackers set up afterwards, not those already set up.")
						: t('None yet. Set up your own handheld radio above (Handheld radio) to switch trackers\' battery profile over the air.')}
				</p>
			</div>
		</section>
	{/if}

	{#if !app.simple}{@render group()}{/if}

	{#if p?.kind === 'mqtt'}
		<section class="grid gap-3">
			<h4 class="font-semibold">{t('Sync between your devices')}</h4>
			<div class="flex items-center justify-between gap-3">
				<Label for="sync" class="font-normal">{t("Share places, names and the last 14 days of history with your family's other phones and computers")}</Label>
				<Switch id="sync" checked={app.syncEnabled} onCheckedChange={(v) => app.setSync(v)} />
			</div>
			{#if app.syncEnabled}
				{@const st = app.syncStatus}
				<p class="text-muted-foreground flex items-start gap-1.5 text-xs">
					<RefreshCw class="mt-0.5 size-3.5 shrink-0" />
					{#if !st}
						{t("Sync needs your family's private channel key and a secure (https) connection.")}
					{:else if st.peers === 0}
						{t('No other device seen yet. Sync starts when another device with this setup is open at the same time.')}
					{:else}
						{st.peers === 1 ? t('In sync with 1 other device') : t('In sync with {n} other devices', { n: st.peers })}{st.lastSync
							? ` · ${t('last {ago}', { ago: ago(st.lastSync / 1000, app.now) })}`
							: ''}{st.received.positions ? ` · ${t('{n} positions received', { n: st.received.positions })}` : ''}.
					{/if}
				</p>
				<p class="text-muted-foreground text-xs">
					{t("Encrypted with your family key: the server only passes it on and can't read it. History fills in whenever two devices are open at the same time.")}
				</p>
			{/if}
		</section>
	{/if}

	{#if p?.kind === 'mqtt' && app.canGroup && catchUpHours()}
		<section class="grid gap-3">
			<h4 class="font-semibold">{t('Positions sent while nobody has Lykta open')}</h4>
			<CatchUpChoice on={app.catchUpOn} onChange={(on) => on !== app.catchUpOn && app.setCatchUp(on)} />
			<p class="text-muted-foreground text-xs">
				{t('It applies to the whole family.')}
				{app.catchUpOn && app.catchUpLast ? t('Last fetched {n} positions, {ago}.', { n: app.catchUpLast.n, ago: ago(app.catchUpLast.at, app.now) }) : ''}
				{app.noGateway ? t('It only covers what your own gateway hears, not what comes through a group.') : ''}
			</p>
		</section>
	{/if}

	{#if p}
		<section class="grid gap-3">
			<h4 class="font-semibold">{t('Learn usual trips')}</h4>
			<div class="flex items-center justify-between gap-3">
				<Label for="learn" class="font-normal">{t('Use past trips to guess where a tracker is going and when it will arrive')}</Label>
				<Switch id="learn" checked={app.learnTrips} onCheckedChange={(v) => app.setLearn(v)} />
			</div>
			<p class="text-muted-foreground text-xs">
				{#if app.learnTrips}
					{t('Worked out on this device from its own history (for example "Home → School on weekday mornings, usually 14 min"). Never sent anywhere. Turning this off deletes what was learned.')}
				{:else}
					{t('Off: destinations are guessed from the direction of travel only. Nothing is learned or kept.')}
				{/if}
			</p>
		</section>
	{/if}
{/snippet}

{#snippet group()}
	{#if p?.kind === 'mqtt' && app.canGroup}<GroupPanel />{#if groupsWork()}<TripPanel />{/if}{/if}
{/snippet}

{#snippet leave()}
	<section class="grid gap-2">
		<Button variant="outline" onclick={() => app.disconnect(false)}><Unplug />{t('Disconnect (keep history)')}</Button>
		<Button variant="destructive" class="h-auto min-h-9 whitespace-normal" onclick={() => (confirmForget = true)}><Trash2 />{t('Forget and delete history on this device')}</Button>
	</section>
{/snippet}

<div class="grid gap-5 p-4 text-sm">
	<section class="grid gap-2">
		<h4 class="font-semibold">{t('Language')}</h4>
		<div class="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1" role="radiogroup" aria-label={t('Language')}>
			{#each Object.entries(LANGS) as [code, name]}
				<button
					role="radio"
					aria-checked={i18n.lang === code}
					lang={code}
					class="rounded-md px-3 py-2 font-medium transition-colors {i18n.lang === code ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => i18n.set(code as Lang)}>{name}</button
				>
			{/each}
		</div>
	</section>

	<section class="grid gap-2">
		<h4 class="font-semibold">{t('View on this device')}</h4>
		<div class="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1" role="radiogroup" aria-label={t('View')}>
			{#each [['simple', 'Simple', 'Where everyone is, and when they arrive'], ['detailed', 'Detailed', 'Also battery, signal, radios and history']] as [v, label, hint]}
				<button
					role="radio"
					aria-checked={app.view === v}
					class="rounded-md px-3 py-2 text-left transition-colors {app.view === v ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => app.setView(v as 'simple' | 'detailed')}
				>
					<span class="block font-medium">{t(label)}</span>
					<span class="block text-xs leading-snug opacity-80">{t(hint)}</span>
				</button>
			{/each}
		</div>
		<p class="text-muted-foreground text-xs">{t('Only changes what this phone or computer shows. Other devices keep their own choice.')}</p>
	</section>

	{#if app.simple}
		<section class="grid gap-2">
			<h4 class="font-semibold">{t('Radios')}</h4>
			<p class="text-muted-foreground text-xs">{t('Your trackers and home gateway: names, what each tracker is on, battery and status light.')}</p>
			<Button variant="outline" onclick={() => app.showRadios()}><RadioTower />{t('Show radios')}</Button>
			<Button variant="outline" onclick={() => (updateRadio = true)}><CircleArrowUp />{t('Update a radio')}</Button>
		</section>
		{@render group()}
	{:else}{@render advanced()}{/if}

	{#if p?.kind === 'mqtt'}
		<section class="grid gap-2">
			<h4 class="font-semibold">{t('Add another phone or computer')}</h4>
			<p class="text-muted-foreground text-xs">
				{t("A link that sets up a partner's phone with the same channel, topic and places. It contains your channel key, so only share it privately. The key is in the part after #, which browsers never send to the server.")}
			</p>
			<Button variant="outline" onclick={openShare}><QrCode />{t('Share setup link')}</Button>
		</section>
	{/if}

	{#if !install.installed && (install.canPrompt || install.isIOS)}
		<section class="grid gap-2">
			<h4 class="font-semibold">{t('Install on this phone')}</h4>
			<p class="text-muted-foreground text-xs">
				{install.isIOS ? t('Opens full screen from your home screen like an app, and is needed for notifications on iPhone.') : t('Opens full screen from your home screen like an app.')}
			</p>
			{#if install.canPrompt}
				<Button variant="outline" onclick={() => install.prompt()}><Smartphone />{t('Install Lykta')}</Button>
			{:else}
				<p class="bg-muted/60 flex items-center gap-2 rounded-lg p-3 text-xs">
					<Share class="size-4 shrink-0" /><span>{@html tb('In Safari, tap **Share**, then **Add to Home Screen**.')}</span>
				</p>
			{/if}
		</section>
	{/if}

	<section class="grid gap-3">
		<h4 class="font-semibold">{t('Notifications')}</h4>
		<div class="flex items-center justify-between gap-3">
			<Label for="notif" class="font-normal">{t('Browser notifications for arrivals, departures and warnings')}</Label>
			<Switch id="notif" bind:checked={() => app.notify, toggleNotify} />
		</div>
		<p class="text-muted-foreground text-xs">
			{t('Alerts come from the app itself, so they only arrive while Lykta is open on this device (it can be in the background).')}
			{install.isIOS ? t('On iPhone, install it to the Home Screen first.') : ''}
		</p>
	</section>

	<Separator />

	{#if app.simple}
		<!-- Opens in place: the simple view stays simple. -->
		<Button variant="outline" aria-expanded={app.moreSettings} onclick={() => (app.moreSettings = !app.moreSettings)}>
			<SlidersHorizontal />{app.moreSettings ? t('Fewer settings') : t('More settings')}
		</Button>
		{#if app.moreSettings}{@render advanced()}{@render leave()}{/if}
	{:else}
		{@render leave()}
		<details class="text-muted-foreground text-xs">
			<summary class="cursor-pointer py-1">{t('Debug')}</summary>
			<div class="mt-2 grid gap-2">
				<div class="flex items-center justify-between gap-3">
					<Label for="coverage" class="text-foreground font-normal">{t('Coverage map: where trackers were heard over the last 30 days, and where positions went missing')}</Label>
					<Switch id="coverage" checked={app.coverage} onCheckedChange={(v) => app.setCoverage(v)} />
				</div>
				<p>{t('Missing positions are estimated from gaps: a moving tracker normally sends every 30–60 seconds. Squares are 50 m.')}</p>
				<div class="flex items-center justify-between gap-3">
					<Label for="fix-history" class="text-foreground font-normal">{t('Remove wrong positions: adds buttons to the History tab. What you remove disappears on all of the family\'s devices')}</Label>
					<Switch id="fix-history" checked={app.fixHistory} onCheckedChange={(v) => app.setFixHistory(v)} />
				</div>
			</div>
		</details>
	{/if}
</div>

<Dialog.Root bind:open={confirmForget}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{demo ? t('Delete the demo?') : t('Delete everything on this device?')}</Dialog.Title>
			<Dialog.Description>
				{#if demo}
					{t('Only the demo is deleted. A family of your own on this device is kept.')}
				{:else}
					{t("This removes the channel key, places and all stored positions and events from this browser. It can't be undone. Other devices are not affected.")}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		{#if others.length}
			<p class="text-destructive text-sm font-medium">{t('This also deletes {names}, which you left earlier but is still on this device.', { names: andList(others) })}</p>
		{/if}
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (confirmForget = false)}>{t('Cancel')}</Button>
			<Button variant="destructive" onclick={() => { confirmForget = false; app.disconnect(true); }}>{t('Delete')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={shareOpen} onOpenChange={closeShare}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('Add another phone or computer')}</Dialog.Title>
			<Dialog.Description>
				{#if mustPaste()}
					{t('Copy the link and send it privately. On the other device, open Lykta in Home Assistant, choose "My family is already set up" and paste it. Anyone who has the link can see where your trackers are.')}
				{:else}
					{t("Scan with the other phone's camera to open Lykta with your family's setup. Anyone who scans this can see where your trackers are, so only show it to people you trust.")}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex justify-center">
			{#if mustPaste()}
				<!-- a QR code would open an address that only works inside Home Assistant -->
			{:else if shareQr}
				<img src={shareQr} alt={t("QR code with your family's setup link")} class="size-64 rounded-lg bg-white p-1" />
			{:else if shareUrl}
				<div class="text-muted-foreground flex size-64 items-center justify-center text-center text-xs">
					{t('The setup is too large for a QR code. Copy the link instead.')}
				</div>
			{/if}
		</div>
		<Dialog.Footer class="gap-2 sm:justify-center">
			<Button variant="outline" onclick={copyLink}><Copy />{t('Copy link')}</Button>
			{#if typeof navigator !== 'undefined' && 'share' in navigator}
				<Button variant="outline" onclick={nativeShare}><Share2 />{t('Share…')}</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<AddRadioDialog bind:open={addRadio} />

<MeshtasticDialog bind:open={updateRadio} />
