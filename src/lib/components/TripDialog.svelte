<script lang="ts">
	import TripBeta from './TripBeta.svelte';
	/* A trip link was opened (share a tracker, or follow as a teacher), or a tracker is to be changed back.
	 * The tracker is changed over Bluetooth or USB, see planTripStart and planTripBack in mesh/radio.js. */
	import { app } from '#lib/state.svelte.js';
	import type { Share, TripLink } from '#lib/trips.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { ahead } from '#lib/format.js';
	import { groupsWork } from '#lib/site.svelte.js';
	import { profileLabel } from '#lib/profiles.js';
	import * as M from '#lib/mesh/protocol.js';
	import { BleConn, SerialConn } from '#lib/mesh/connections.js';
	import { applyPlan, planTripBack, planTripStart } from '#lib/mesh/radio.js';
	import { TRIP_CHANNEL_NAME } from '#lib/mesh/trip.js';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import Bluetooth from '@lucide/svelte/icons/bluetooth';
	import Usb from '@lucide/svelte/icons/usb';
	import Check from '@lucide/svelte/icons/check';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';

	const d = $derived(app.trips.dialog);
	const back = $derived(d && 'back' in d ? (d.back as Share) : null);
	const link = $derived(d && 'link' in d ? (d.link as TripLink) : null);

	let phase = $state<'idle' | 'connecting' | 'changing' | 'done'>('idle');
	let reach = $state<'asking' | 'ok' | 'ended' | 'unreachable'>('asking');
	let error = $state('');
	let nodeId = $state('');
	let shownName = $state('');
	let sparse = $state(true);
	let progress = $state({ label: '', i: 0, n: 1 });
	const busy = $derived(phase === 'connecting' || phase === 'changing');

	const bleOk = BleConn.supported(), usbOk = SerialConn.supported();
	const over = $derived(!!link && app.now >= link.e);
	const staffAlready = $derived(!!link && app.trips.staff.some((x) => x.link.t === link.t));
	/** Our trackers that can be shared: not on another trip already. */
	const choices = $derived(link ? app.tracked.filter((n) => { const s = app.trips.shareOf(n.id); return !s || (s.link.t === link.t && s.state === 'start'); }) : []);
	const node = $derived(app.nodes.find((n) => n.id === (back?.node ?? nodeId)));

	// Set up for each new link or tracker.
	$effect(() => {
		const now = d;
		if (!now) return;
		return untrack(() => {
			phase = 'idle';
			error = '';
			sparse = true;
			nodeId = '';
			return holdUpdates(); // never reload the page while talking to a radio
		});
	});
	const sharing = $derived(!!link && !link.sk && !over && app.canGroup && groupsWork());
	$effect(() => {
		const now = d;
		if (!sharing || !now) return;
		untrack(() => {
			reach = 'asking';
			void app.trips.check(link!).then((r) => app.trips.dialog === now && (reach = r));
		});
	});
	// The trackers can turn up after the dialog, when Lykta was started by the link.
	$effect(() => {
		if (!link || phase !== 'idle' || choices.some((n) => n.id === nodeId)) return;
		const first = choices.find((n) => app.trips.shareOf(n.id)) ?? choices.find((n) => (n.kind ?? 'person') === 'person') ?? choices[0];
		untrack(() => pick(first?.id ?? ''));
	});
	function pick(id: string) {
		nodeId = id;
		const n = app.nodes.find((x) => x.id === id);
		shownName = app.trips.shareOf(id)?.name ?? (n?.alias || n?.name || '').slice(0, 30);
	}
	function close() {
		if (!busy) app.trips.dialog = null;
	}

	function followAsTeacher() {
		app.trips.join(link!);
		toast.success(t('You follow {trip}', { trip: link!.n }));
		close();
	}

	async function change(type: 'ble' | 'serial') {
		error = '';
		phase = 'connecting';
		let conn: any = null, touched = false;
		const target = node!, p = app.profile as any;
		try {
			conn = type === 'ble' ? new BleConn() : new SerialConn();
			await conn.start();
			await conn.ready();
			const id = M.nodeId(conn.myNum);
			if (id !== target.id) throw new Error(t('That is another radio ({id}), not {name}.', { id: conn.owner?.long_name || id, name: target.name }));
			const ch = p.channels.find((c: any) => c.key);
			const family = { name: ch.name, psk: M.b64decode(ch.key) };
			let steps: any, done: () => void;
			if (back) {
				const s = back, prev = s.prev;
				steps = (planTripBack as any)(conn, { family, tripName: TRIP_CHANNEL_NAME, profile: prev });
				done = () => app.trips.returned(s, prev);
			} else {
				const profile = sparse && target.profile !== 'longlife' ? 'longlife' : null;
				const old = app.trips.shareOf(target.id);
				const name = shownName.trim() || target.name;
				// Throws if this tracker can't be shared, so try before anything is written down.
				(planTripStart as any)(conn, { family, tripKey: old?.key ?? M.b64encode(M.randomPsk()), tripName: TRIP_CHANNEL_NAME, radio: link!.r, profile });
				const s = app.trips.begin(link!, target, name, profile);
				steps = (planTripStart as any)(conn, { family, tripKey: s.key, tripName: TRIP_CHANNEL_NAME, radio: link!.r, profile });
				done = () => app.trips.shared(s, name, profile);
			}
			phase = 'changing';
			touched = true;
			await (applyPlan as any)(conn, steps, (label: string, i: number, n: number) => (progress = { label, i, n }));
			done();
			phase = 'done';
		} catch (e: any) {
			phase = 'idle';
			error = e?.name === 'NotFoundError' ? '' : t(e?.message || String(e)); // NotFoundError = picker closed
			if (touched) error += ' ' + t('The tracker may be half changed. Connect to it again before you leave it.');
		}
		await conn?.stop?.()?.catch?.(() => {});
	}
