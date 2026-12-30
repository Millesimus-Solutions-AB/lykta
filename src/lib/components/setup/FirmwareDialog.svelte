<script lang="ts">
	/* Switch the home gateway from standard Meshtastic to Lykta's version of it, which groups need. */
	import { onDestroy, untrack } from 'svelte';
	import { app } from '#lib/state.svelte.js';
	import { t, tb } from '#lib/i18n.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import { SerialConn } from '#lib/mesh/connections.js';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import { FLASHER_URL, isOlder, recordFirmware } from '#lib/firmware.svelte.js';
	import { downloadImage, firmwareRelease, mqttRoot, NeedsBootButton, writeFirmware, type FirmwareImage, type FirmwareRelease } from '#lib/flash.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import Usb from '@lucide/svelte/icons/usb';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import Check from '@lucide/svelte/icons/check';

	let { open = $bindable(false) }: { open: boolean } = $props();

	let phase = $state<'idle' | 'connecting' | 'current' | 'untested' | 'boot' | 'writing' | 'checking' | 'done'>('idle');
	let error = $state('');
	let progress = $state(0);
	let release = $state<FirmwareRelease | null>(null);
	let radio = $state<{ id: string; name: string; version: string; image: FirmwareImage } | null>(null);
	let port: any = null;
	let conn: any = null;
	let unhold: (() => void) | null = null;

	const usbOk = SerialConn.supported();
	const busy = $derived(phase === 'writing' || phase === 'checking');

	$effect(() => {
		if (!open) return;
		untrack(() => {
			firmwareRelease().then((r) => (release = r));
			unhold ??= holdUpdates(); // never reload the page while writing to a radio
		});
		return () => {
			unhold?.();
			unhold = null;
			void conn?.stop();
			conn = null;
			phase = 'idle';
			error = '';
			radio = null;
		};
	});
	onDestroy(() => unhold?.());

	/** One button: find the radio, check that it is the family's gateway and a model we know, and install. */
	async function connect() {
		error = '';
		phase = 'connecting';
		try {
			conn = new SerialConn();
			await conn.start();
			await conn.ready();
			port = conn.port;
			const id = M.nodeId(conn.myNum), version = conn.metadata?.firmware ?? '';
			const image = release!.images.find((x) => x.hw === conn.metadata?.hw);
			if (app.nodes.find((n) => n.id === id)?.tracked) throw new Error('This is one of your trackers. Only the home gateway needs the new firmware.');
			if (!image) throw new Error("There is no Lykta firmware for this radio model yet.");
			if (mqttRoot(conn) !== (app.profile as any)?.topic) throw new Error("This radio isn't set up as your family's home gateway. Do that first, under Radios.");
			if (isOlder(release!.version, version)) throw new Error('This radio runs newer firmware than ours. Going back could upset its settings, so wait for the next Lykta version.');
			radio = { id, name: conn.owner?.long_name || id, version, image };
			if (version === release!.version) phase = 'current';
			else if (!image.tested) phase = 'untested';
			else await install();
		} catch (e: any) {
			try { await conn?.stop(); } catch { /* already gone */ }
			conn = null;
			phase = 'idle';
			if (e?.name !== 'NotFoundError') error = e?.message || String(e); // NotFoundError: the picker was closed
		}
	}

	async function install() {
		error = '';
		progress = 0;
		phase = 'writing';
		try {
			const data = await downloadImage(radio!.image);
			await conn?.stop();
			conn = null;
			await writeFirmware(port, [{ data, address: release!.address }], radio!.image.chip, (f) => (progress = f));
			phase = 'checking';
			await check();
			phase = 'done';
		} catch (e: any) {
			if (e instanceof NeedsBootButton) return void (phase = 'boot');
			phase = 'idle';
			error = e?.message || String(e);
		}
	}

	/** Boards with USB built into the chip show up as a new device in install mode, so it has to be picked again. */
	async function installFromBoot() {
		try {
			port = await (navigator as any).serial.requestPort();
		} catch {
			return; // the picker was closed
		}
		await install();
	}

	/** The radio must come back with the new version. */
	async function check() {
		for (let i = 0; i < 4; i++) {
			await new Promise((r) => setTimeout(r, 6000));
			const c: any = new SerialConn();
			try {
				await c.start(port);
				await c.ready(8000);
				const version = c.metadata?.firmware;
				recordFirmware(M.nodeId(c.myNum), version, c.metadata?.hw);
				if (version === release!.version) return;
				throw Object.assign(new Error('The radio still starts its old firmware. Use the official Meshtastic Web Flasher to update it once, then try again.'), { final: true });
			} catch (e: any) {
				if (e.final) throw e;
			} finally {
				try { await c.stop(); } catch { /* already gone */ }
			}
		}
		throw new Error("The firmware is installed, but the radio hasn't answered yet. Unplug it, plug it in again and give it a minute.");
	}
</script>

