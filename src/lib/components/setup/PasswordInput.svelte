<script lang="ts">
	/* A password field with a show/hide button. Always starts hidden. */
	import { t } from '#lib/i18n.svelte.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';

	let { id, value = $bindable() }: { id: string; value: string } = $props();
	let shown = $state(false);
</script>

<div class="relative">
	<Input {id} type={shown ? 'text' : 'password'} bind:value class="pr-10" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false} />
	<button type="button" onclick={() => (shown = !shown)} aria-label={shown ? t('Hide password') : t('Show password')} title={shown ? t('Hide password') : t('Show password')}
		class="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-md outline-none focus-visible:ring-3">
		{#if shown}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
	</button>
</div>
