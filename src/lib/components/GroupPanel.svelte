<script lang="ts">
	/* Settings: a group of families that lend each other their home gateways (see mesh/group.js). */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { ago } from '#lib/format.js';
	import { registerGroup } from '#lib/setup.svelte.js';
	import { isOlder } from '#lib/firmware.svelte.js';
	import { firmwareRelease } from '#lib/flash.js';
	import NoGatewayNote from './NoGatewayNote.svelte';
	import FirmwareDialog from './setup/FirmwareDialog.svelte';
	import { groupLink, parseGroupLink } from '#lib/mesh/group.js';
	import { brokerForLink, groupsWork, knownBroker, linkBase } from '#lib/site.svelte.js';
	import { toast } from 'svelte-sonner';
	import QRCode from 'qrcode';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import Users from '@lucide/svelte/icons/users';
	import QrCode from '@lucide/svelte/icons/qr-code';
	import Copy from '@lucide/svelte/icons/copy';
	import Check from '@lucide/svelte/icons/check';
	import Cpu from '@lucide/svelte/icons/cpu';
	import CircleArrowUp from '@lucide/svelte/icons/circle-arrow-up';
	import LogOut from '@lucide/svelte/icons/log-out';

	const g = $derived(app.group);
	/** Only a gateway with Lykta's firmware can pass packets on, and groups are for families that help each other. */
	const gw = $derived(app.lyktaGateway);
	let firmware = $state(false);
	let offered = $state<string | null>(null);
	firmwareRelease().then((r) => (offered = r?.version ?? null));
	const newer = $derived(!!gw && !!offered && isOlder(gw.version, offered));
	let busy = $state(false);
	let pasted = $state('');
	let share = $state(false);
	let leaving = $state(false);
	let qr = $state('');
	const url = $derived(g && share ? groupLink(linkBase(), { ...g.link, b: brokerForLink(g.link.b) }) : '');

	async function create() {
		busy = true;
		try {
			app.joinGroup(await registerGroup((app.profile as any).broker));
		} catch (e: any) {
			toast.error(t("Couldn't create the group"), { description: t(e.message) });
		}
		busy = false;
	}
	function openPasted(e: Event) {
		e.preventDefault();
		const link = parseGroupLink(pasted);
		if (!link) return toast.error(t("That isn't a valid group link"));
		pasted = '';
		app.pendingGroup = { ...(link as any), b: knownBroker((link as any).b) };
	}
	async function openShare() {
		qr = '';
		share = true;
		qr = await QRCode.toDataURL(groupLink(linkBase(), { ...g!.link, b: brokerForLink(g!.link.b) }), { margin: 2, width: 320, errorCorrectionLevel: 'L' }).catch(() => '');
	}
	async function copy() {
		try {
			await navigator.clipboard.writeText(url);
			toast.success(t('Group link copied'));
		} catch {
			toast.error(t("Couldn't copy the link"));
		}
	}
</script>

