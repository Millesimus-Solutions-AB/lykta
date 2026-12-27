/* App updates: SvelteKit polls /_app/version.json; when a new version is deployed we reload, but never while
 * something that must not be interrupted is happening (setup guide, writing settings to a radio). */
import { updated } from '$app/state';
import { t } from './i18n.svelte.js';
import { toast } from 'svelte-sonner';

let holds = $state(0);
let prompted = false;

/** Block automatic reloads while `fn` runs, or until the returned release function is called. */
export function holdUpdates(): () => void {
	holds++;
	let released = false;
	return () => {
		if (!released) holds--;
		released = true;
	};
}

function reload() {
	location.reload();
}

/** Call once from the root layout. */
export function watchUpdates() {
	$effect(() => {
		if (!updated.current) return;
		if (holds > 0) return; // re-runs when the hold is released
		// Reload silently if nobody is looking; otherwise offer it.
		if (document.visibilityState === 'hidden') return reload();
		if (prompted) return;
		prompted = true;
		toast(t('Lykta was updated'), {
			description: t('Reload to get the new version. Your places and history are kept.'),
			duration: Infinity,
			action: { label: t('Reload'), onClick: reload }
		});
	});
	const onHide = () => {
		if (updated.current && holds === 0 && document.visibilityState === 'hidden') reload();
	};
	// A tab from before a deploy can ask for code files that no longer exist: reload instead of breaking.
	const onPreloadError = (e: Event) => {
		e.preventDefault();
		if (holds === 0) reload();
	};
	$effect(() => {
		document.addEventListener('visibilitychange', onHide);
		window.addEventListener('vite:preloadError', onPreloadError);
		return () => {
			document.removeEventListener('visibilitychange', onHide);
			window.removeEventListener('vite:preloadError', onPreloadError);
		};
	});
}
