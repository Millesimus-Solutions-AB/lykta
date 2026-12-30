<script lang="ts">
	/* On a card: something with the movement alarm on has started to move. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import { when } from '#lib/format.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import LocateFixed from '@lucide/svelte/icons/locate-fixed';
	import Siren from '@lucide/svelte/icons/siren';

	let { n }: { n: any } = $props();
</script>

<div class="border-destructive/40 bg-destructive/10 mt-3 grid gap-2 rounded-xl border p-3 text-sm">
	<p class="text-destructive flex items-start gap-1.5 font-medium">
		<Siren class="mt-0.5 size-4 shrink-0" />{t('{name} started moving {time}', { name: n.name, time: when(n.guard_alarm) })}
	</p>
	<div class="flex flex-wrap gap-1.5">
		<Button size="sm" onclick={() => app.follow(n.id)}><LocateFixed />{t('Follow it')}</Button>
		<Button size="sm" variant="outline" onclick={() => app.tracker.edit(n.id, { guard: true })}>{t("It's fine, watch it here")}</Button>
	</div>
</div>
