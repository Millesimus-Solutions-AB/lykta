import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// Open tabs notice a new deploy (see src/lib/updates.svelte.ts).
			version: { pollInterval: 5 * 60_000 },
			// Strict content security policy, emitted as a <meta> tag with hashes of SvelteKit's own inline script.
			csp: {
				mode: 'hash',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'], // Leaflet and Svelte set inline styles
					'img-src': ['self', 'data:', 'blob:', 'https://tile.openstreetmap.org', 'https://*.tile.opentopomap.org', 'https://server.arcgisonline.com'],
					'connect-src': [
						'self',
						...(process.env.PUBLIC_MQTT_BROKER ? [process.env.PUBLIC_MQTT_BROKER as any] : []),
						// Extra brokers of a larger installation (deploy/broker/): families placed there connect to them.
						...(process.env.PUBLIC_BROKER_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean).map((h) => `wss://${h}` as any)
					],
					'font-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['self'],
					'form-action': ['self'],
					'worker-src': ['self', 'blob:'], // mqtt.js keep-alive timers run in a blob worker
					'manifest-src': ['self']
				}
			}
		})
	]
});
