<script lang="ts">
	/* Some radios have to be put in install mode by hand before new firmware can be written. */
	import { t } from '#lib/i18n.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';

	let { onContinue }: { onContinue: () => void } = $props();
</script>

<p class="text-sm">{t('The radio needs a little help to start the installation. Nothing has been changed yet.')}</p>
<ol class="grid list-decimal gap-1.5 pl-5 text-sm">
	<li>{t('Hold the BOOT button (on some radios marked PRG or USER).')}</li>
	<li>{t('Press RESET once, then let go of BOOT. If there is no RESET button, unplug the cable and plug it in again while holding BOOT.')}</li>
	<li>{t('Press Continue and pick the radio again. It may have a new name in the list.')}</li>
</ol>
<Button size="lg" onclick={onContinue}>{t('Continue')}</Button>