<section id="settings-group" class="grid scroll-mt-4 gap-2">
	<h4 class="font-semibold">{t('Group with other families')}</h4>
	{#if !groupsWork() && !g}
		<p class="text-muted-foreground text-xs">
			{t("Groups let families pick up each other's trackers. That needs everyone's gateway on the same Lykta server, and in Home Assistant each family has a server of its own, so groups don't work here yet.")}
		</p>
		{#if newer}
			<Button variant="outline" onclick={() => (firmware = true)}><CircleArrowUp />{t("Update the gateway's firmware")}</Button>
		{/if}
	{:else}
	{#if !g}
		<p class="text-sm font-medium">{t("Turn every friend's home into coverage for your child")}</p>
		<ul class="text-muted-foreground grid gap-1.5 text-xs">
			{#each [t("See your child in more places: friends' gateways pick up the tracker where yours can't reach."), t('Stays private: positions are locked with your family key, so nobody else in the group can read them.'), t('No subscription and nothing more to buy. The more families that join, the better it gets for everyone.')] as line}
				<li class="flex gap-2"><Check class="text-success mt-0.5 size-3.5 shrink-0" />{line}</li>
			{/each}
		</ul>
	{/if}
	{#if g}
		<p class="text-muted-foreground text-xs">
			{#if g.status !== 'connected'}
				{t(g.status)}{g.detail ? ` · ${t(g.detail)}` : ''}
			{:else}
				{g.families <= 1 ? t('No other family has joined yet.') : t('{n} families in the group.', { n: g.families })}
				{g.received
					? t('{n} reports from your trackers came through the group, last {ago}.', { n: g.received, ago: ago(g.last!, app.now) })
					: t('Nothing from your trackers has come through the group since you opened Lykta.')}
			{/if}
		</p>
	{/if}
	{#if gw || app.noGateway}
		{#if !gw}<NoGatewayNote />{/if}
		{#if g}
			{#if gw}<p class="text-muted-foreground text-xs">
				{#if !app.groupReachable}
					{t("This group is on another Lykta server than your gateway, so your gateway can't help the others.")}
				{:else if !gw.online}
					{t("Your gateway is offline, so it isn't helping the others right now.")}
				{:else if gw.passedOn}
					{t('Your gateway has passed on {n} reports for the others since it started.', { n: gw.passedOn })}
				{:else}
					{t("Your gateway listens for the others' trackers. It hasn't passed anything on since it started.")}
				{/if}
			</p>{/if}
			<div class="grid grid-cols-2 gap-2">
				<Button variant="outline" onclick={openShare}><QrCode />{t('Invite a family')}</Button>
				<Button variant="outline" onclick={() => (leaving = true)}><LogOut />{t('Leave the group')}</Button>
			</div>
		{:else}
			<Button variant="outline" onclick={create} disabled={busy}><Users />{t('Create a group')}</Button>
			<form class="flex gap-2" onsubmit={openPasted}>
				<Input bind:value={pasted} autocomplete="off" placeholder={t('Or paste a group link')} aria-label={t('Group link')} />
				<Button type="submit" variant="outline" disabled={!pasted.trim()}>{t('Join')}</Button>
			</form>
		{/if}
		{#if newer}
			<Button variant="outline" onclick={() => (firmware = true)}><CircleArrowUp />{t("Update the gateway's firmware")}</Button>
		{/if}
	{:else}
		<div class="bg-muted/60 grid gap-2 rounded-lg p-3 text-xs">
			<p>
				{g
					? t("Your gateway doesn't run Lykta's firmware, so it isn't helping the others in the group yet. The upgrade takes about 3 minutes.")
					: t("One quick step first: upgrade your home gateway to Lykta's firmware. Plug it into a computer and press one button. It takes about 3 minutes and keeps all settings.")}
			</p>
			<Button onclick={() => (firmware = true)}><Cpu />{t('Upgrade my gateway')}</Button>
			{#if g}<Button variant="outline" onclick={() => (leaving = true)}><LogOut />{t('Leave the group')}</Button>{/if}
		</div>
	{/if}
	{/if}
</section>

<FirmwareDialog bind:open={firmware} />

<Dialog.Root bind:open={share}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('Invite a family')}</Dialog.Title>
			<Dialog.Description>
				{t("Only send this to families you know. Anyone with the link can join and see the group's radio numbers and when they are heard, but no positions or names.")}
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex justify-center">
			{#if qr}<img src={qr} alt={t('QR code with the group link')} class="size-64 rounded-lg bg-white p-1" />{/if}
		</div>
		<Dialog.Footer class="sm:justify-center"><Button variant="outline" onclick={copy}><Copy />{t('Copy link')}</Button></Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={leaving}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('Leave the group?')}</Dialog.Title>
			<Dialog.Description>
				{t("The other families' gateways stop passing on your trackers. To come back you need the group link again.")}
			</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (leaving = false)}>{t('Cancel')}</Button>
			<Button variant="destructive" onclick={() => { leaving = false; app.leaveGroup(); }}>{t('Leave')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
