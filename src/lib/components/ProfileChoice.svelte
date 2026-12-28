<script lang="ts">
	/* How often a tracker reports: one of the ready-made profiles, or a time the family chooses (profiles.ts). */
	import { t } from '#lib/i18n.svelte.js';
	import { EVERY_CHOICES, PROFILE_LIST, everyId, everySecs, timeText, type ProfileId } from '#lib/profiles.js';
	import Clock from '@lucide/svelte/icons/clock';

	let {
		value = $bindable(),
		kind = 'person',
		profiles = PROFILE_LIST,
		disabled = false
	}: { value: ProfileId; kind?: string; profiles?: readonly any[]; disabled?: boolean } = $props();
	const secs = $derived(everySecs(value));
	const uid = $props.id();
</script>

<div class="grid gap-2 {profiles.length > 1 ? 'sm:grid-cols-2' : ''}">
	{#each profiles as p (p.id)}
		<button type="button" class="rounded-lg border p-3 text-left text-sm {value === p.id ? 'border-primary ring-primary/30 ring-2' : ''}"
			aria-pressed={value === p.id} {disabled} onclick={() => (value = p.id)}>
			<div class="flex items-center gap-2 font-medium"><p.icon class="size-4" />{t(p.label)}</div>
			<p class="text-muted-foreground mt-1 text-xs">{t(p.hint)}</p>
		</button>
	{/each}
	{#if profiles.length > 1}
		<button type="button" class="rounded-lg border p-3 text-left text-sm {secs ? 'border-primary ring-primary/30 ring-2' : ''}"
			aria-pressed={!!secs} {disabled} onclick={() => (value = secs ? value : everyId(kind === 'bike' ? 4 * 3600 : 15 * 60))}>
			<div class="flex items-center gap-2 font-medium"><Clock class="size-4" />{t('Choose the time yourself')}</div>
			<p class="text-muted-foreground mt-1 text-xs">{t('From 5 minutes to a day between positions, with the GPS off in between. Good for a parked bike.')}</p>
		</button>
	{/if}
</div>
{#if secs}
	<div class="grid gap-2 rounded-lg border p-3 text-sm">
		<div class="flex flex-wrap items-center gap-2">
			<label for="{uid}-every" class="font-medium">{t('Time between positions')}</label>
			<select id="{uid}-every" class="border-input bg-background h-9 rounded-md border px-2" {disabled} value={secs} onchange={(e) => (value = everyId(+e.currentTarget.value))}>
				{#each EVERY_CHOICES.includes(secs) ? EVERY_CHOICES : [secs, ...EVERY_CHOICES] as s (s)}<option value={s}>{timeText(s)}</option>{/each}
			</select>
		</div>
		<p class="text-muted-foreground text-xs">
			{t('You see where it was at the last position. Alerts, also the movement alarm, can come up to {time} late.', { time: timeText(secs) })}
			{t('The tracker still sends a sign of life with its battery level every half hour.')}
			{t('If you ask where it is, it answers with its last known position.')}
			{t('The radio stays on, so it can still be switched to searching from nearby.')}
		</p>
	</div>
{/if}
