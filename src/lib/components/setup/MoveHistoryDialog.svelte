<script lang="ts">
	/* A radio that got a new ID shows up as a new one. This moves what is known under the old ID to the new one. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';

	let { from, open = $bindable(false) }: { from: any; open?: boolean } = $props();

	let to = $state('');
	let busy = $state(false);
	const targets = $derived(app.tracked.filter((n) => !n.is_gateway && n.id !== from?.id));
	const target = $derived(targets.find((n) => n.id === to));

	$effect(() => {
		if (!open) return;
		// The one with the same name ("Teo (before the update)"), or the only one there is.
		untrack(() => (to = (targets.find((n) => from.name.startsWith(n.name)) ?? (targets.length === 1 ? targets[0] : null))?.id ?? ''));
	});

	async function move() {
		const { name } = target!;
		busy = true;
		const ok = await app.tracker.moveHistory(from.id, to).finally(() => (busy = false));
		if (ok) toast.success(t('The history now belongs to {name}', { name }));
		open = false;
	}
</script>

<Dialog.Root bind:open={() => open, (v) => { if (!busy) open = v; }}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{t('Move the history')}</Dialog.Title>
			<Dialog.Description>{t('For a tracker that got a new ID, for example with an update. Positions, events and trips move to the new one, and {name} disappears from the list, also on your other devices.', { name: from?.name ?? '' })}</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-1.5">
			<Label>{t('Move to')}</Label>
			<Select.Root type="single" bind:value={to} disabled={busy}>
				<Select.Trigger class="w-full"><span class="truncate">{target?.name ?? t('Choose…')}</span></Select.Trigger>
				<Select.Content>{#each targets as n (n.id)}<Select.Item value={n.id} label={n.name} />{/each}</Select.Content>
			</Select.Root>
		</div>
		<p class="text-muted-foreground text-xs">{t("This can't be undone. Only do it if it's the same tracker.")}</p>
		<Dialog.Footer>
			<Button variant="outline" disabled={busy} onclick={() => (open = false)}>{t('Cancel')}</Button>
			<Button disabled={!target || busy} onclick={move}>{#if busy}<LoaderCircle class="animate-spin" />{/if}{t('Move')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
