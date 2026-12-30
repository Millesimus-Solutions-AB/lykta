<script lang="ts" module>
	export type SetupResult = { id: string; name: string; publicKey: string | null; adminKeys: string[] };
</script>

<script lang="ts">
	/* Connect to one radio over Bluetooth or USB and configure it for the family. */
	import { app } from '#lib/state.svelte.js';
	import { BleConn, SerialConn } from '#lib/mesh/connections.js';
	import { t, tb } from '#lib/i18n.svelte.js';
	import { planFor, applyPlan, ownPublicKey, familyPin, statusLight } from '#lib/mesh/radio.js';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import { recordFirmware } from '#lib/firmware.svelte.js';
	import { onMount } from 'svelte';
	import * as M from '#lib/mesh/protocol.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import Bluetooth from '@lucide/svelte/icons/bluetooth';
	import Usb from '@lucide/svelte/icons/usb';
	import Check from '@lucide/svelte/icons/check';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import RadioIcon from '@lucide/svelte/icons/radio';

	type Props = {
		kind: 'tracker' | 'gateway' | 'radio';
		family: any; // familyOpts()
		name?: string;
		/** Trackers: 'battery' | 'longlife' | 'twoway' (see TRACKER_PROFILES). */
		profile?: string;
		/** Trackers: public keys (base64) of radios allowed to change it over the mesh later. */
		adminKeys?: string[];
		mqtt?: any;
		wifi?: { ssid: string; password: string };
		/** Gateways: where it stands, set as a fixed position (for radios without GPS). */
		fixedPosition?: { lat: number; lon: number } | null;
		disabled?: boolean;
		actionLabel?: string;
		onDone: (r: SetupResult) => void;
	};
	let { kind, family, name = '', profile, adminKeys = [], mqtt, wifi, fixedPosition = null, disabled = false, actionLabel = 'Set up this radio', onDone }: Props = $props();

	let phase = $state<'idle' | 'connecting' | 'ready' | 'applying' | 'done' | 'error'>('idle');
	let error = $state('');
	let info = $state<{ id: string; current: string; firmware?: string; hasWifi: boolean; hasEthernet: boolean } | null>(null);
	let progress = $state({ label: '', i: 0, n: 1 });
	let lightWas = true;
	let light = $state(true);
	let conn: any = null;
	let pin = $state<number | null>(null);
	$effect(() => {
		if (family?.psk) familyPin(family.psk).then((v: number) => (pin = v));
	});

	onMount(() => holdUpdates()); // never reload the page while talking to a radio

	const bleOk = BleConn.supported();
	const usbOk = SerialConn.supported();
	const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);
	// Phones can't use USB from the browser: don't show a button that can never work.
	const onPhone = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse) and (max-width: 767px)').matches;
	const noNetwork = $derived(kind === 'gateway' && info && !info.hasWifi && !info.hasEthernet);

	async function connect(type: 'ble' | 'serial') {
		error = '';
		phase = 'connecting';
		try {
			conn = type === 'ble' ? new BleConn() : new SerialConn();
			await conn.start();
			await conn.ready();
			info = {
				id: M.nodeId(conn.myNum),
				current: app.radioName(conn),
				firmware: conn.metadata?.firmware,
				hasWifi: !!conn.metadata?.hasWifi,
				hasEthernet: !!conn.metadata?.hasEthernet
			};
			light = lightWas = statusLight(conn);
			recordFirmware(info.id, conn.metadata?.firmware, conn.metadata?.hw);
			phase = 'ready';
		} catch (e: any) {
			await conn?.stop?.();
			conn = null;
			phase = e?.name === 'NotFoundError' ? 'idle' : 'error'; // NotFoundError = picker closed
			error = e?.name === 'NotFoundError' ? '' : e?.message || String(e);
		}
	}

	async function apply() {
		error = '';
		phase = 'applying';
		try {
			const steps = await (planFor as any)(conn, { kind, family, name: name.trim() || undefined, profile, adminKeys, mqtt, wifi, fixedPosition, light: light === lightWas ? undefined : light });
			await (applyPlan as any)(conn, steps, (label: string, i: number, n: number) => (progress = { label, i, n }));
			const wroteKeys = steps.some((s: any) => s[0] === 'Parent radios may change settings');
			const result: SetupResult = {
				id: info!.id,
				name: name.trim() || info!.current,
				publicKey: ownPublicKey(conn),
				adminKeys: wroteKeys ? adminKeys.slice(0, 3) : []
			};
			await conn.stop();
			conn = null;
			phase = 'done';
			onDone(result);
		} catch (e: any) {
			phase = 'error';
			error = e?.message || String(e);
		}
	}

	/** The wrong one was picked in the browser's list. Nothing has been changed on it. */
	async function another() {
		await conn?.stop?.();
		conn = null;
		reset();
	}

	export function reset() {
		phase = 'idle';
		info = null;
		error = '';
	}