<Dialog.Root bind:open={() => open, (v) => { if (!busy) open = v; }}>
	<Dialog.Content class="sm:max-w-md" showCloseButton={!busy}>
		<Dialog.Header>
			<Dialog.Title>{t('Upgrade your gateway')}</Dialog.Title>
			<Dialog.Description>
				{t("Meshtastic with one addition: your gateway can pass on positions from other families' trackers in a group, without being able to read them. Everything else works as before, and it keeps its settings.")}
			</Dialog.Description>
		</Dialog.Header>

		{#if phase === 'done'}
			<p class="text-success flex items-center gap-2 text-sm font-medium"><Check class="size-4" />{t('Done. The gateway runs the new firmware.')}</p>
			<p class="text-muted-foreground text-sm">{t('Put it back in its place. Groups appear in Settings when it is online again, usually within a minute.')}</p>
			<Dialog.Footer><Button onclick={() => (open = false)}>{t('Close')}</Button></Dialog.Footer>
		{:else if busy}
			<div class="grid gap-2">
				<Progress value={phase === 'checking' ? 100 : progress * 100} />
				<p class="text-muted-foreground text-sm">
					{#if radio}<span class="text-foreground font-medium">{radio.name} · {radio.image.name}</span><br />{/if}
					{phase === 'checking' ? t('Restarting the gateway and checking it…') : t('Installing, about 2 minutes. Keep the cable in and this page open.')}
				</p>
			</div>
		{:else if !usbOk}
			<p class="text-sm">{t('Open Lykta in Chrome or Edge on a computer, and connect the gateway with a USB cable. Phones and other browsers can\'t install firmware.')}</p>
		{:else if release?.refused}
			<Alert.Root variant="destructive"><TriangleAlert /><Alert.Description>{t("Lykta couldn't confirm that this server's firmware is genuine, so it won't be installed. Update your browser if it is old, or try again later.")}</Alert.Description></Alert.Root>
		{:else if !release?.images.length}
			<p class="text-sm">{t("This server doesn't offer the firmware.")}</p>
		{:else}
			{#if error}
				<Alert.Root variant="destructive"><TriangleAlert /><Alert.Description>{t(error)}</Alert.Description></Alert.Root>
			{/if}
			{#if phase === 'current' && radio}
				<p class="text-success flex items-center gap-2 text-sm font-medium"><Check class="size-4" />{t('{name} already runs the newest version.', { name: radio.name })}</p>
			{:else if phase === 'untested' && radio}
				<p class="text-sm">{t("Found {name}, a {model}. The firmware is built for this model, but we haven't tried it on one yet. If it doesn't work, the official flasher puts standard Meshtastic back.", { name: radio.name, model: radio.image.name })}</p>
				<Button size="lg" onclick={install}>{t('Upgrade anyway')}</Button>
			{:else if phase === 'boot'}
				<p class="text-sm">{t('The radio needs a little help to start the installation. Nothing has been changed yet.')}</p>
				<ol class="grid list-decimal gap-1.5 pl-5 text-sm">
					<li>{t('Hold the BOOT button (on some radios marked PRG or USER).')}</li>
					<li>{t('Press RESET once, then let go of BOOT. If there is no RESET button, unplug the cable and plug it in again while holding BOOT.')}</li>
					<li>{t('Press Continue and pick the radio again. It may have a new name in the list.')}</li>
				</ol>
				<Button size="lg" onclick={installFromBoot}>{t('Continue')}</Button>
			{:else}
				<ol class="grid list-decimal gap-1.5 pl-5 text-sm">
					<li>{t('Connect the gateway to this computer with a USB cable.')}</li>
					<li>{t('Press the button and pick the radio in the list. It is often called “USB Serial”, “CP2102” or “USB JTAG”.')}</li>
					<li>{t('Wait about 3 minutes. Lykta does the rest.')}</li>
				</ol>
				<Button size="lg" disabled={phase === 'connecting'} onclick={connect}>
					{#if phase === 'connecting'}<LoaderCircle class="animate-spin" />{t('Finding the radio…')}{:else}<Usb />{t('Connect and upgrade')}{/if}
				</Button>
				<p class="text-muted-foreground text-xs">{t('Tested: {models}.', { models: release.images.filter((i) => i.tested).map((i) => i.name).join(', ') })}
					{#if release.images.some((i) => !i.tested)}{t('Built for, but not tested: {models}.', { models: release.images.filter((i) => !i.tested).map((i) => i.name).join(', ') })}{/if}</p>
			{/if}
			<p class="text-muted-foreground text-xs">
				{t("Made by Lykta, not by the Meshtastic project. To go back to standard Meshtastic, press the pencil by the gateway under Nodes and choose Update Meshtastic.")}
				<a class="underline" href={FLASHER_URL} target="_blank" rel="noopener noreferrer">Meshtastic Web Flasher</a>
				· <a class="underline" href="api/gateway-firmware/lykta-gateway.patch" target="_blank">{t('Source code of the change')}</a>
			</p>
		{/if}
	</Dialog.Content>
</Dialog.Root>
