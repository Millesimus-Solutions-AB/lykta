<script lang="ts">
	import { andList } from '#lib/format.js';
	/* First-run checklist: gateway online → a tracker reporting → Home and another place marked. */
	import { groupsWork } from '#lib/site.svelte.js';
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import Check from '@lucide/svelte/icons/check';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import X from '@lucide/svelte/icons/x';
	import LocateFixed from '@lucide/svelte/icons/locate-fixed';
	import MapPin from '@lucide/svelte/icons/map-pin';

	const key = $derived(`lykta:gs-dismissed:${app.profile?.kind === 'mqtt' ? (app.profile as any).topic : app.profile?.kind}`);
	let dismissed = $state(false);
	$effect(() => {
		dismissed = localStorage.getItem(key) === '1';
	});
	const since = Date.now() / 1000;

	// A gateway with Lykta's firmware reports to the server by itself. Others are only noticed when a radio is heard.
	const gatewayOk = $derived(app.stats.decoded > 0 || !!app.lyktaGateway?.online || app.nodes.some((n) => n.last_heard));
	/** Started without a gateway: being in a group takes its place in the list. */
	const viaGroup = $derived(app.choseNoGateway && app.noGateway && groupsWork());
	const firstOk = $derived(viaGroup ? !!app.group : gatewayOk);
	const tracked = $derived(app.tracked);
	const trackerOk = $derived(tracked.some((n) => n.pos_time));
	const hasHome = $derived(app.zones.some((z) => z.kind === 'home'));
	const hasSchool = $derived(app.zones.some((z) => z.kind !== 'home')); // school, work, practice, the dog park…
	const allDone = $derived(firstOk && trackerOk && hasHome && hasSchool);
	const waitingLong = $derived(app.now - since > 180);
	const show = $derived(!dismissed && app.profile && app.profile.kind !== 'demo' && !allDone);

	function dismiss() {
		localStorage.setItem(key, '1');
		dismissed = true;
	}
	function pick(kind: 'home' | 'school') {
		app.pendingZoneKind = kind;
		app.addZoneMode = true;
		toast(kind === 'home' ? t('Click on the map where you live') : t('Click on the map at a place you want alerts for: school, work, practice…'));
	}
	function useMyLocation() {
		if (!navigator.geolocation) return pick('home');
		navigator.geolocation.getCurrentPosition(
			(p) => {
				app.tracker.addZone({ name: t('Home'), kind: 'home', lat: p.coords.latitude, lon: p.coords.longitude, radius: 60 });
				app.focus(p.coords.latitude, p.coords.longitude, 16);
				toast.success(t('Home added'), { description: t('Drag it on the map under Places if it is a bit off.') });
			},
			() => pick('home'),
			{ enableHighAccuracy: true, timeout: 15000 }
		);
	}
</script>

{#if show}
	<section class="bg-muted/40 mx-3 mt-3 rounded-xl border p-3">
		<div class="mb-2 flex items-center justify-between">
			<h3 class="text-sm font-semibold">{t('Getting started')}</h3>
			<Button size="icon-xs" variant="ghost" onclick={dismiss} aria-label={t('Hide')}><X /></Button>
		</div>
		<ol class="grid gap-3 text-sm">
			{#snippet status(done: boolean, active: boolean)}
				<span class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full {done ? 'bg-success text-white' : 'border'}">
					{#if done}<Check class="size-3" />{:else if active}<LoaderCircle class="text-muted-foreground size-3 animate-spin" />{/if}
				</span>
			{/snippet}
			<li class="flex gap-2.5">
				{@render status(firstOk, !firstOk && !viaGroup)}
				<div class="grid gap-1">
					{#if viaGroup}
						<span class={firstOk ? 'text-muted-foreground' : 'font-medium'}>{t('Join a group with other families')}</span>
						{#if !firstOk}
							<span class="text-muted-foreground text-xs">{t("Without a gateway of your own, your trackers are seen through theirs. Open the group link you got, or create a group.")}</span>
							<Button size="xs" variant="outline" class="w-fit" onclick={() => app.openSettings('settings-group')}>{t('Open Settings')}</Button>
						{/if}
					{:else}
					<span class={gatewayOk ? 'text-muted-foreground' : 'font-medium'}>{gatewayOk ? t('Home gateway online') : t('Waiting for the home gateway')}</span>
					{#if !gatewayOk}
						<span class="text-muted-foreground text-xs">{t("Make sure it's plugged in and on WiFi.")}</span>
						{#if waitingLong}
							<ul class="text-muted-foreground list-disc pl-4 text-xs">
								{#if app.warning}<li class="text-destructive">{t(app.warning)}</li>{/if}
								<li>{t("Check the gateway's MQTT root topic matches exactly.")}</li>
								<li>{t('Check its WiFi: the Meshtastic screen or app shows the IP address when connected.')}</li>
								<li>{t('Restart the gateway once after changing settings.')}</li>
							</ul>
						{/if}
					{/if}
					{/if}
				</div>
			</li>
			<li class="flex gap-2.5">
				{@render status(trackerOk, firstOk && !trackerOk)}
				<div class="grid gap-1">
					<span class={trackerOk ? 'text-muted-foreground' : 'font-medium'}>
						{#if trackerOk}
							{t('{names} on the map', { names: andList(tracked.filter((n) => n.pos_time).map((n) => n.name)) })}
						{:else}
							{tracked.length ? t('Waiting for {names}', { names: andList(tracked.map((n) => n.name)) }) : t('Waiting for a tracker')}
						{/if}
					</span>
					{#if !trackerOk}
						{#if tracked.length}
							<span class="text-muted-foreground text-xs">
								{t('Waiting for the first position. Take the tracker outside for a minute so the GPS can find satellites.')}
							</span>
						{:else if viaGroup}
							<span class="text-muted-foreground text-xs">{t('Set up a tracker under Settings, so the group knows which one to look for.')}</span>
						{:else}
							<span class="text-muted-foreground text-xs">{t('Star the tracker in the list of radios when it appears.')}</span>
							<Button size="xs" variant="outline" class="w-fit" onclick={() => app.showRadios()}>{t('Show radios')}</Button>
						{/if}
					{/if}
				</div>
			</li>
			<li class="flex gap-2.5">
				{@render status(hasHome, false)}
				<div class="grid gap-1">
					<span class={hasHome ? 'text-muted-foreground' : 'font-medium'}>{t('Mark home')}</span>
					{#if !hasHome}
						<div class="flex flex-wrap gap-1.5">
							<Button size="xs" onclick={useMyLocation}><LocateFixed />{t("I'm at home now")}</Button>
							<Button size="xs" variant="outline" onclick={() => pick('home')}><MapPin />{t('Pick on map')}</Button>
						</div>
					{/if}
				</div>
			</li>
			<li class="flex gap-2.5">
				{@render status(hasSchool, false)}
				<div class="grid gap-1">
					<span class={hasSchool ? 'text-muted-foreground' : 'font-medium'}>{t('Mark another place (school, work…)')}</span>
					{#if !hasSchool}
						<Button size="xs" variant="outline" class="w-fit" onclick={() => pick('school')}><MapPin />{t('Pick on map')}</Button>
					{/if}
				</div>
			</li>
		</ol>
	</section>
{/if}
