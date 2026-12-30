<script lang="ts">
	/* Lost every device and the setup link: read the family back from the home gateway over USB. */
	import { app, DEFAULT_BROKER } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { SerialConn } from '#lib/mesh/connections.js';
	import { readFamily, browserBroker } from '#lib/mesh/restore.js';
	import { GATEWAY_MQTT, serverInfo } from '#lib/setup.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { toast } from 'svelte-sonner';
	import Usb from '@lucide/svelte/icons/usb';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';

	let busy = $state(false);
	let error = $state('');
	const usbOk = SerialConn.supported();

	async function restore() {
		error = '';
		busy = true;
		try {
			const f: any = await (readFamily as any)(new SerialConn());
			const site = { gateway: (await serverInfo())?.gateway?.address ?? GATEWAY_MQTT, host: location.hostname, broker: DEFAULT_BROKER };
			if (await app.restoreFamily(f, (browserBroker as any)(f.gateway, site)))
				toast.success(t('Your family is back'), {
					duration: 15000, description: t('Save the setup link now, so you never need the cable again. Trackers called Lykta and a code need their names again: the names were only in Lykta.') });
		} catch (e: any) {
			if (e?.name !== 'NotFoundError') error = t(e?.message || String(e)); // NotFoundError: closed the browser's list
		}
		busy = false;
	}
</script>

<div class="grid gap-2 rounded-xl border p-4 text-sm">
	<p class="font-medium">{t('No setup link? Restore from your home gateway')}</p>
	<p class="text-muted-foreground">
		{t('Your gateway remembers the family key and the server login. Plug it into this computer with a USB cable and pick it in the list. Nothing on it is changed.')}
	</p>
	<Button variant="outline" class="w-fit" disabled={busy || !usbOk} onclick={restore}>
		{#if busy}<LoaderCircle class="animate-spin" />{:else}<Usb />{/if}{busy ? t('Reading the gateway…') : t('Restore from my gateway')}
	</Button>
	{#if !usbOk}<p class="text-muted-foreground text-xs">{t('This needs Chrome or Edge on a computer.')}</p>{/if}
	{#if error}<p class="text-destructive">{error}</p>{/if}
</div>
