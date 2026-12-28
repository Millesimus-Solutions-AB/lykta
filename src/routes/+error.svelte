<script lang="ts">
	/* Shown if the app itself fails, or for an address that doesn't exist. Starting again keeps everything that was saved. */
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const missing = $derived(page.status === 404);
	const again = () => (missing ? location.assign(resolve('/')) : location.reload());
</script>

<div class="grid min-h-dvh place-content-center justify-items-center gap-3 p-6 text-center">
	<h1 class="text-lg font-semibold">{missing ? t("This page doesn't exist") : t('Something went wrong')}</h1>
	<p class="text-muted-foreground text-sm">{t('Your places and history are still here.')}</p>
	<Button onclick={again}>{missing ? t('Open Lykta') : t('Reload')}</Button>
</div>
