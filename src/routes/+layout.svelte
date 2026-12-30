<script lang="ts">
	/* Around every page: colours, messages at the edge of the screen and automatic updates. */
	import './layout.css';
	import favicon from '#lib/assets/favicon.svg';
	import { ModeWatcher } from 'mode-watcher';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import type { LayoutProps } from './$types';
	import { watchUpdates } from '#lib/updates.svelte.js';
	import { watchInstall } from '#lib/install.svelte.js';

	let { children }: LayoutProps = $props();
	watchUpdates();
	watchInstall();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Lykta</title>
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
</svelte:head>

<ModeWatcher defaultMode="light" />
<Toaster position="top-center" richColors closeButton />
<Tooltip.Provider delayDuration={300}>
	{@render children()}
</Tooltip.Provider>
