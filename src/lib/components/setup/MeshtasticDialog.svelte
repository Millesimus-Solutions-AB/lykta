<script lang="ts">
	/* Update a radio to standard Meshtastic over USB, with the steps of Meshtastic's own web flasher. */
	import { onDestroy, untrack } from 'svelte';
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import { SerialConn } from '#lib/mesh/connections.js';
	import { admin, adminToRadio, applyPlan, ownPublicKey, planBattery, sendsBattery } from '#lib/mesh/radio.js';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import { FLASHER_URL, isOlder, recordFirmware, shortVersion } from '#lib/firmware.svelte.js';
	import { isLykta, NeedsBootButton, writeFirmware } from '#lib/flash.js';
	import * as F from '#lib/meshtastic.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import Usb from '@lucide/svelte/icons/usb';
	import HardDrive from '@lucide/svelte/icons/hard-drive';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import Check from '@lucide/svelte/icons/check';

	let { open = $bindable(false) }: { open: boolean } = $props();

	let phase = $state<'idle' | 'connecting' | 'choose' | 'preparing' | 'boot' | 'drive' | 'writing' | 'checking' | 'done'>('idle');
	let error = $state('');
	let progress = $state(0);
	let offer = $state.raw<F.Offer | null>(null);
	let radio = $state.raw<{ id: string; name: string; hw: number; version: string; channels: string; key: string | null; battery: boolean; boards: F.Device[] } | null>(null);
	let board = $state('');
	let version = $state('');
	let kept = $state(true);
	let oldName = $state(''); // what its earlier history is called, if it got a new ID
	let battery = $state(true); // still sends its battery level, if it did before
	let port: any = null;
	let conn: any = null;
	let files: F.Part[] = [];
	let program = $state.raw<Uint8Array<ArrayBuffer> | null>(null);
	let unhold: (() => void) | null = null;

	const usbOk = SerialConn.supported();
	const busy = $derived(phase === 'preparing' || phase === 'writing' || phase === 'checking');
	const device = $derived(radio?.boards.find((b) => b.board === board));
	const releases = $derived(offer?.releases.filter((r) => r.boards.includes(board)) ?? []);
	const release = $derived(releases.find((r) => r.version === version));
	const releaseName = (r: F.Release) => `${shortVersion(r.version)} · ${r.kind === 'stable' ? t('stable') : t('test version')}`;
	/** From 2.8 a radio's ID comes from its key, and battery reports are off until someone turns them on. */
	const getsNewId = $derived(!!radio && !!version && isOlder(radio.version, '2.8.0') && !isOlder(version, '2.8.0'));
	const boardName = (d: F.Device) => (d.variant ? `${d.name} ${d.variant}` : d.name);

	function pickBoard(b: string) {
		board = b;
		version = (releases.find((r) => r.kind === 'stable') ?? releases[0])?.version ?? '';
	}

	$effect(() => {
		if (!open) return;
		untrack(() => (unhold ??= holdUpdates())); // never reload the page while writing to a radio
		return () => {
			unhold?.();
			unhold = null;
			void conn?.stop();
			conn = radio = program = null;
			files = [];
			board = version = error = '';
			oldName = '';
			battery = true;
			phase = 'idle';
		};
	});
	onDestroy(() => unhold?.());

	/** The channels hold the family's key, so they show whether the settings survived. */
	const channelsOf = (c: any) => JSON.stringify(c.channelsSeen.filter((x: any) => x.role).map((x: any) => [x.index, x.role, Array.from(x.settings ?? [])]));

	async function connect() {
		error = '';
		phase = 'connecting';
		try {
			const list = F.meshtasticOffer();
			list.catch(() => {}); // reported below
			conn = new SerialConn();
			await conn.start(); // first, while the click still counts: it opens the browser's list
			await conn.ready();
			port = conn.port;
			offer = await list;
			const id = M.nodeId(conn.myNum), hw = conn.metadata?.hw;
			const boards = F.boardsFor(offer, hw, conn.env);
			if (!boards.length) throw new Error("Lykta can't update this radio model. Use Meshtastic's own web flasher.");
			radio = { id, name: conn.owner?.long_name || id, hw, version: conn.metadata?.firmware ?? '', channels: channelsOf(conn), key: ownPublicKey(conn), battery: sendsBattery(conn), boards };
			recordFirmware(id, radio.version, hw);
			pickBoard(boards.length === 1 ? boards[0].board : '');
			phase = 'choose';
		} catch (e: any) {
			await conn?.stop();
			conn = null;
			phase = 'idle';
			if (e?.name !== 'NotFoundError') error = e?.message || String(e); // NotFoundError: the list was closed
		}
	}

	async function start() {
		error = '';
		progress = 0;
		phase = 'preparing';
		try {
			// Everything is fetched first, so that a bad connection can't stop an update halfway.
			if (F.isEsp(device!)) {
				files = await F.espFiles(version, device!);
				await conn.stop();
				conn = null;
				await writeEsp();
			} else {
				program = await F.uf2File(version, device!);
				await conn.write(adminToRadio(conn.myNum, admin.enterDfu()));
				await new Promise((r) => setTimeout(r, 1500));
				await conn.stop();
				conn = null;
				phase = 'drive';
			}
		} catch (e: any) {
			phase = conn ? 'choose' : 'idle';
			error = e?.message || String(e);
		}
	}

	// ---- gateways and other ESP32 radios
	async function writeEsp() {
		phase = 'writing';
		try {
			await writeFirmware(port, files, device!.arch.toUpperCase(), (f) => (progress = f));
			await check();
		} catch (e: any) {
			if (e instanceof NeedsBootButton) return void (phase = 'boot');
			phase = 'idle';
			error = e?.message || String(e);
		}
	}
	/** Boards with USB built into the chip show up as a new device in install mode, so it has to be picked again. */
	async function writeFromBoot() {
		try {
			port = await (navigator as any).serial.requestPort();
		} catch {
			return; // the list was closed
		}
		error = '';
		progress = 0;
		await writeEsp();
	}

	// ---- trackers and other radios that become a drive
	async function writeToDrive() {
		let drive: any;
		try {
			drive = await F.pickDrive();
		} catch {
			return; // the picker was closed
		}
		error = '';
		try {
			const info = await F.driveInfo(drive);
			if (info === null) throw new Error("That isn't the radio's drive. Pick the one that has the file INFO_UF2.TXT on it.");
			if (!F.fits(info, device!)) throw new Error("The firmware doesn't fit this radio, so nothing was installed. Use Meshtastic's own web flasher.");
			phase = 'writing';
			await F.writeDrive(drive, F.uf2Name(version, device!), program!);
			await check();
		} catch (e: any) {
			// A radio that didn't get the whole program stays a drive, so trying again is always possible.
			phase = e?.final ? 'idle' : 'drive';
			error = e?.name === 'Error' ? e.message : "Couldn't write to the drive. Try again.";
		}
	}
	/** Meshtastic's own way: save the file and copy it to the drive by hand. */
	function saveFile() {
		const a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([program!]));
		a.download = F.uf2Name(version, device!);
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
	}

	/** The radio must come back with the new version, and with its channels. */
	async function check() {
		phase = 'checking';
		for (let i = 0; i < 6; i++) {
			await new Promise((r) => setTimeout(r, 6000));
			// A radio that has been a drive comes back as a new device, already allowed since before.
			const ports: any[] = await (navigator as any).serial.getPorts();
			for (const p of new Set([port, ...ports])) {
				const c: any = new SerialConn();
				try {
					await c.start(p);
					await c.ready(8000);
					const id = M.nodeId(c.myNum), same = id === radio!.id || (!!radio!.key && ownPublicKey(c) === radio!.key);
					if (!same && ports.length > 1) continue; // another radio on this computer
					const now = c.metadata?.firmware ?? '';
					recordFirmware(id, now, c.metadata?.hw);
					if (isLykta(now) || shortVersion(now) !== shortVersion(version)) {
						throw Object.assign(new Error("The radio still runs its old firmware. Try again, or use Meshtastic's own web flasher."), { final: true });
					}
					kept = same && channelsOf(c) === radio!.channels;
					const known = id !== radio!.id && same && app.tracker?.node(radio!.id, false);
					if (known) {
						const name = t('{name} (before the update)', { name: app.tracker.name(known) });
						if (app.tracker.moveNode(radio!.id, id, name)) oldName = name;
					}
					if (kept && radio!.battery && !sendsBattery(c)) battery = await (applyPlan as any)(c, planBattery(c)).then(() => sendsBattery(c), () => false); // read back from the radio
					phase = 'done';
					return;
				} catch (e: any) {
					if (e.final) throw e;
				} finally {
					await c.stop();
				}
			}
		}
		throw new Error("The firmware is installed, but the radio hasn't answered yet. Unplug it, plug it in again and give it a minute.");
	}
