<script lang="ts">
	/* The families on this device: switch between them, add one from a link, or delete one. */
	import { app, familyInfo } from '#lib/state.svelte.js';
	import { mustPaste } from '#lib/site.svelte.js';
	import { andList } from '#lib/format.js';
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import Check from '@lucide/svelte/icons/check';
	import House from '@lucide/svelte/icons/house';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';

	const open = $derived(app.profile ? familyInfo(app.profile).id : '');
	// app.nodes: the open family's names may just have changed
	const list = $derived((void app.nodes, app.families.map((p) => ({ p, ...familyInfo(p) }))));
	const several = $derived(list.length > 1);
	let adding = $state(false);
	let link = $state('');
	let bad = $state(false);
	let removing = $state<any>(null);
	let removeOpen = $state(false);

	function add(e: Event) {
		e.preventDefault();
		bad = !app.addFamily(link);
		if (bad) return;
		adding = false;
		link = '';
	}
</script>

<section class="grid gap-2">
	<h4 class="font-semibold">{several ? t('Families on this device') : t('Another family')}</h4>
	{#if several}
		<ul class="divide-y rounded-lg border">
			{#each list as f (f.id)}
				<li class="flex items-center gap-1 pr-1.5">
					<button class="hover:bg-muted/60 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left disabled:hover:bg-transparent" disabled={f.id === open} aria-current={f.id === open} onclick={() => app.switchFamily(f.p)}>
						{#if f.id === open}<Check class="text-success size-4 shrink-0" />{:else}<House class="text-muted-foreground size-4 shrink-0" />{/if}
						<span class="grid min-w-0 flex-1">
							<span class="truncate font-medium">{f.name}</span>
							{#if f.trackers.length}<span class="text-muted-foreground truncate text-xs">{andList(f.trackers)}</span>{/if}
						</span>
						<span class="text-xs {f.id === open ? 'text-muted-foreground' : 'text-primary font-medium'}">{f.id === open ? t('Open now') : t('Switch')}</span>
					</button>
					{#if f.id !== open}
						<Button size="icon-sm" variant="ghost" aria-label={t('Delete {name} from this device', { name: f.name })} onclick={() => { removing = f; removeOpen = true; }}><Trash2 /></Button>
					{/if}
				</li>
			{/each}
		</ul>
		<p class="text-muted-foreground text-xs">{t('Lykta follows one family at a time. You get no alerts from the others.')}</p>
	{:else}
		<p class="text-muted-foreground text-xs">{t('Do you also want to follow a family with its own Lykta? Add it with its setup link, and switch between them here.')}</p>
	{/if}
	<Button variant="outline" onclick={() => { bad = false; adding = true; }}><Plus />{t('Add a family')}</Button>
</section>

<Dialog.Root bind:open={adding} onOpenChange={(o) => { if (!o) link = ''; }}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('Add a family')}</Dialog.Title>
			<Dialog.Description>{t('Someone in the family shares its setup link: Settings → Share setup link.')}{mustPaste() ? '' : ` ${t('Open the link on this device, or paste it here.')}`}</Dialog.Description>
		</Dialog.Header>
		<form class="grid gap-3" onsubmit={add}>
			<div class="grid gap-1.5">
				<Label for="family-link">{t('Setup link')}</Label>
				<Input id="family-link" bind:value={link} autocomplete="off" oninput={() => (bad = false)} />
				{#if bad}<p class="text-destructive text-xs">{t('That setup link is invalid')}</p>{/if}
			</div>
			<Button type="submit" disabled={!link.trim()}>{t('Continue')}</Button>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={removeOpen}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{t('Delete {name} from this device?', { name: removing?.name ?? '' })}</Dialog.Title>
			<Dialog.Description>{t("Its key, places and history are deleted here. You need its setup link to get back in. The family's other devices are not affected.")}</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (removeOpen = false)}>{t('Cancel')}</Button>
			<Button variant="destructive" onclick={() => { app.removeFamily(removing.p); removeOpen = false; }}>{t('Delete')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
