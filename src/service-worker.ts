/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
/* Minimal service worker. It exists so phones can show notifications (Android and installed iPhone web apps only
 * allow them through a service worker) and so the app can be installed. It deliberately caches nothing: every
 * load gets the current version from the server, which keeps updates simple and reliable. */
const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', () => sw.skipWaiting());
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()));

// Tapping a notification brings the open app to the front (or opens it).
sw.addEventListener('notificationclick', (e) => {
	e.notification.close();
	e.waitUntil(
		(async () => {
			const all = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
			const open = all.find((c) => new URL(c.url).origin === sw.location.origin);
			if (open) return open.focus();
			return sw.clients.openWindow(sw.registration.scope);
		})()
	);
});
