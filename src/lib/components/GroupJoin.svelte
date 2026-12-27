<script lang="ts">
	/* Asks before joining a group whose link was opened or pasted, and says what the other families will see. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { toast } from 'svelte-sonner';
	import { groupsWork } from '#lib/site.svelte.js';
	import NoGatewayNote from './NoGatewayNote.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';

	const same = $derived(!!app.pendingGroup && app.group?.link.t === app.pendingGroup.t);
	const close = () => (app.pendingGroup = null);
	function join() {
		app.joinGroup(app.pendingGroup!);
		toast.success(t('You joined the group'));
	}
</script>

<Dialog.Root open={!!app.pendingGroup} onOpenChange={(o) => !o && close()}>
	<Dialog.Content class="sm:max-w-sm">
		{#if !groupsWork()}
			<Dialog.Header>
				<Dialog.Title>{t("Groups don't work here yet")}</Dialog.Title>
				<Dialog.Description>{t("In Home Assistant each family has a server of its own, and a group needs everyone's gateway on the same one.")}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
		{:else if !app.canGroup}
			<Dialog.Header>
				<Dialog.Title>{t('Set up your family first')}</Dialog.Title>
				<Dialog.Description>{t('A group connects families that already use Lykta. Finish your own setup on this device, then open the group link again.')}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
		{:else if !app.lyktaGateway && !app.noGateway && !same}
			<Dialog.Header>
				<Dialog.Title>{t("Your gateway needs Lykta's firmware first")}</Dialog.Title>
				<Dialog.Description>{t('Upgrade it in Settings → Group with other families. It takes about 3 minutes. Then open the group link again.')}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Footer>
				<Button variant="outline" onclick={close}>{t('Cancel')}</Button>
				<Button onclick={() => { close(); app.openSettings('settings-group'); }}>{t('Go to Settings')}</Button>
			</Dialog.Footer>
		{:else if same}
			<Dialog.Header>
				<Dialog.Title>{t("You're already in this group")}</Dialog.Title>
			</Dialog.Header>
			<Dialog.Footer><Button onclick={close}>{t('OK')}</Button></Dialog.Footer>
		{:else}
			<Dialog.Header>
				<Dialog.Title>{t('Join this group?')}</Dialog.Title>
				<Dialog.Description>{t("The group's gateways will pass on your trackers' positions when they hear them.")}</Dialog.Description>
			</Dialog.Header>
			<div class="text-muted-foreground grid gap-2 text-sm">
				<p>{t("The other families can't see positions or names. They can see your trackers' radio numbers and when one was heard.")}</p>
				{#if app.noGateway}<NoGatewayNote />{/if}
				{#if app.group}<p>{t("You'll leave the group you're in now.")}</p>{/if}
			</div>
			<Dialog.Footer>
				<Button variant="outline" onclick={close}>{t('Cancel')}</Button>
				<Button onclick={join}>{t('Join')}</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