</script>

<div class="grid gap-3">
	{#if phase === 'idle' || phase === 'error' || phase === 'connecting'}
		<div class="grid gap-2 sm:grid-cols-2">
			<Button size="lg" disabled={disabled || !bleOk || phase === 'connecting'} onclick={() => connect('ble')}>
				{#if phase === 'connecting'}<LoaderCircle class="animate-spin" />{:else}<Bluetooth />{/if}{t('Connect with Bluetooth')}
			</Button>
			{#if usbOk || !onPhone}
				<Button size="lg" variant="outline" disabled={disabled || !usbOk || phase === 'connecting'} onclick={() => connect('serial')}>
					<Usb />{t('Connect with USB cable')}
				</Button>
			{/if}
		</div>
		{#if phase === 'connecting'}
			<p class="text-muted-foreground text-xs">
				{t("Pick the radio in the browser's list. If you're asked for a PIN, it's shown on the radio's screen (radios without a screen use 123456).")}
				{#if pin}{t('Radios Lykta has already set up use your family PIN {pin}.', { pin })}{/if}
			</p>
		{/if}
		{#if !bleOk}
			<p class="text-muted-foreground text-xs">
				{#if isIOS}
					{@html tb("iPhone browsers can't use Bluetooth. Use the free **Bluefy** browser, a computer with Chrome, or the Meshtastic app option below.")}
				{:else}
					{t('Bluetooth needs Chrome or Edge (Android, Mac, Windows, Linux).')}
				{/if}
			</p>
		{/if}
	{/if}

	{#if phase === 'error' && error}
		<Alert.Root variant="destructive">
			<TriangleAlert />
			<Alert.Title>{t("Couldn't set up the radio")}</Alert.Title>
			<Alert.Description>{t(error)} {t('Make sure the radio is on, nearby, and not connected to the Meshtastic app at the same time.')}</Alert.Description>
		</Alert.Root>
	{/if}

	{#if (phase === 'ready' || phase === 'applying') && info}
		<div class="bg-muted/60 flex items-center gap-3 rounded-lg p-3">
			<RadioIcon class="text-muted-foreground size-5" />
			<div class="min-w-0 flex-1 text-sm">
				<div class="font-medium">{t('Connected to {name}', { name: info.current })}</div>
				<div class="text-muted-foreground text-xs">{info.id}{info.firmware ? ` · ${t('firmware {v}', { v: info.firmware })}` : ''}</div>
			</div>
		</div>
		{#if noNetwork}
			<Alert.Root variant="destructive">
				<TriangleAlert />
				<Alert.Description>{t("This radio has no WiFi or Ethernet, so it can't be the home gateway. Use it as a tracker instead.")}</Alert.Description>
			</Alert.Root>
		{/if}
		{#if phase === 'applying'}
			<div class="grid gap-1.5">
				<Progress value={((progress.i + 1) / (progress.n + 1)) * 100} />
				<p class="text-muted-foreground text-xs">{t(progress.label)}…</p>
			</div>
		{:else}
			<label class="flex items-start justify-between gap-3">
				<span class="grid gap-0.5">
					<span class="text-sm font-medium">{t('Blinking status light')}</span>
					<span class="text-muted-foreground text-xs">{t('Shows that the radio is running. Turn it off for a bedroom, or a hidden tracker.')}</span>
				</span>
				<Switch bind:checked={light} />
			</label>
			<Button size="lg" disabled={!!noNetwork || disabled} onclick={apply}>{t(actionLabel)}</Button>
			<button class="text-muted-foreground w-fit text-xs underline" onclick={another}>{t('Choose another radio')}</button>
		{/if}
	{/if}

	{#if phase === 'done'}
		<div class="text-success flex items-center gap-2 text-sm font-medium">
			<Check class="size-4" />{t('Done. The radio is restarting with the new settings.')}
		</div>
	{/if}
</div>
