<script lang="ts">
	/* Asks before a setup link adds another family to this device. */
	import { app, familyInfo } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';

	const s = $derived(app.pendingSetup);
	/** Same family, other key: there is only room for one of them. */
	const newKey = $derived(!!s && app.families.some((f) => f.topic === s.p.topic));
</script>

<Dialog.Root open={!!s} onOpenChange={(o) => !o && (app.pendingSetup = null)}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{newKey ? t('Change the family key?') : t('Add another family?')}</Dialog.Title>
			<Dialog.Description>
				{newKey
					? t('The link is for a family you already have, but with another key. Only go on if your family has changed its key: with the wrong one, you no longer see your trackers.')
					: t('The link is for the family {name}. The one you have stays on this device, and you can switch between them under Settings.', { name: s ? familyInfo(s.p).name : '' })}
			</Dialog.Description>
		</Dialog.Header>
		{#if !newKey}<p class="text-sm font-medium">{t('Lykta follows one family at a time. You get no alerts from the others.')}</p>{/if}
		<p class="text-muted-foreground text-sm">{t("Didn't expect this link? Choose Cancel.")}</p>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (app.pendingSetup = null)}>{t('Cancel')}</Button>
			<Button onclick={() => app.useSetup(app.pendingSetup!)}>{newKey ? t('Change the key') : t('Add and open')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
