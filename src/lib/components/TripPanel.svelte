<script lang="ts">
	/* Settings: trips (trips.svelte.ts). Teachers make one here; families open the link they get, or paste it. */
	import { tick } from 'svelte';
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { radioSlot } from '#lib/mesh/radio.js';
	import { MAX_DAYS } from '#lib/mesh/trip.js';
	import { PRESET_LABELS, REGION_LABELS, guessRegion, registerGroup } from '#lib/setup.svelte.js';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import TripBeta from './TripBeta.svelte';
	import Backpack from '@lucide/svelte/icons/backpack';

	let open = $state(false);
	let busy = $state(false);
	let error = $state('');
	let pasted = $state('');
	let name = $state('');
	let from = $state('');
	let to = $state('');

	const p = $derived(app.profile as any);
	let region = $state(guessRegion());
	let preset = $state(0);
	const known = $derived(p?.family?.region != null); // set up on this device; one that got a link has to be told

	/** For <input type="datetime-local">: tomorrow at a certain hour. */
	function tomorrow(hour: number) {
		const d = new Date();
		d.setDate(d.getDate() + 1);
		const two = (x: number) => String(x).padStart(2, '0');
		return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(hour)}:00`;
	}
	function start() {
		name = '';
		error = '';
		from = tomorrow(8);
		to = tomorrow(16);
		region = p.family?.region ?? guessRegion();
		preset = p.family?.preset ?? 0;
		open = true;
	}
	async function create(ev: Event) {
		ev.preventDefault();
		const s = Date.parse(from) / 1000, e = Date.parse(to) / 1000;
		error = '';
		if (!name.trim()) return (error = t('Give the trip a name'));
		if (!(e > s) || e <= Date.now() / 1000) return (error = t('The end has to be after the start, and not already passed'));
		if (e - s > MAX_DAYS * 86400) return (error = t('A trip can be at most {n} days', { n: MAX_DAYS }));
		busy = true;
		try {
			const channel = p.channels.find((c: any) => c.key)?.name;
			const slot = radioSlot({ region, preset, channelNum: p.family?.channelNum ?? 0, name: channel });
			await app.trips.create(await registerGroup(p.broker), { n: name.trim(), s, e, r: { region, preset, slot } });
			open = false;
			void tick().then(() => document.getElementById(`trip-${app.trips.staff.at(-1)?.link.t}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
			toast.success(t('The trip is ready'), { description: t('Now invite the families. You find the trip at the top of the page.') });
		} catch (err: any) {
			error = t(err.message);
		}
		busy = false;
	}
	function paste(ev: Event) {
		ev.preventDefault();
		if (app.trips.openLink(pasted)) pasted = '';
		else toast.error(t("That isn't a valid trip link"));
	}
</script>

<section id="settings-trips" class="grid scroll-mt-16 gap-2">
	<h4 class="font-semibold">{t('Trips')} <TripBeta /></h4>
	<p class="text-muted-foreground text-xs">
		{t("For a school trip or a day out: families share a child's tracker with the teachers until it's over. The teachers see that child only, and the families don't see each other's children.")}
	</p>
	<TripBeta note />
	<Button variant="outline" onclick={start}><Backpack />{t('Create a trip')}</Button>
	<form class="flex gap-2" onsubmit={paste}>
		<Input bind:value={pasted} autocomplete="off" placeholder={t('Or paste a trip link')} aria-label={t('Trip link')} />
		<Button type="submit" variant="outline" class="h-auto self-stretch" disabled={!pasted.trim()}>{t('Open')}</Button>
	</form>
</section>

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-sm">
		<form class="grid gap-4" onsubmit={create}>
			<Dialog.Header>
				<Dialog.Title>{t('Create a trip')}</Dialog.Title>
				<Dialog.Description>{t('For whoever is responsible for the children. You need a gateway to bring along, with internet from a phone.')}</Dialog.Description>
			</Dialog.Header>
			<TripBeta note />
			<div class="grid gap-1.5"><Label for="tn">{t('Name')}</Label><Input id="tn" bind:value={name} maxlength={40} autocomplete="off" placeholder={t('e.g. Class 4B to the zoo')} /></div>
			<div class="grid gap-1.5"><Label for="ts">{t('Starts')}</Label><Input id="ts" type="datetime-local" bind:value={from} /></div>
			<div class="grid gap-1.5"><Label for="te">{t('Ends')}</Label><Input id="te" type="datetime-local" bind:value={to} /></div>
			{#if !known}
				<div class="grid gap-1.5">
					<Label for="tr">{t("Your gateway's radio settings")}</Label>
					<select id="tr" bind:value={region} class="border-input bg-background h-9 rounded-md border px-2 text-sm">
						{#each Object.entries(REGION_LABELS) as [v, label]}<option value={+v}>{t(label)}</option>{/each}
					</select>
					<select bind:value={preset} aria-label={t('Radio speed')} class="border-input bg-background h-9 rounded-md border px-2 text-sm">
						{#each Object.entries(PRESET_LABELS) as [v, label]}<option value={+v}>{t(label)}</option>{/each}
					</select>
					<p class="text-muted-foreground text-xs">{t("The children's trackers must use the same.")}</p>
				</div>
			{/if}
			<p class="text-muted-foreground text-xs">
				{t("When the trip ends, the children's names and positions are deleted from the teachers' devices.")}
			</p>
			{#if error}<p class="text-destructive text-sm">{error}</p>{/if}
			<Dialog.Footer><Button type="submit" disabled={busy}>{t('Create')}</Button></Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
