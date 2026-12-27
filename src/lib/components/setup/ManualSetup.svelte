<script lang="ts">
	/* Fallback when the browser can't talk to the radio: scan a QR code in the Meshtastic app and copy settings. */
	import QRCode from 'qrcode';
	import { toast } from 'svelte-sonner';
	import { t, tb } from '#lib/i18n.svelte.js';
	import { familyPin } from '#lib/mesh/radio.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Copy from '@lucide/svelte/icons/copy';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import QrCode from '@lucide/svelte/icons/qr-code';

	// On a phone the Meshtastic app is usually on this same phone: open the link instead of scanning a code.
	const onPhone = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse) and (max-width: 767px)').matches;
	let showQr = $state(!onPhone);

	let {
		link,
		kind,
		mqtt,
		psk
	}: { link: string; kind: 'tracker' | 'gateway'; mqtt?: { address: string; username: string; password: string; root: string }; psk?: Uint8Array } =
		$props();
	let pin = $state<number | null>(null);
	$effect(() => {
		if (psk) familyPin(psk).then((v: number) => (pin = v));
	});
	const pinRows = $derived(pin ? [['Bluetooth → Pairing mode', 'Fixed PIN'], ['Bluetooth → Fixed PIN', String(pin)]] : []);

	let qr = $state('');
	$effect(() => {
		QRCode.toDataURL(link, { margin: 1, width: 240, errorCorrectionLevel: 'M' }).then((u: string) => (qr = u));
	});

	async function copy(text: string, what: string) {
		await navigator.clipboard.writeText(text);
		toast.success(t('{what} copied', { what }));
	}

	// Setting names stay as the Meshtastic app shows them (English); only the values are translated.
	const rows = $derived([
		...(kind === 'gateway' && mqtt
			? [
					['Enabled', 'On'],
					['Server address', mqtt.address],
					['Username', mqtt.username || '(none)'],
					['Password', mqtt.password ? '••••••' : '(none)', mqtt.password],
					['Encryption enabled', 'On'],
					['JSON output', 'Off'],
					['Root topic', mqtt.root],
					['Map reporting', 'Off'],
					['Channels → family channel → Downlink enabled', 'On']
				]
			: [
					['Device → Role', 'Tracker'],
					['Position → Smart position', 'On'],
					['Position → Broadcast interval', '10 min'],
					['Position → Smart minimum distance', '50 m'],
					['Position → Smart minimum interval', '60 s'],
					['Position → GPS update interval', '2 min']
				]
		),
		...pinRows
	]);
</script>

<div class="grid gap-4 text-sm">
	<ol class="text-muted-foreground list-decimal space-y-1 pl-5">
		<li>{kind === 'gateway' ? t('Open the Meshtastic app and connect to the home gateway.') : t('Open the Meshtastic app and connect to the tracker.')}</li>
		{#if onPhone}
			<li>{@html tb('Tap **Open in the Meshtastic app** below and choose **Replace**.')}</li>
		{:else}
			<li>{@html tb('Scan this code (Channels → scan QR) or open the link on that phone, then choose **Replace**.')}</li>
		{/if}
		<li>{t("Then set the values below in the app's settings.")}</li>
	</ol>
	{#if onPhone}
		<div class="grid gap-2">
			<Button href={link} target="_blank" rel="noopener noreferrer"><ExternalLink />{t('Open in the Meshtastic app')}</Button>
			<div class="grid grid-cols-2 gap-2">
				<Button variant="outline" onclick={() => copy(link, t('Channel link'))}><Copy />{t('Copy link')}</Button>
				<Button variant="outline" onclick={() => (showQr = !showQr)}><QrCode />{showQr ? t('Hide QR code') : t('Show QR code')}</Button>
			</div>
		</div>
	{/if}
	<div class="flex flex-col items-center gap-2 sm:flex-row sm:items-start">
		{#if qr && showQr}<img src={qr} alt={t('Channel QR code')} class="size-56 rounded-lg border bg-white p-1 sm:size-48" />{/if}
		<div class="grid gap-2">
			{#if !onPhone}<Button variant="outline" size="sm" onclick={() => copy(link, t('Channel link'))}><Copy />{t('Copy channel link')}</Button>{/if}
			<p class="text-muted-foreground text-xs">
				{onPhone
					? t("The link contains your family's private key, plus radio settings: region, full position precision and MQTT uplink. Don't post it anywhere.")
					: t("The code contains your family's private key, plus radio settings: region, full position precision and MQTT uplink. Don't post it anywhere.")}
			</p>
		</div>
	</div>
	<div class="divide-y rounded-lg border">
		{#each rows as [label, value, secret]}
			<div class="flex items-center justify-between gap-3 px-3 py-2">
				<span class="text-muted-foreground shrink-0">{kind === 'gateway' ? `MQTT → ${label}` : label}</span>
				<span class="flex min-w-0 items-center gap-1 text-right font-medium break-all">
					{['On', 'Off', '(none)', 'Tracker', 'Fixed PIN'].includes(value) ? t(value) : value}
					{#if kind === 'gateway' && !['On', 'Off', '(none)'].includes(value)}
						<Button size="icon-sm" variant="ghost" class="shrink-0" onclick={() => copy(secret ?? value, label)} aria-label={t('Copy {what}', { what: label })}><Copy /></Button>
					{/if}
				</span>
			</div>
		{/each}
	</div>
	{#if kind === 'gateway'}
		<p class="text-muted-foreground text-xs">{t('Also connect the gateway to your WiFi: Settings → Network → WiFi.')}</p>
		<p class="text-muted-foreground text-xs">{t("No GPS on the gateway? Turn on Position → Fixed position and set its location, so it shows on the family's map.")}</p>
	{/if}
</div>