</script>

{#snippet radio()}
	{#if phase === 'changing'}
		<div class="grid gap-2" role="status">
			<p class="flex items-center gap-2 text-sm"><LoaderCircle class="size-4 animate-spin" />{t(progress.label || 'Connecting…')}</p>
			<Progress value={(progress.i / progress.n) * 100} />
			<p class="text-muted-foreground text-xs">{t('Keep the tracker close until this is done.')}</p>
		</div>
	{:else}
		<div class="grid gap-2 sm:grid-cols-2">
			<Button size="lg" disabled={!bleOk || busy || !node} onclick={() => change('ble')}>
				{#if busy}<LoaderCircle class="animate-spin" />{:else}<Bluetooth />{/if}{t('Connect with Bluetooth')}
			</Button>
			<Button size="lg" variant="outline" disabled={!usbOk || busy || !node} onclick={() => change('serial')}><Usb />{t('Connect with USB cable')}</Button>
		</div>
		{#if !bleOk && !usbOk}
			<p class="text-muted-foreground text-xs">{t("This browser can't connect to radios. Use Chrome or Edge on Android or a computer, or the free Bluefy browser on iPhone.")}</p>
		{/if}
	{/if}
	{#if error}<p class="text-destructive text-sm" role="alert">{error}</p>{/if}
{/snippet}

<!-- Stays open while a radio is being changed: close() then does nothing. -->
<Dialog.Root bind:open={() => !!d, (o) => !o && close()}>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-md" showCloseButton={!busy}>
		{#if back}
			<Dialog.Header>
				<Dialog.Title>{t("Change {name}'s tracker back", { name: node?.name ?? back.name })}</Dialog.Title>
				<Dialog.Description>
					{phase === 'done'
						? t("The tracker is only yours again. It restarts and is silent for up to a minute.")
						: t('Positions go to your family only again, and {trip} loses its key. Hold the tracker close to this device.', { trip: back.link.n })}
				</Dialog.Description>
			</Dialog.Header>
			{#if phase === 'done'}
				<p class="text-success flex items-center gap-2 text-sm font-medium"><Check class="size-4" />{t('No longer shared')}</p>
				<Dialog.Footer><Button onclick={close}>{t('Close')}</Button></Dialog.Footer>
			{:else}{@render radio()}{/if}
		{:else if link}
			{#if !groupsWork()}
				<Dialog.Header>
					<Dialog.Title>{t("Trips don't work here yet")}</Dialog.Title>
					<Dialog.Description>{t('In Home Assistant each family has a server of its own, and a trip needs everyone on the same one.')}</Dialog.Description>
				</Dialog.Header>
				<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
			{:else if over}
				<Dialog.Header><Dialog.Title>{t('{trip} is already over', { trip: link.n })}</Dialog.Title></Dialog.Header>
				<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
			{:else if !app.canGroup}
				<Dialog.Header>
					<Dialog.Title>{t('Set up Lykta on this device first')}</Dialog.Title>
					<Dialog.Description>
						{link.sk
							? t("Open the school's setup link on this device, then open the trip link again.")
							: t('Open your own family here, then open the trip link again.')}
					</Dialog.Description>
				</Dialog.Header>
				<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
			{:else if link.sk}
				<Dialog.Header>
					<Dialog.Title>{staffAlready ? t('You already follow {trip}', { trip: link.n }) : t('Follow {trip} as a teacher?', { trip: link.n })}</Dialog.Title>
					<Dialog.Description>
						{t("You'll see the children who have been shared, until {time}. Then their names and positions are deleted from this device.", { time: ahead(link.e) })}
					</Dialog.Description>
				</Dialog.Header>
				{#if !staffAlready}<TripBeta note />{/if}
				<Dialog.Footer>
					{#if staffAlready}<Button onclick={close}>{t('OK')}</Button>
					{:else}
						<Button variant="outline" onclick={close}>{t('Cancel')}</Button>
						<Button onclick={followAsTeacher}>{t('Follow')}</Button>
					{/if}
				</Dialog.Footer>
			{:else if phase === 'done'}
				<Dialog.Header>
					<Dialog.Title>{t('{name} is shared with {trip}', { name: shownName || node?.name, trip: link.n })}</Dialog.Title>
					<Dialog.Description>{t('The tracker restarts and is silent for up to a minute.')}</Dialog.Description>
				</Dialog.Header>
				<p class="text-sm">{t("Afterwards, connect to the tracker and change it back. Lykta reminds you. The teachers' Lykta stops showing your child when the trip ends, but it's only certain once the tracker has been changed back.")}</p>
				<Dialog.Footer><Button onclick={close}>{t('Close')}</Button></Dialog.Footer>
			{:else}
				<Dialog.Header>
					<Dialog.Title>{t('Share a tracker with {trip}?', { trip: link.n })}</Dialog.Title>
					<Dialog.Description>{t('Until {time}. Go on only if the link came straight from the teacher.', { time: ahead(link.e) })}</Dialog.Description>
				</Dialog.Header>
				{#if reach === 'ended' || reach === 'unreachable'}
					<p class="text-destructive text-sm" role="alert">
						{reach === 'ended' ? t('A teacher has already ended this trip.') : t("The trip can't be reached. It may be on another Lykta server, or you may be offline. Nothing was changed.")}
					</p>
					<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
				{:else if !choices.length}
					<p class="text-sm">{app.tracked.length ? t('All your trackers are already shared.') : t('You have no trackers to share yet.')}</p>
					<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
				{:else}
					<div class="grid gap-3 text-sm">
						<TripBeta note />
						<ul class="text-muted-foreground grid list-disc gap-1 pl-4 text-xs">
							<li>{t("The teachers see this tracker's position and the name you choose. Not your other trackers, places or history, and not the battery.")}</li>
							{#if app.now < link.s}<li>{t("The teachers' Lykta shows no positions before the trip starts, {time}.", { time: ahead(link.s) })}</li>{/if}
							<li>{t("Other families can't see your child. They can see the radio's number and when it is heard.")}</li>
							<li>{t("You see your child as usual, when the teachers' gateway hears the tracker and has internet.")}</li>
						</ul>
						{#if choices.length > 1}
							<div class="grid gap-1.5">
								<Label for="trip-node">{t('Tracker')}</Label>
								<select id="trip-node" value={nodeId} disabled={busy} onchange={(e) => pick(e.currentTarget.value)} class="border-input bg-background h-9 rounded-md border px-2 text-sm">
									{#each choices as n (n.id)}<option value={n.id}>{n.name}</option>{/each}
								</select>
							</div>
						{/if}
						<div class="grid gap-1.5">
							<Label for="trip-name">{t('Name the teachers see')}</Label>
							<Input id="trip-name" bind:value={shownName} disabled={busy} maxlength={30} autocomplete="off" />
						</div>
						{#if node?.profile !== 'longlife'}
							<div class="flex items-center justify-between gap-3">
								<Label for="trip-sparse" class="grid font-normal">
									{t('Send every 5 minutes during the trip')}
									<span class="text-muted-foreground text-xs">
										{t('Recommended: many trackers in one place disturb each other if they send more often.')}
										{node?.profile && profileLabel(node.profile) ? t('Goes back to "{profile}" afterwards.', { profile: profileLabel(node.profile)! }) : ''}
									</span>
								</Label>
								<Switch id="trip-sparse" bind:checked={sparse} disabled={busy} />
							</div>
						{/if}
						{#if !app.lyktaGateway && !app.noGateway}
							<p class="text-warning text-xs">{t("Your home gateway can't pass on the tracker while it's shared, so you won't see it at home. Change it just before leaving.")}</p>
						{/if}
						{#if reach === 'asking'}<p class="text-muted-foreground flex items-center gap-2 text-xs"><LoaderCircle class="size-3.5 animate-spin" />{t('Checking the trip…')}</p>
						{:else}{@render radio()}{/if}
					</div>
				{/if}
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
