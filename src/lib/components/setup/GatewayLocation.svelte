<script lang="ts">
	/* Where the home gateway stands. Most gateways have no GPS (and one indoors rarely gets a fix), so it is given a
	   fixed position: the family's Home place, or where this phone or computer is during setup. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import LocateFixed from '@lucide/svelte/icons/locate-fixed';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';

	// No fallback value: a new setup draft has no location yet, and Svelte refuses to bind undefined to a prop with one.
	let { value = $bindable() }: { value?: { lat: number; lon: number } | null } = $props();

	const home = $derived(app.zones.find((z) => z.kind === 'home'));
	let choice = $state<'home' | 'here' | 'gps'>(app.zones.some((z) => z.kind === 'home') ? 'home' : 'here');
	let here = $state<{ lat: number; lon: number; acc: number } | null>(null);
	let locating = $state(false);
	let failed = $state('');

	$effect(() => {
		value = choice === 'home' && home ? { lat: home.lat, lon: home.lon } : choice === 'here' && here ? { lat: here.lat, lon: here.lon } : null;
	});

	function locate() {
		failed = '';
		if (!navigator.geolocation) return (failed = t("This browser can't tell where it is."));
		locating = true;
		navigator.geolocation.getCurrentPosition(
			(p) => { locating = false; here = { lat: p.coords.latitude, lon: p.coords.longitude, acc: Math.round(p.coords.accuracy) }; },
			() => { locating = false; failed = t("Couldn't get the location. Allow location access, or pick another option."); },
			{ enableHighAccuracy: true, timeout: 15000 }
		);
	}

	const OPTIONS = $derived([
		...(home ? [{ v: 'home', label: t('At Home'), hint: t('Uses your Home place') }] : []),
		{ v: 'here', label: t('Where I am now'), hint: t('Choose this if you are next to the gateway') },
		{ v: 'gps', label: t('It has its own GPS'), hint: t('Leaves its position settings as they are') }
	]);
</script>

<fieldset class="grid gap-2">
	<legend class="mb-1 text-sm font-medium">{t('Where is the gateway?')}</legend>
	<p class="text-muted-foreground -mt-1 mb-1 text-xs">
		{t("Most gateways have no GPS. Lykta gives it a fixed position, so it shows on the family's map. Only your family can see it.")}
	</p>
	<div class="grid gap-1.5" role="radiogroup">
		{#each OPTIONS as o}
			<label class="hover:bg-muted/50 flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 {choice === o.v ? 'border-primary bg-muted/40' : ''}">
				<input type="radio" name="gw-loc" value={o.v} bind:group={choice} aria-label={o.label} class="accent-primary mt-1 size-4" />
				<span class="grid gap-0.5">
					<span class="text-sm">{o.label}</span>
					<span class="text-muted-foreground text-xs">{o.hint}</span>
				</span>
			</label>
		{/each}
	</div>
	{#if choice === 'here'}
		<div class="flex flex-wrap items-center gap-2">
			<Button size="sm" variant="outline" onclick={locate} disabled={locating}>
				{#if locating}<LoaderCircle class="animate-spin" />{:else}<LocateFixed />{/if}{here ? t('Locate again') : t('Use this location')}
			</Button>
			{#if here}<span class="text-muted-foreground text-xs">{t('Found, within about {m} m', { m: here.acc })}</span>{/if}
		</div>
		{#if failed}<p class="text-destructive text-xs">{failed}</p>{/if}
		{#if !here && !failed}<p class="text-muted-foreground text-xs">{t('Without a location, the gateway is set up without one.')}</p>{/if}
	{/if}
</fieldset>
