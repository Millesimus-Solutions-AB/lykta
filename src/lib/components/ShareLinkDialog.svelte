<script lang="ts">
	/* Share a link: as a QR code, copied, or through the phone's own share menu. */
	import { copyLink, qrCode } from '#lib/browser.js';
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import Copy from '@lucide/svelte/icons/copy';
	import Share2 from '@lucide/svelte/icons/share-2';

	let { open = $bindable(false), link, title, description, qrLabel, showQr = true, copied, copiedHint, shareTitle, onShared }: {
		open?: boolean; link: string; title: string; description: string;
		/** What the QR code is, for those who can't see it. */
		qrLabel: string;
		showQr?: boolean;
		/** The message after copying, and more about it. */
		copied: string; copiedHint?: string;
		/** Offer the phone's share menu, with this title. */
		shareTitle?: string;
		/** The link has been copied or shared. */
		onShared?: () => void;
	} = $props();

	const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
	let qr = $state<string | null>('');

	$effect(() => {
		qr = '';
		if (!open || !showQr) return;
		let current = true;
		void qrCode(link).then((picture) => { if (current) qr = picture; });
		return () => (current = false);
	});

	async function copy() {
		if (await copyLink(link, copied, copiedHint)) onShared?.();
	}
	async function share() {
		try {
			await navigator.share({ title: shareTitle, url: link });
			onShared?.();
		} catch {
			/* the share menu was closed */
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{description}</Dialog.Description>
		</Dialog.Header>
		{#if showQr}
			<div class="flex justify-center">
				{#if qr}
					<img src={qr} alt={qrLabel} class="size-64 rounded-lg bg-white p-1" />
				{:else}
					<div class="text-muted-foreground flex size-64 items-center justify-center text-center text-xs">
						{qr === null ? t('The setup is too large for a QR code. Copy the link instead.') : ''}
					</div>
				{/if}
			</div>
		{/if}
		<Dialog.Footer class="gap-2 sm:justify-center">
			<Button variant="outline" onclick={copy}><Copy />{t('Copy link')}</Button>
			{#if shareTitle && canShare}<Button variant="outline" onclick={share}><Share2 />{t('Share…')}</Button>{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
