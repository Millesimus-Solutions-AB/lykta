<script lang="ts">
	/* A teacher's view of a trip: the children who are shared, those without a position for longest first. */
	import { app } from '#lib/state.svelte.js';
	import type { StaffTrip } from '#lib/trips.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { ago, ahead, freshness, shownColor, textOn } from '#lib/format.js';
	import { forParents, tripLink } from '#lib/mesh/trip.js';
	import { brokerForLink, linkBase } from '#lib/site.svelte.js';
	import { toast } from 'svelte-sonner';
	import QRCode from 'qrcode';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import TripBeta from './TripBeta.svelte';
	import Backpack from '@lucide/svelte/icons/backpack';
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import Copy from '@lucide/svelte/icons/copy';
	import QrCode from '@lucide/svelte/icons/qr-code';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Flag from '@lucide/svelte/icons/flag';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';

	let { trip }: { trip: StaffTrip } = $props();

	const l = $derived(trip.link);
	const kids = $derived(app.trips.kids(trip));
	const fresh = $derived(kids.filter((k) => !k.approved).reverse()); // the latest first
	const sure = $derived(fresh.filter((k) => !k.clash && !k.twin));
	// The others by name, so that the rows don't change places each time a position arrives.
	const early = $derived(app.now < l.s);
	const isQuiet = (k: any) => !early && (!k.pos_time || freshness(k, app.now) !== 'fresh');
	const list = $derived(kids.filter((k) => k.approved).sort((a, b) =>
		+isQuiet(b) - +isQuiet(a) || (isQuiet(a) ? (a.pos_time ?? 0) - (b.pos_time ?? 0) : 0) || a.name.localeCompare(b.name)));
	const quiet = $derived(list.filter(isQuiet).length);
	const status = $derived(app.trips.status[l.t]);
	const brought = $derived(app.trips.gateway?.t === l.t);
	const id = $props.id();

	let share = $state<null | 'families' | 'teachers'>(null);
	let shareOpen = $state(false);
	let ending = $state(false);
	let qr = $state('');
	function link(who: 'families' | 'teachers') {
		const x = { ...l, b: brokerForLink(l.b) };
		return tripLink(linkBase(), who === 'teachers' ? x : forParents(x));
	}
	const url = $derived(share ? link(share) : '');
	async function openShare(who: 'families' | 'teachers') {
		qr = '';
		share = who;
		shareOpen = true;
		qr = await QRCode.toDataURL(link(who), { margin: 2, width: 320, errorCorrectionLevel: 'L' }).catch(() => '');
	}
	async function copy() {
		try {
			await navigator.clipboard.writeText(url);
			toast.success(t('Link copied'));
		} catch {
			toast.error(t("Couldn't copy the link"));
		}
	}
</script>

