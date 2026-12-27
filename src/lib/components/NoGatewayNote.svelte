<script lang="ts">
	/* What a family without a home gateway should know, in the setup guide, the group panel and before joining a group. */
	import { groupsWork } from '#lib/site.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
</script>

<Alert.Root>
	<TriangleAlert />
	<Alert.Title>{groupsWork() ? t('A home gateway is worth having') : t('You need a home gateway')}</Alert.Title>
	<Alert.Description>
		{#if !groupsWork()}
		<p>{t('Your trackers send to the gateway, which passes their positions on to Lykta. Without one, nothing shows up here. You can start now and add one later under Settings.')}</p>
		{:else}
		<p>{t("Without one, you only see your trackers where another family's gateway hears them. That may not include your own home and street.")}</p>
		<p>{t('With one, you get your own coverage and help the other families in your area too.')}</p>
		{/if}
	</Alert.Description>
</Alert.Root>
