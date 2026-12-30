<script lang="ts">
	/* Simple or detailed view. */
	import { t } from '#lib/i18n.svelte.js';

	type View = 'simple' | 'detailed';
	let { value, onPick }: { value: View; onPick: (view: View) => void } = $props();
</script>

<div class="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1" role="radiogroup" aria-label={t('View')}>
	{#each [['simple', 'Simple', 'Where everyone is, and when they arrive'], ['detailed', 'Detailed', 'Also battery, signal, radios and history']] as [view, label, hint]}
		<button
			role="radio"
			aria-checked={value === view}
			class="rounded-md px-3 py-2 text-left transition-colors {value === view ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
			onclick={() => onPick(view as View)}
		>
			<span class="block font-medium">{t(label)}</span>
			<span class="block text-xs leading-snug opacity-80">{t(hint)}</span>
		</button>
	{/each}
</div>
