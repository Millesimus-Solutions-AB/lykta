<script lang="ts">
	import { KINDS, kindOf } from '#lib/kinds.js';
	/** Where the map opens before any positions are known: Majorna, Gothenburg. */
	const DEFAULT_VIEW = { center: [57.6905, 11.925] as [number, number], zoom: 14 }; // Majorna, Gothenburg
	import { onMount, onDestroy, untrack, mount, unmount, flushSync } from 'svelte';
	import { app } from '#lib/state.svelte.js';
	import { t, i18n } from '#lib/i18n.svelte.js';
	import { ago, freshness, shownColor, textOn } from '#lib/format.js';
	import { steadyTrail } from '#lib/mesh/trail.js';
	import { buildCoverage, classify, median, reliability, samples, confidence, FEW_SAMPLES, COVERAGE_COLORS, type CoverageCell, type CoverageClass } from '#lib/coverage.js';
	import X from '@lucide/svelte/icons/x';

	let { onAddZone }: { onAddZone: (lat: number, lon: number) => void } = $props();

	let el: HTMLDivElement;
	let L: any = null;
	let map: any = null;
	let layers: any = {};
	const markers = new Map<string, any>();
	const precisionCircles = new Map<string, any>();
	const trails = new Map<string, { line: any; pts: any[] }>(); // pts: every position; the line leaves out GPS drift
	let zoneLayer: any, historyLayer: any, scrubMarker: any;
	let fitted = false, homed = false;
	/** The home gateway isn't shown: it stands still at home, which the Home place already marks. */
	const shown = (n: any) => n.lat != null && !(n.is_gateway && !n.tracked);
	let destroyed = false;
	let ro: ResizeObserver | null = null;

	const ZONE_COLORS: Record<string, string> = { home: '#30a46c', school: '#3e63dd', activity: '#f76b15', other: '#71717a' };
	const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
	const initials = (n: any) => esc([...(n.alias || n.short_name || n.long_name || n.id)].slice(0, 2).join('').toUpperCase());
	// People get their initials, pets and things the same icon as on their card (the colour still tells them apart).
	const icons = new Map<string, string>();
	function badge(n: any) {
		const kind = kindOf(n);
		if (kind === 'person') return initials(n);
		if (!icons.has(kind)) {
			const target = document.createElement('div');
			const c = mount(KINDS[kind].icon, { target, props: { size: 22, strokeWidth: 2.5 } });
			flushSync();
			icons.set(kind, target.querySelector('svg')?.outerHTML ?? '');
			unmount(c);
		}
		return icons.get(kind);
	}


	function trackedIcon(n: any) {
		const age = app.now - (n.pos_time || 0), fresh = freshness(n, app.now), bg = shownColor(n, fresh);
		const moving = (n.speed ?? 0) > 0.5 && fresh === 'fresh';
		const html = `<div class="lykta-marker ${fresh === 'fresh' ? '' : 'lykta-quiet'} ${n.guard_alarm ? 'lykta-alarm' : ''}" style="--c:${esc(n.color)};width:38px;height:38px">
			${age < 45 && fresh === 'fresh' ? '<div class="lykta-pulse"></div>' : ''}
			${moving && n.heading != null ? `<div class="lykta-arrow" style="transform:rotate(${Math.round(n.heading)}deg)"><svg viewBox="0 0 64 64"><path d="M32 3 42 19H22Z"/></svg></div>` : ''}
			<div class="lykta-dot" style="background:${esc(bg)};color:${textOn(bg)}">${badge(n)}</div>
			${fresh === 'fresh' ? '' : `<div class="lykta-ago">${esc(ago(n.pos_time, app.now))}</div>`}</div>`;
		return L.divIcon({ html, className: '', iconSize: [38, 38], iconAnchor: [19, 19] });
	}
	const nodeIcon = () => L.divIcon({ html: '<div class="lykta-node"></div>', className: '', iconSize: [12, 12], iconAnchor: [6, 6] });

	function popupHtml(n: any) {
		const ago = n.last_heard ? Math.round((Date.now() / 1000 - n.last_heard) / 60) : null;
		return `<b>${esc(n.name)}</b><br><span style="color:#71717a">${esc(n.id)}</span><br>
			${ago != null ? `${esc(ago < 1 ? t('Heard just now') : t('Heard {m} min ago', { m: ago }))}<br>` : ''}
			${n.battery != null ? `${esc(t('Battery'))} ${n.battery > 100 ? 'USB' : esc(n.battery) + '%'}<br>` : ''}
			${n.hops != null ? esc(n.hops === 1 ? t('1 hop away') : t('{n} hops away', { n: n.hops })) : ''}`;
	}

	/** A tracker on the map: follow it and bring its card into view. Other radios open a popup instead. */
	function onMarkerClick(id: string) {
		app.selectedId = id;
		const n = app.mapNodes.find((x) => x.id === id);
		if (!n?.tracked) return;
		app.follow(id);
		if (app.isPhone && app.sheet === 'peek') app.sheet = 'half';
		requestAnimationFrame(() => document.getElementById(`card-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
	}

	function syncNodes() {
		if (!map) return;
		const seen = new Set<string>();
		for (const n of app.mapNodes) {
			if (!shown(n)) continue;
			if (app.simple && !n.tracked) continue; // simple view: only the trackers the family follows
			seen.add(n.id);
			let m = markers.get(n.id);
			const icon = n.tracked ? trackedIcon(n) : nodeIcon();
			// Only swap the icon when it looks different: replacing the element mid-click swallows the click.
			const iconKey = icon.options.html;
			if (!m) {
				m = L.marker([n.lat, n.lon], { icon, zIndexOffset: n.tracked ? 1000 : 0 }).addTo(map);
				m.on('click', () => onMarkerClick(n.id));
				markers.set(n.id, m);
			} else {
				m.setLatLng([n.lat, n.lon]);
				if (m.lyktaIcon !== iconKey) m.setIcon(icon);
				m.setZIndexOffset(n.tracked ? 1000 : 0);
			}
			m.lyktaIcon = iconKey;
			m.getElement()?.setAttribute('aria-label', n.name);
			if (n.tracked) m.unbindPopup();
			else {
				const html = popupHtml(n);
				if (!m.getPopup()) m.bindPopup(html);
				else if (m.getPopup().getContent() !== html) m.setPopupContent(html);
			}
			// reduced channel precision: show the real uncertainty
			let pc = precisionCircles.get(n.id);
			if (n.tracked && n.precision_m) {
				if (!pc) precisionCircles.set(n.id, (pc = L.circle([n.lat, n.lon], { radius: n.precision_m, color: n.color, weight: 1, dashArray: '4 4', fillOpacity: 0.06 }).addTo(map)));
				pc.setLatLng([n.lat, n.lon]).setRadius(n.precision_m);
			} else if (pc) {
				pc.remove();
				precisionCircles.delete(n.id);
			}
		}
		for (const [id, m] of markers) if (!seen.has(id)) (m.remove(), markers.delete(id));
		placeLabels();
		if (!fitted && app.mapNodes.some(shown)) {
			fitted = true;
			if (app.followId) app.follow(app.followId);
			else fitAll();
		}
	}

	/** The "4 min ago" labels: under the marker, or over it if another tracker or label is in the way. No room at all: hidden (it is on the card). */
	function placeLabels() {
		type Box = { id: string; x: number; y: number; w: number; h: number };
		const taken: Box[] = [];
		const labels: { id: string; p: any; el: HTMLElement }[] = [];
		for (const [id, m] of markers) {
			if (!app.mapNodes.find((n) => n.id === id)?.tracked) continue;
			const p = map.latLngToLayerPoint(m.getLatLng());
			taken.push({ id, x: p.x - 19, y: p.y - 19, w: 38, h: 38 });
			const el = m.getElement()?.querySelector('.lykta-ago');
			if (el) labels.push({ id, p, el });
		}
		for (const { id, p, el } of labels) {
			const w = el.offsetWidth, h = el.offsetHeight;
			const spot = [22, -22 - h].find((dy) =>
				taken.every((b) => b.id === id || p.x - w / 2 >= b.x + b.w || p.x + w / 2 <= b.x || p.y + dy >= b.y + b.h || p.y + dy + h <= b.y));
			el.style.visibility = spot == null ? 'hidden' : '';
			el.classList.toggle('lykta-ago-over', spot != null && spot < 0);
			if (spot != null) taken.push({ id: `${id} label`, x: p.x - w / 2, y: p.y + spot, w, h });
		}
	}

	function syncZones() {
		// Before anyone has been seen, open the map on Home rather than on the default view.
		const home = app.zones.find((z) => z.kind === 'home');
		if (map && home && !fitted && !homed) (homed = true), map.setView([home.lat, home.lon], 15);
		if (!map) return;
		zoneLayer.clearLayers();
		const editing = app.tab === 'zones';
		for (const z of app.zones) {
			const c = ZONE_COLORS[z.kind] || ZONE_COLORS.other;
			L.circle([z.lat, z.lon], { radius: z.radius, color: c, weight: 2, fillOpacity: 0.08, interactive: false })
				.bindTooltip(esc(z.name), { permanent: true, direction: 'center', className: 'lykta-zone-label', pane: 'zoneNames' })
				.addTo(zoneLayer);
			if (editing) {
				const h = L.marker([z.lat, z.lon], {
					draggable: true,
					icon: L.divIcon({ html: `<div class="lykta-zone-handle" style="background:${c}"></div>`, className: '', iconSize: [14, 14], iconAnchor: [7, 7] })
				}).addTo(zoneLayer);
				h.getElement()?.setAttribute('aria-label', t('Move {name}', { name: z.name }));
				h.on('dragend', () => {
					const ll = h.getLatLng();
					app.tracker.updateZone(z.id, { lat: ll.lat, lon: ll.lng });
				});
			}
		}
	}

	const trailLine = (pts: any[]) => steadyTrail(pts, untrack(() => app.zones)).map((p: any) => [p.lat, p.lon]);

	/** How far back the lines go, in seconds. 0: none (the simple view, unless switched on). */
	const trailSpan = () => (app.simple ? (app.trails ? 86400 : 0) : Number(app.trail));
	/** What has become too old disappears from the lines, also when nothing new comes in. */
	function trimTrails() {
		const t0 = Date.now() / 1000 - trailSpan();
		for (const t of trails.values()) {
			const old = t.pts.findIndex((p: any) => p.t >= t0);
			if (old === 0 || !t.pts.length) continue;
			t.pts.splice(0, old < 0 ? t.pts.length : old);
			t.line.setLatLngs(trailLine(t.pts));
		}
	}

	let trailLoad = 0;
	async function loadTrails() {
		if (!map || !app.tracker) return;
		const load = ++trailLoad;
		for (const t of trails.values()) t.line.remove();
		trails.clear();
		const span = trailSpan();
		if (!span) return;
		const now = Date.now() / 1000;
		for (const n of app.tracked) {
			const pts = await app.tracker.track(n.id, now - span, now + 60);
			if (load !== trailLoad || !map) return; // a newer one is drawing them
			const line = L.polyline(trailLine(pts), { color: n.color, weight: 4, opacity: 0.7, lineJoin: 'round' }).addTo(map);
			trails.set(n.id, { line, pts });
		}
	}

	function onPoint(id: string, p: any) {
		const t = trails.get(id);
		if (!t) return;
		t.pts.push(p);
		t.line.setLatLngs(trailLine(t.pts));
	}

	// ---- measured coverage (Settings → Debug)
	const COVERAGE_LABELS: Record<CoverageClass, string> = { good: 'Reliable', ok: 'Usually heard', weak: 'Patchy', lost: 'Not heard' };
	let coverageLayer: any = null;
	let coverageRenderer: any = null; // one canvas for all squares, reused across refreshes
	let coverageBusy = false;
	function coveragePopup(c: CoverageCell, k: CoverageClass) {
		const m = median(c.margins);
		const lines = [
			c.heard ? t('Heard {n} times', { n: c.heard }) : '',
			c.missed ? t('About {n} positions went missing here', { n: c.missed }) : '',
			c.heard && c.missed ? t('{pct} % of expected positions arrived', { pct: Math.round(Math.min(1, reliability(c)) * 100) }) : '',
			m != null ? t('Typical signal: {db} dB above what the radio can decode', { db: Math.round(m) }) : '',
			c.relayed ? t('{n} of them through another node', { n: c.relayed }) : '',
			c.last ? t('Last heard {when}', { when: ago(c.last, app.now) }) : '',
			samples(c) < FEW_SAMPLES ? t('Only {n} observations here, so this may be chance', { n: samples(c) }) : ''
		].filter(Boolean);
		return `<b>${esc(t(COVERAGE_LABELS[k]))}</b><br>${lines.map(esc).join('<br>')}`;
	}
	async function syncCoverage() {
		if (!map || !L) return;
		if (!app.coverage || app.simple || !app.tracker) {
			coverageLayer?.remove();
			coverageLayer = null;
			return;
		}
		if (coverageBusy) return;
		coverageBusy = true;
		try {
			const now = Date.now() / 1000, ids = new Set(app.tracked.map((n) => n.id));
			const pts = (await app.tracker.positionsBetween(now - 30 * 86400, now + 60)).filter((p: any) => ids.has(p.node));
			coverageRenderer ??= L.canvas({ padding: 0.3 });
			const renderer = coverageRenderer, layer = L.layerGroup();
			for (const c of buildCoverage(pts)) {
				const k = classify(c);
				L.rectangle([[c.lat, c.lon], [c.lat + c.dLat, c.lon + c.dLon]], { renderer, stroke: false, fillColor: COVERAGE_COLORS[k], fillOpacity: confidence(c) })
					.bindPopup(() => coveragePopup(c, k))
					.addTo(layer);
			}
			if (!map || !app.coverage || app.simple) return;
			coverageLayer?.remove();
			coverageLayer = layer.addTo(map);
		} finally {
			coverageBusy = false;
		}
	}

	function syncHistory() {
		if (!map) return;
		historyLayer.clearLayers();
		scrubMarker = null;
		const h = app.history;
		if (!h || !h.points.length) return;
		const n = app.nodes.find((x) => x.id === h.nodeId);
		const color = n?.color || '#3e63dd';
		const ll = h.points.map((p: any) => [p.lat, p.lon]);
		const line = trailLine(h.points);
		L.polyline(line, { color: '#fff', weight: 8, opacity: 0.9 }).addTo(historyLayer);
		L.polyline(line, { color, weight: 4 }).addTo(historyLayer);
		L.circleMarker(ll[0], { radius: 6, color: '#fff', weight: 2, fillColor: '#30a46c', fillOpacity: 1 }).bindTooltip(esc(t('Start'))).addTo(historyLayer);
		L.circleMarker(ll[ll.length - 1], { radius: 6, color: '#fff', weight: 2, fillColor: '#e5484d', fillOpacity: 1 }).bindTooltip(esc(t('End'))).addTo(historyLayer);
		scrubMarker = L.circleMarker(ll[0], { radius: 9, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1 }).addTo(historyLayer);
		if (h.keepView) scrubMarker.setLatLng(ll[untrack(() => app.historyIdx)] ?? ll[0]);
		else map.fitBounds(L.latLngBounds(ll).pad(0.2));
	}

	export function fitAll() {
		if (!map) return;
		const pts: any[] = app.mapNodes.filter((n) => n.tracked && n.lat != null).map((n) => [n.lat, n.lon]);
		for (const z of app.zones) pts.push([z.lat, z.lon]);
		if (!pts.length) for (const n of app.nodes) if (shown(n)) pts.push([n.lat, n.lon]);
		if (pts.length === 1) map.setView(pts[0], 16);
		else if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 17 });
	}

	const onFocus = (lat: number, lon: number, zoom?: number) => {
		if (!map) return;
		if (zoom) map.setView([lat, lon], Math.max(map.getZoom(), zoom), { animate: true });
		else map.panTo([lat, lon], { animate: true });
	};

	// Map controls carry text, so they are rebuilt when the language changes.
	let controls: any[] = [];
	function addControls() {
		for (const c of controls) c.remove();
		controls = [
			L.control.zoom({ position: 'bottomright', zoomInTitle: t('Zoom in'), zoomOutTitle: t('Zoom out') }),
			L.control.layers({ [t('Map')]: layers.Map, [t('Topo')]: layers.Topo, [t('Satellite')]: layers.Satellite }, undefined, { position: 'bottomright' })
		];
		for (const c of controls) c.addTo(map);
		const toggle = map.getContainer().querySelector('.leaflet-control-layers-toggle'); // Leaflet's own title is English
		toggle?.setAttribute('title', t('Map type'));
	}
	$effect(() => {
		i18n.lang;
		if (map) addControls();
		if (map) syncNodes();
	});

	onMount(async () => {
		L = (await import('leaflet')).default;
		if (destroyed || !el) return;
		map = L.map(el, { zoomControl: false, attributionControl: true }).setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom);
		layers = {
			// OpenStreetMap refuses requests that don't say which site they come from. 'origin' is the site's address only.
			Map: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'origin', attribution: '&copy; OpenStreetMap contributors' }),
			Topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '&copy; OpenStreetMap contributors, SRTM | &copy; OpenTopoMap' }),
			Satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
				maxZoom: 19, attribution: 'Imagery &copy; Esri'
			})
		};
		layers.Map.addTo(map);
		map.createPane('zoneNames').style.zIndex = '550'; // over the places, behind the trackers (600)
		addControls();
		zoneLayer = L.layerGroup().addTo(map);
		historyLayer = L.layerGroup().addTo(map);
		map.on('zoomend', placeLabels);
		map.on('dragstart', () => (app.followId = null));
		map.on('click', (e: any) => {
			if (app.addZoneMode) {
				app.addZoneMode = false;
				onAddZone(e.latlng.lat, e.latlng.lng);
			}
		});
		app.pointListeners.add(onPoint);
		app.focusListeners.add(onFocus);
		syncZones();
		syncNodes();
		loadTrails();
		ro = new ResizeObserver(() => map?.invalidateSize());
		ro.observe(el);
	});

	onDestroy(() => {
		destroyed = true;
		ro?.disconnect();
		app.pointListeners.delete(onPoint);
		app.focusListeners.delete(onFocus);
		if (map) map._animatingZoom = false; // or Leaflet finishes a zoom under way on the removed map, and fails
		map?.remove();
		map = null;
	});

	// re-render markers when nodes change, and every 5 s so the "fresh" pulse fades
	$effect(() => {
		app.mapNodes;
		Math.floor(app.now / 5);
		syncNodes();
	});
	$effect(() => {
		app.zones;
		app.tab;
		syncZones();
	});
	$effect(() => {
		app.trail;
		app.view;
		app.historyRev;
		app.zones; // drift inside a marked place isn't drawn
		app.trails;
		app.tracked.map((n) => n.id + n.color).join();
		loadTrails();
	});
	$effect(() => {
		Math.floor(app.now / 60);
		untrack(trimTrails);
	});
	$effect(() => {
		app.history;
		syncHistory();
	});
	$effect(() => {
		app.coverage;
		app.view;
		Math.floor(app.now / 120); // refresh every 2 minutes while shown, not on every position
		untrack(() => syncCoverage());
	});
	$effect(() => {
		const h = app.history;
		const p = h?.points[app.historyIdx];
		if (p && scrubMarker) scrubMarker.setLatLng([p.lat, p.lon]);
	});
	$effect(() => {
		if (el) el.style.cursor = app.addZoneMode ? 'crosshair' : '';
	});
</script>

<div bind:this={el} class="absolute inset-0 z-0"></div>
{#if app.coverage && !app.simple}
	<div class="bg-background/90 absolute top-[calc(3.25rem+env(safe-area-inset-top))] left-3 z-[500] flex items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-1.5 text-xs shadow-md flex-wrap max-w-[calc(100%-1.5rem)]">
		<span class="font-medium">{t('Coverage, last 30 days')}</span>
		{#each Object.entries(COVERAGE_LABELS) as [k, label]}
			<span class="flex items-center gap-1.5 whitespace-nowrap"><i class="inline-block size-3 rounded-sm" style="background:{COVERAGE_COLORS[k as CoverageClass]}"></i>{t(label)}</span>
		{/each}
		<span class="text-muted-foreground whitespace-nowrap">{t('Paler: few observations')}</span>
		<button class="text-muted-foreground hover:text-foreground -mr-1 p-1" aria-label={t('Hide coverage map')} onclick={() => app.setCoverage(false)}><X class="size-3.5" /></button>
	</div>
{/if}