</script>

{#snippet problem()}
	{#if error}
		<Alert.Root variant="destructive"><TriangleAlert /><Alert.Description>{t(error)}</Alert.Description></Alert.Root>
	{/if}
{/snippet}

<Dialog.Root bind:open={() => open, (v) => { if (!busy) open = v; }}>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-md" showCloseButton={!busy}>
		<Dialog.Header>
			<Dialog.Title>{t('Update Meshtastic')}</Dialog.Title>
			<Dialog.Description>{t('Installs standard Meshtastic on a radio over USB. The radio keeps its settings.')}</Dialog.Description>
		</Dialog.Header>

		{#if phase === 'done'}
			<p class="text-success flex items-center gap-2 text-sm font-medium"><Check class="size-4 shrink-0" />{t('Done. {name} now runs Meshtastic {v}.', { name: radio!.name, v: shortVersion(version) })}</p>
			<p class="text-muted-foreground text-sm">
				{kept ? t('The family channel and the other channels are still there. You can unplug the cable.') : t("The radio's channels aren't the same as before. Set it up again under Settings, so that your family sees it.")}
			</p>
			{#if oldName}<p class="text-muted-foreground text-sm">{t('The radio has a new ID. Lykta has moved its name and settings to it, also on your other devices. Its earlier history is under "{name}".', { name: oldName })}</p>{/if}
			{#if !battery}<p class="text-muted-foreground text-sm">{t("The new version stopped the radio's battery reports, and Lykta couldn't turn them on again. Set the radio up again under Settings to get them back.")}</p>{/if}
			<Dialog.Footer><Button onclick={() => (open = false)}>{t('Close')}</Button></Dialog.Footer>
		{:else if busy}
			<div class="grid gap-2">
				<Progress value={phase === 'checking' ? 100 : phase === 'preparing' ? 0 : F.isEsp(device!) ? progress * 100 : 50} />
				<p class="text-muted-foreground text-sm">
					<span class="text-foreground font-medium">{radio!.name} · {boardName(device!)}</span><br />
					{phase === 'preparing' ? t('Downloading the firmware…')
						: phase === 'checking' ? t('Restarting the radio and checking it. This can take a minute.')
						: t('Installing. Keep the cable in and this page open.')}
				</p>
			</div>
		{:else if !usbOk}
			<p class="text-sm">{t("Open Lykta in Chrome or Edge on a computer, and connect the radio with a USB cable. Phones and other browsers can't install firmware.")}</p>
		{:else if phase === 'choose' && radio}
			{@render problem()}
			<p class="text-sm">{t('Found {name}, with version {v}.', { name: radio.name, v: isLykta(radio.version) ? radio.version : shortVersion(radio.version) })}</p>
			{#if radio.boards.length > 1}
				<div class="grid gap-1.5">
					<Label>{t('Which model is it?')}</Label>
					<Select.Root type="single" value={board} onValueChange={pickBoard}>
						<Select.Trigger class="w-full">{device ? boardName(device) : t('Choose…')}</Select.Trigger>
						<Select.Content>{#each radio.boards as b (b.board)}<Select.Item value={b.board} label={boardName(b)} />{/each}</Select.Content>
					</Select.Root>
					<p class="text-muted-foreground text-xs">{t('Look at the radio or its box. The wrong model may not start.')}</p>
				</div>
			{/if}
			{#if board && !releases.length}
				<p class="text-sm">{t('Meshtastic has no firmware for this model right now.')}</p>
			{:else if board}
				<div class="grid gap-1.5">
					<Label>{t('Version')}</Label>
					<Select.Root type="single" bind:value={version}>
						<Select.Trigger class="w-full">{release ? releaseName(release) : t('Choose…')}</Select.Trigger>
						<Select.Content>{#each releases as r (r.version)}<Select.Item value={r.version} label={releaseName(r)} />{/each}</Select.Content>
					</Select.Root>
				</div>
				{#if release?.kind === 'alpha'}
					<Alert.Root><TriangleAlert /><Alert.Description>{t("This is one of Meshtastic's test versions, called alpha. It may have faults, so wait for a stable version if your family relies on this radio.")}</Alert.Description></Alert.Root>
				{/if}
				{#if version && isOlder(version, radio.version)}
					<Alert.Root><TriangleAlert /><Alert.Description>{t('This is older than what the radio has now. Going back could upset its settings.')}</Alert.Description></Alert.Root>
				{/if}
				{#if getsNewId}
					<Alert.Root><TriangleAlert /><Alert.Description>{t("From version 2.8 a radio gets a new ID. Lykta moves its name and settings along if you update it from your family's Lykta. Going back to an older version later may mean setting it up again.")}</Alert.Description></Alert.Root>
				{/if}
				{#if isLykta(radio.version)}
					<Alert.Root><TriangleAlert /><Alert.Description>{t("This gateway runs Lykta's firmware. With standard Meshtastic it can no longer help other families in a group.")}</Alert.Description></Alert.Root>
				{/if}
				<Button size="lg" disabled={!release} onclick={start}><Usb />{t('Install {v}', { v: shortVersion(version) })}</Button>
			{/if}
		{:else if phase === 'boot'}
			{@render problem()}
			<p class="text-sm">{t('The radio needs a little help to start the installation. Nothing has been changed yet.')}</p>
			<ol class="grid list-decimal gap-1.5 pl-5 text-sm">
				<li>{t('Hold the BOOT button (on some radios marked PRG or USER).')}</li>
				<li>{t('Press RESET once, then let go of BOOT. If there is no RESET button, unplug the cable and plug it in again while holding BOOT.')}</li>
				<li>{t('Press Continue and pick the radio again. It may have a new name in the list.')}</li>
			</ol>
			<Button size="lg" onclick={writeFromBoot}>{t('Continue')}</Button>
		{:else if phase === 'drive'}
			{@render problem()}
			<p class="text-sm">{t('The radio is now in install mode and shows up as a drive on your computer, like a USB stick.')}</p>
			{#if F.canWriteDrive()}
				<ol class="grid list-decimal gap-1.5 pl-5 text-sm">
					<li>{t('Press the button and pick the drive. Its name often has to do with the model.')}</li>
					<li>{t('Let the browser save changes to it. Lykta does the rest.')}</li>
				</ol>
				<Button size="lg" onclick={writeToDrive}><HardDrive />{t('Pick the drive and install')}</Button>
			{/if}
			<details class="text-muted-foreground text-xs">
				<summary class="cursor-pointer">{t("It doesn't work")}</summary>
				<ul class="mt-2 grid list-disc gap-1.5 pl-4">
					<li>{t('No drive? Press the reset button twice quickly.')}</li>
					<li>
						{t('You can also copy the file to the drive yourself. The radio restarts when it is done, and the computer may then complain that the drive was removed. That is normal.')}
						<button class="underline" onclick={saveFile}>{t('Save the file')}</button> · <button class="underline" onclick={() => void check().catch((e) => { phase = e.final ? 'idle' : 'drive'; error = e.message; })}>{t("I've copied it")}</button>
					</li>
					<li>{t('To stop without installing, unplug the cable and restart the radio. It then starts as before.')}
						{#if radio?.hw === 128}{t('MeshTracker X1: hold its button while you plug the cable in, and let go at once.')}{/if}</li>
				</ul>
			</details>
		{:else}
			{@render problem()}
			<ol class="grid list-decimal gap-1.5 pl-5 text-sm">
				<li>{t('Connect the radio to this computer with a USB cable.')}</li>
				<li>{t('Press the button and pick the radio in the list.')}</li>
				<li>{t('Choose a version. Nothing is installed before that.')}</li>
			</ol>
			<Button size="lg" disabled={phase === 'connecting'} onclick={connect}>
				{#if phase === 'connecting'}<LoaderCircle class="animate-spin" />{t('Finding the radio…')}{:else}<Usb />{t('Connect the radio')}{/if}
			</Button>
		{/if}
		{#if !busy && phase !== 'done'}
			<p class="text-muted-foreground text-xs">
				{t('The firmware comes from the Meshtastic project, by way of your Lykta server.')}
				<a class="underline" href={FLASHER_URL} target="_blank" rel="noopener noreferrer">Meshtastic Web Flasher</a>
			</p>
		{/if}
	</Dialog.Content>
</Dialog.Root>