{#if !trip.code}
	<section id="trip-{l.t}" class="mx-3 mt-3 grid scroll-mt-3 gap-3 rounded-2xl border p-3 text-sm shadow-sm" aria-label={l.n}>
		<div class="flex items-start gap-2">
			<Backpack class="mt-0.5 size-5 shrink-0" />
			<div class="min-w-0 flex-1">
				<h3 class="truncate text-base font-semibold">{l.n}</h3>
				<p class="text-muted-foreground text-xs">
					{early ? t('Starts {start}, ends {end}', { start: ahead(l.s), end: ahead(l.e) }) : t('Until {time}', { time: ahead(l.e) })}
					{#if status !== 'connected'}· {t(status ?? 'connecting')}{/if}
				</p>
			</div>
			<TripBeta />
		</div>

		{#if fresh.length}
			<div class="border-primary/40 bg-primary/5 grid gap-2 rounded-xl border p-2.5">
				<p class="text-xs">{t('New. Accept only children you know are coming.')}</p>
				{#if trip.crowded}
					<p class="text-destructive text-xs font-medium" role="alert">{t("Far more shares have come in than a class would send. Somebody may be misusing the families' link. Make a new trip and send out its link instead.")}</p>
				{/if}
				{#each fresh.slice(0, 50) as k (k.id)}
					<div class="flex items-center gap-2">
						<span class="min-w-0 flex-1 truncate font-medium">{k.name}</span>
						<Button size="icon-sm" variant="ghost" aria-label={t('Remove {name}', { name: k.name })} onclick={() => app.trips.hide(trip, k.id)}><X /></Button>
						<Button size="sm" onclick={() => app.trips.approve(trip, [k.id])}><Check />{t('Accept')}</Button>
					</div>
					{#if k.clash}
						<p class="text-destructive text-xs">{t('Two families say that tracker {id} is theirs. Ask the family before you accept.', { id: k.node })}</p>
					{:else if k.twin}
						<p class="text-warning text-xs">{t('Another child has the same name. Ask the family if this is right: tracker {id}.', { id: k.node })}</p>
					{/if}
				{/each}
				{#if fresh.length > 50}<p class="text-muted-foreground text-xs">{t('and {n} more', { n: fresh.length - 50 })}</p>{/if}
				{#if sure.length > 2 && !trip.crowded}
					<Button size="sm" variant="outline" onclick={() => app.trips.approve(trip, sure.map((k) => k.id))}>{t('Accept all {n}', { n: sure.length })}</Button>
				{/if}
			</div>
		{/if}

		{#if list.length}
			<p class="text-muted-foreground text-xs">
				{list.length === 1 ? t('1 child') : t('{n} children', { n: list.length })}{quiet ? ` · ${t('{n} without a recent position', { n: quiet })}` : ''}
			</p>
			<ul class="-my-1 divide-y">
				{#each list as k (k.id)}
					{@const f = freshness(k, app.now)}
					<li>
						<button
							class="hover:bg-muted/60 flex w-full items-center gap-2.5 rounded-lg px-1 py-2 text-left {app.followId === k.id ? 'bg-muted' : ''}"
							disabled={k.lat == null}
							onclick={() => app.follow(app.followId === k.id ? null : k.id)}
						>
							<span class="grid size-8 shrink-0 place-items-center rounded-full text-xs font-bold" style="background:{shownColor(k, f)};color:{textOn(shownColor(k, f))}">
								{[...k.name].slice(0, 2).join('').toUpperCase()}
							</span>
							<span class="min-w-0 flex-1 truncate font-medium">{k.name}</span>
							<span class="flex shrink-0 items-center gap-1.5 text-xs {isQuiet(k) ? 'text-destructive font-medium' : 'text-muted-foreground'}">
								{#if isQuiet(k)}<TriangleAlert class="size-3.5" />{/if}
								{k.pos_time ? ago(k.pos_time, app.now) : early ? '' : t('No position yet')}
							</span>
						</button>
						{#if k.forged}
							<p class="text-destructive pb-2 pl-1 text-xs font-medium" role="alert">{t("Somebody has sent false positions for {name}. Don't rely on the map: check in some other way where the child is.", { name: k.name })}</p>
						{/if}
					</li>
				{/each}
			</ul>
			{#if early}<p class="text-muted-foreground text-xs">{t('Positions are shown from {time}.', { time: ahead(l.s) })}</p>{/if}
			<p class="text-muted-foreground text-xs">{t('A help, not a head count. A tracker can be silent, left behind or out of battery.')}</p>
		{:else if !fresh.length}
			<p class="text-muted-foreground text-xs">{t('No child has been shared yet. Send the link to the families.')}</p>
		{/if}

		<div class="grid gap-1">
			<div class="flex items-center justify-between gap-3">
				<Label for="gw-{id}" class="font-normal">{t('Our gateway comes along on this trip')}</Label>
				<Switch id="gw-{id}" checked={brought} onCheckedChange={(on) => app.trips.bringGateway(l, on)} />
			</div>
			{#if brought}
				<p class="text-xs {app.lyktaGateway?.online && l.b === (app.profile as any)?.broker ? 'text-muted-foreground' : 'text-warning'}">
					{#if l.b !== (app.profile as any)?.broker}{t("This trip is on another Lykta server than your gateway, so it can't help here.")}
					{:else if !app.lyktaGateway}{t("It needs Lykta's firmware to hear the children's trackers. Upgrade it under Settings → Group with other families.")}
					{:else if !app.lyktaGateway.online}{t("Your gateway is offline. Check that it's on and connected to the phone's internet.")}
					{:else}{t('Your gateway is online and listens for the children.')}{/if}
					{#if app.group}{t("It can't help your group at the same time.")}{/if}
				</p>
			{/if}
		</div>

		<div class="flex flex-wrap gap-1.5">
			<Button size="sm" onclick={() => openShare('families')}><QrCode />{t('Invite families')}</Button>
			<Button size="sm" variant="outline" onclick={() => openShare('teachers')}><KeyRound />{t('Add a teacher')}</Button>
			<Button size="sm" variant="outline" onclick={() => (ending = true)}><Flag />{t('End the trip')}</Button>
		</div>
	</section>
{/if}

<Dialog.Root bind:open={shareOpen}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{share === 'teachers' ? t('Add a teacher') : t('Invite families')}</Dialog.Title>
			<Dialog.Description>
				{share === 'teachers'
					? t('Only for teachers on the trip. Whoever has this link can see every child until the trackers have been changed back.')
					: t("Send it to the children's families. With it they share their own child with you. It doesn't show anyone's position.")}
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex justify-center">
			{#if qr}<img src={qr} alt={t('QR code with the trip link')} class="size-64 rounded-lg bg-white p-1" />{/if}
		</div>
		<Dialog.Footer class="sm:justify-center"><Button variant="outline" onclick={copy}><Copy />{t('Copy link')}</Button></Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={ending}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('End {trip}?', { trip: l.n })}</Dialog.Title>
			<Dialog.Description>
				{t("The children disappear from all teachers' devices, and the families are told to change their trackers back. This can't be undone.")}
			</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (ending = false)}>{t('Cancel')}</Button>
			<Button variant="destructive" onclick={() => { ending = false; void app.trips.end(trip); }}>{t('End the trip')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
