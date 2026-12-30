<script lang="ts">
	/* The round button on a card: a person's initials, or a picture of what the tracker is on. Shows them on the map. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { freshness, initials, shownColor, textOn } from '#lib/format.js';
	import { KINDS, kindOf } from '#lib/kinds.js';

	let { n, class: size, iconClass }: { n: any; class: string; iconClass: string } = $props();
	const Icon = $derived(KINDS[kindOf(n)].icon);
	const color = $derived(shownColor(n, freshness(n, app.now)));
</script>

<button
	class="grid shrink-0 place-items-center rounded-full font-bold shadow {size}"
	style="background:{color};color:{textOn(color)}"
	onclick={() => app.follow(n.id)}
	aria-label={t('Show {name} on the map', { name: n.name })}
>
	{#if kindOf(n) === 'person'}{initials(n.alias || n.short_name || n.name)}{:else}<Icon class={iconClass} />{/if}
</button>
