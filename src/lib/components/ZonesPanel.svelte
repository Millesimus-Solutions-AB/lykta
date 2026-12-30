<script lang="ts">
	/* The family's places, such as home and school: add, change and delete them. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Slider } from '#lib/components/ui/slider/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Crosshair from '@lucide/svelte/icons/crosshair';

	const KINDS: Record<string, string> = { home: 'Home', school: 'School', activity: 'Activity', other: 'Other' }; // translated where shown
	const upd = (id: number, patch: any) => app.tracker.updateZone(id, patch);
	/** Deleted on all of the family's devices, so a slip of the finger can be undone. */
	function remove(z: any) {
		const tracker = app.tracker, { name, kind, lat, lon, radius } = z;
		tracker.deleteZone(z.id);
		toast(t('{name} was deleted', { name }), {
			duration: 10000,
			action: { label: t('Undo'), onClick: () => { if (app.tracker === tracker) tracker.addZone({ name, kind, lat, lon, radius }); } }
		});
	}
</script>

<div class="grid gap-3 p-4">
	<p class="text-muted-foreground text-sm">
		{t('Places drive "left home" / "arrived at school" alerts, trip times and ETAs. Drag a zone\'s centre dot on the map to move it.')}
	</p>
	<Button variant={app.addZoneMode ? 'default' : 'outline'} onclick={() => (app.addZoneMode = !app.addZoneMode)}>
		{#if app.addZoneMode}<Crosshair />{t('Click on the map…')}{:else}<Plus />{t('Add a place')}{/if}
	</Button>
	{#each app.zones as z (z.id)}
		<div class="grid gap-3 rounded-lg border p-3">
			<div class="flex gap-2">
				<Input value={z.name} class="flex-1" aria-label={t('Name')} onchange={(e) => {
					const name = e.currentTarget.value.trim() || t('Place');
					e.currentTarget.value = name;
					upd(z.id, { name });
				}} />
				<Select.Root type="single" value={z.kind} onValueChange={(v) => upd(z.id, { kind: v })}>
					<Select.Trigger class="w-28">{t(KINDS[z.kind] ?? 'Other')}</Select.Trigger>
					<Select.Content>
						{#each Object.entries(KINDS) as [v, label]}<Select.Item value={v} label={t(label)} />{/each}
					</Select.Content>
				</Select.Root>
			</div>
			<div class="flex items-center gap-3">
				<span class="text-muted-foreground w-16 text-xs tabular-nums">{Math.round(z.radius)} m</span>
				<Slider type="single" min={20} max={500} step={5} value={z.radius} onValueChange={(v: number) => upd(z.id, { radius: v })} aria-label={t('Size of {name}', { name: z.name })} />
				<Button size="icon-sm" variant="ghost" onclick={() => app.focus(z.lat, z.lon, 16)} aria-label={t('Show on map')}><Crosshair /></Button>
				<Button size="icon-sm" variant="ghost" onclick={() => remove(z)} aria-label={t('Delete place')}><Trash2 /></Button>
			</div>
		</div>
	{/each}
</div>
