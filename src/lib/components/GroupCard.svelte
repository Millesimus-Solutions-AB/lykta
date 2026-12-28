<script lang="ts">
	/* Front page: tells the family about groups once a tracker is reporting, until they join one or close the card. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { createGroup } from '#lib/setup.svelte.js';
	import { groupsWork } from '#lib/site.svelte.js';
	import { toast } from 'svelte-sonner';
	import GroupLinkForm from './GroupLinkForm.svelte';
	import FirmwareDialog from './setup/FirmwareDialog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import Users from '@lucide/svelte/icons/users';
	import Cpu from '@lucide/svelte/icons/cpu';
	import X from '@lucide/svelte/icons/x';

	let busy = $state(false);
	let paste = $state(false);
	let firmware = $state(false);
	const show = $derived(
		!app.groupCardDone && !app.group && groupsWork() && app.profile?.kind === 'mqtt' && app.canGroup && app.tracked.some((n) => n.pos_time)
	);
	/** Only a gateway with Lykta's firmware can pass packets on. Families without a gateway can still be in a group. */
	const needsFirmware = $derived(!app.lyktaGateway && !app.noGateway);

	async function create() {
		busy = true;
		if (await createGroup()) {
			toast.success(t('The group is ready'), { description: t('Now invite the first family.') });
			app.openSettings('settings-group');
		}
		busy = false;
	}
	function close() {
		app.closeGroupCard();
		toast(t('You can find groups under Settings whenever you like.'));
	}
</script>

{#if show}
	<section class="bg-muted/40 mx-3 mb-3 grid gap-2 rounded-xl border p-3 text-sm">
		<div class="flex items-start gap-2">
			<Users class="mt-0.5 size-4 shrink-0" />
			<h3 class="flex-1 font-semibold">{t("Turn every friend's home into coverage for your child")}</h3>
			<Button size="icon-xs" variant="ghost" onclick={close} aria-label={t('Hide')}><X /></Button>
		</div>
		<p class="text-muted-foreground text-xs">
			{t("Form a group with families you know, and their gateways pick up your tracker where yours can't reach. Only you can see where your child is.")}
		</p>
		{#if needsFirmware}
			<p class="text-muted-foreground text-xs">
				{t("One quick step first: upgrade your home gateway to Lykta's firmware. Plug it into a computer and press one button. It takes about 3 minutes and keeps all settings.")}
			</p>
			<Button size="sm" class="w-fit" onclick={() => (firmware = true)}><Cpu />{t('Upgrade my gateway')}</Button>
		{:else}
			<div class="flex flex-wrap gap-1.5">
				<Button size="sm" onclick={create} disabled={busy}><Users />{t('Create a group')}</Button>
				<Button size="sm" variant="outline" aria-expanded={paste} onclick={() => (paste = !paste)}>{t('I have a link')}</Button>
			</div>
			{#if paste}<GroupLinkForm placeholder={t('Paste the group link')} />{/if}
		{/if}
	</section>
{/if}

<FirmwareDialog bind:open={firmware} />
