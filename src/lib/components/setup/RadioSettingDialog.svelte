<script lang="ts">
	/* One setting on a radio, by connecting to it: its blinking status light, or a neutral name instead of a person's. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import { BleConn, SerialConn } from '#lib/mesh/connections.js';
	import { applyPlan, neutralName, planLight, planName, statusLight } from '#lib/mesh/radio.js';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import { untrack } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Bluetooth from '@lucide/svelte/icons/bluetooth';
	import Usb from '@lucide/svelte/icons/usb';
	import Check from '@lucide/svelte/icons/check';
	import Lightbulb from '@lucide/svelte/icons/lightbulb';
	import LightbulbOff from '@lucide/svelte/icons/lightbulb-off';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';

	let { node, setting, open = $bindable(false) }: { node: any; setting: 'light' | 'name'; open?: boolean } = $props();
	/** Bluetooth lists show the radio's short name, or the end of its ID, never the family's name for it. */
	const code = $derived(node?.short_name || node?.id.slice(-4) || '');

	let phase = $state<'idle' | 'connecting' | 'ready' | 'saving' | 'done'>('idle');
	let error = $state('');
	let lit = $state(true);
	let conn: any = null;
	let ownConn = false; // a connection opened here (closed again), not the app's own

	const bleOk = BleConn.supported();
	const usbOk = SerialConn.supported();
	const appRadio = $derived(app.conn?.config && app.conn?.myNum != null && M.nodeId(app.conn.myNum) === node?.id ? app.conn : null);

	$effect(() => {
		if (!open) return;
		untrack(() => { phase = 'idle'; error = ''; });
		const release = untrack(holdUpdates); // never reload the page while talking to a radio
		return () => { release(); void close(); };
	});

	async function close() {
		const c = conn;
		conn = null;
		if (c && ownConn) await c.stop?.()?.catch?.(() => {});
		ownConn = false;
	}

	async function connect(type: 'ble' | 'serial' | 'app') {
		error = '';
		phase = 'connecting';
		try {
			if (type === 'app') conn = appRadio;
			else {
				conn = type === 'ble' ? new BleConn() : new SerialConn();
				ownConn = true;
				await conn.start();
				await conn.ready();
			}
			const id = M.nodeId(conn.myNum);
			if (id !== node.id) throw new Error(t('That is another radio ({id}), not {name}.', { id: app.radioName(conn), name: node.name }));
			lit = statusLight(conn);
			phase = 'ready';
		} catch (e: any) {
			await close();
			phase = 'idle';
			error = e?.name === 'NotFoundError' ? '' : t(e?.message || String(e)); // NotFoundError = picker closed
		}
	}

	async function save() {
		error = '';
		phase = 'saving';
		try {
			await (applyPlan as any)(conn, setting === 'light' ? planLight(conn, !lit) : planName(conn));
			if (setting === 'light') lit = !lit;
			else {
				// The family's name for it may so far only have been on the radio.
				if (!app.tracker.node(node.id).alias) app.tracker.edit(node.id, { alias: node.name });
				const { long, short } = neutralName(node.id);
				Object.assign(app.tracker.node(node.id), { long_name: long, short_name: short });
				app.tracker.save();
				app.refresh();
			}
			phase = 'done';
		} catch (e: any) {
			phase = 'idle';
			error = t(e?.message || String(e));
		}
		await close();
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			{#if setting === 'light'}
				<Dialog.Title>{t('Status light on {name}', { name: node?.name ?? '' })}</Dialog.Title>
				<Dialog.Description>{t('The small light that blinks to show that the radio is running. Everything else works the same without it.')}</Dialog.Description>
			{:else}
				<Dialog.Title>{t('Hide the name {name} on the radio', { name: node?.name ?? '' })}</Dialog.Title>
				<Dialog.Description>{t("Phones nearby can see the first letters of the name over Bluetooth. The radio gets a neutral name instead. In Lykta it's still called {name}.", { name: node?.name ?? '' })}</Dialog.Description>
			{/if}
		</Dialog.Header>

		{#if phase === 'done'}
			<div class="grid gap-3">
				<p class="text-success flex items-center gap-2 text-sm font-medium"><Check class="size-4" />{setting === 'name' ? t('Done. The name is no longer on the radio.') : lit ? t('The light is on again.') : t('The light is turned off.')}</p>
				<p class="text-muted-foreground text-xs">
					{t('The radio restarts and is silent for up to a minute.')}
					{#if setting === 'light' && !lit}{t('A red or orange light belongs to the charger and can\'t be turned off here. It may flash when the radio has power but no battery.')}{/if}
				</p>
				<Button variant="outline" class="w-fit" onclick={() => (open = false)}>{t('Close')}</Button>
			</div>
		{:else if phase === 'ready' || phase === 'saving'}
			<div class="grid gap-3">
				<p class="text-sm">{setting === 'name' ? t('Connected to {name}', { name: node?.name ?? '' }) : lit ? t('The light is on now.') : t('The light is off now.')}</p>
				<Button size="lg" disabled={phase === 'saving'} onclick={save}>
					{#if phase === 'saving'}<LoaderCircle class="animate-spin" />{t('Saving…')}
					{:else if setting === 'name'}<EyeOff />{t('Hide the name')}
					{:else if lit}<LightbulbOff />{t('Turn the light off')}
					{:else}<Lightbulb />{t('Turn the light on')}{/if}
				</Button>
			</div>
		{:else}
			<div class="grid gap-3">
				{#if appRadio}
					<Button size="lg" disabled={phase === 'connecting'} onclick={() => connect('app')}>{t('Use the connected radio')}</Button>
				{:else}
					<div class="grid gap-2 sm:grid-cols-2">
						<Button size="lg" disabled={!bleOk || phase === 'connecting'} onclick={() => connect('ble')}><Bluetooth />{t('Connect with Bluetooth')}</Button>
						<Button size="lg" variant="outline" disabled={!usbOk || phase === 'connecting'} onclick={() => connect('serial')}><Usb />{t('Connect with USB cable')}</Button>
					</div>
					<p class="text-muted-foreground text-xs">
						{t('Pick {name} in the browser\'s list. A home gateway on WiFi has its Bluetooth off, so use a USB cable.', { name: code ? `${node?.name} (${code})` : (node?.name ?? '') })}
					</p>
				{/if}
				{#if phase === 'connecting'}<p class="text-muted-foreground flex items-center gap-2 text-sm"><LoaderCircle class="size-4 animate-spin" />{t('Connecting…')}</p>{/if}
			</div>
		{/if}
		{#if error}<p class="text-destructive text-sm">{error}</p>{/if}
	</Dialog.Content>
</Dialog.Root>
