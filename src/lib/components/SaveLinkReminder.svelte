<script lang="ts">
	/* There is no account to log in to: the setup link is the way back in. Shown until this device has saved or shared it. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { linkFileText, downloadText } from '#lib/setup.svelte.js';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Copy from '@lucide/svelte/icons/copy';
	import Download from '@lucide/svelte/icons/download';

	async function copy() {
		try {
			await navigator.clipboard.writeText(app.shareLink(true)!);
			app.markLinkSaved();
			toast.success(t('Setup link copied'), { description: t('Paste it into your password manager now.') });
		} catch {
			toast.error(t("Couldn't copy the link"));
		}
	}
	function download() {
		downloadText('lykta-setup-link.txt', linkFileText(app.shareLink(true)!));
		app.markLinkSaved();
	}
</script>

{#if app.remindLink}
	<section class="bg-muted/40 mx-3 mt-3 grid gap-2 rounded-xl border p-3 text-sm">
		<h3 class="flex items-center gap-2 font-semibold"><KeyRound class="size-4 shrink-0" />{t('Save your way back in')}</h3>
		<p class="text-muted-foreground text-xs">
			{t('Lykta has no accounts. If you lose your devices, the setup link gets you back in. Keep it in a password manager: anyone who has it can follow your family.')}
		</p>
		<div class="flex flex-wrap gap-1.5">
			<Button size="sm" onclick={copy}><Copy />{t('Copy link')}</Button>
			<Button size="sm" variant="outline" onclick={download}><Download />{t('Download')}</Button>
			<Button size="sm" variant="ghost" onclick={() => app.snoozeLink()}>{t('Remind me later')}</Button>
		</div>
	</section>
{/if}
