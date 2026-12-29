<script lang="ts">
	/* Paste a group link. Joining is confirmed in the dialog that opens (GroupJoin). */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { parseGroupLink } from '#lib/mesh/group.js';
	import { knownBroker } from '#lib/site.svelte.js';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';

	let { placeholder = t('Or paste a group link') }: { placeholder?: string } = $props();
	let pasted = $state('');
	function open(e: Event) {
		e.preventDefault();
		const link = parseGroupLink(pasted);
		if (!link) return toast.error(t("That isn't a valid group link"));
		pasted = '';
		app.pendingGroup = { ...(link as any), b: knownBroker((link as any).b) };
	}
</script>

<form class="flex gap-2" onsubmit={open}>
	<Input bind:value={pasted} autocomplete="off" {placeholder} aria-label={t('Group link')} />
	<Button type="submit" variant="outline" class="h-auto self-stretch" disabled={!pasted.trim()}>{t('Join')}</Button>
</form>
