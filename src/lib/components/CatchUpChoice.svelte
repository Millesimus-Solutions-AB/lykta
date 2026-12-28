<script lang="ts">
	/* Whether the server may keep the family's encrypted packets in its memory for a while (mesh/catchup.js). Shown in the
	 * setup guide and in Settings. Off unless chosen, and says plainly what it means for privacy. */
	import { t, tb } from '#lib/i18n.svelte.js';
	import { catchUpHours } from '#lib/site.svelte.js';
	import Lock from '@lucide/svelte/icons/lock';
	import MemoryStick from '@lucide/svelte/icons/memory-stick';
	import Eye from '@lucide/svelte/icons/eye';

	let { on, onChange }: { on: boolean; onChange: (on: boolean) => void } = $props();
	const hours = $derived(catchUpHours());
</script>

<p class="text-muted-foreground">
	{t('The server passes positions on without keeping them. What a tracker sends while nobody in the family has Lykta open is therefore lost. If you want, the server can hold on to it until someone opens Lykta.')}
</p>
<div class="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t('Positions sent while nobody has Lykta open')}>
	{#each [[false, t('Keep nothing'), t('The most private choice. The history has gaps when nobody has Lykta open.')], [true, t('Keep for up to {hours} hours', { hours }), t('Whoever opens Lykta next gets the positions, and when someone left or arrived.')]] as [v, label, hint]}
		<button
			role="radio"
			aria-checked={on === v}
			class="rounded-lg border p-3 text-left {on === v ? 'border-primary ring-primary/30 ring-2' : ''}"
			onclick={() => onChange(v as boolean)}
		>
			<span class="block font-medium">{label}</span>
			<span class="text-muted-foreground mt-1 block text-xs">{hint}</span>
		</button>
	{/each}
</div>
<div class="bg-muted/60 grid gap-2 rounded-lg p-3 text-xs">
	<p class="font-medium">{t('Your privacy if you turn it on')}</p>
	<p class="flex items-start gap-2">
		<Lock class="text-success mt-px size-3.5 shrink-0" />
		<span>{@html tb("**Nobody else can read it.** The tracker encrypts everything before sending, and the key exists only on your family's radios and devices. Whoever runs the server can't see positions or names.")}</span>
	</p>
	<p class="flex items-start gap-2">
		<MemoryStick class="text-success mt-px size-3.5 shrink-0" />
		<span>{@html tb('**It is never saved to disk.** The encrypted messages are only held in the working memory. They are deleted after {hours} hours, and at once if you turn this off or the server restarts.', { hours })}</span>
	</p>
	<p class="flex items-start gap-2">
		<Eye class="text-muted-foreground mt-px size-3.5 shrink-0" />
		<span>{@html tb('**What the server can tell:** which radio sent something, and when. Not where it was or what it sent.')}</span>
	</p>
</div>
