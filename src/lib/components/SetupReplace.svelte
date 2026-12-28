<script lang="ts">
	/* Asks before a setup link replaces the family this device already follows. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { toast } from 'svelte-sonner';
	import Copy from '@lucide/svelte/icons/copy';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';

	const current = $derived(app.shareLink());
	async function copy() {
		try {
			await navigator.clipboard.writeText(current!);
			app.markLinkSaved();
			toast.success(t('Setup link copied'));
		} catch {
			toast.error(t("Couldn't copy the link"));
		}
	}
</script>

<Dialog.Root open={!!app.pendingSetup} onOpenChange={(o) => !o && (app.pendingSetup = null)}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('Switch to another family?')}</Dialog.Title>
			<Dialog.Description>
				{t('The link you opened is for another family. If you switch, the one you have now is deleted from this device, with its places and history. Only its own setup link lets you back in.')}
			</Dialog.Description>
		</Dialog.Header>
		<p class="text-muted-foreground text-sm">{t("Didn't expect this link? Keep your family.")}</p>
		{#if current}<Button variant="outline" onclick={copy}><Copy />{t('Copy the link to my current family')}</Button>{/if}
		<Dialog.Footer>
			<Button variant="outline" onclick={() => app.useSetup(app.pendingSetup!)}>{t('Switch')}</Button>
			<Button onclick={() => (app.pendingSetup = null)}>{t('Keep my family')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
