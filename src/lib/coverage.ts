// Measured coverage: where the family's trackers have been heard, and where they probably were not.
//
// Heard: every stored position carries the SNR the receiving radio measured, so each 50 m square gets a count and
// the signal margin (dB above what the radio can still decode).
// Not heard: trackers send a position every 30–60 s while moving (smart position, see mesh/radio.js; the battery
// profile sends less often) and at least every few minutes when still. Each tracker's own rhythm is measured from
// its history. A longer silence means packets were lost, so the squares along that stretch
// (a straight line between the two positions either side of the gap) get the packets that should have arrived.
import { haversine } from '#lib/mesh/tracker.js';

/** SNR below which Long Fast (SF11) can no longer decode a packet. */
export const SNR_LIMIT = -17.5;
const SIZE = 50; // metres
const MAX_GAP = 3600; // longer silences: switched off or away, not a coverage gap
const MOVE_INTERVAL = 30; // fastest smart-position interval Lykta configures
const STILL_INTERVAL = 120; // shortest interval when standing still

export type CoverageCell = {
	lat: number; lon: number; // south-west corner
	dLat: number; dLon: number;
	heard: number;
	missed: number;
	margins: number[]; // dB above SNR_LIMIT, for heard packets with a known SNR
	relayed: number; // heard through another node (hops > 0)
	last: number; // last time heard (s)
};
export type CoverageClass = 'good' | 'ok' | 'weak' | 'lost';
export type Point = { node: string; t: number; lat: number; lon: number; snr?: number | null; hops?: number | null };

export function buildCoverage(points: Point[]): CoverageCell[] {
	if (!points.length) return [];
	const lat0 = points[0].lat;
	const dLat = SIZE / 111320, dLon = SIZE / (111320 * Math.cos((lat0 * Math.PI) / 180));
	const cells = new Map<string, CoverageCell>();
	const cell = (lat: number, lon: number) => {
		const i = Math.floor(lat / dLat), j = Math.floor(lon / dLon), k = `${i}:${j}`;
		let c = cells.get(k);
		if (!c) cells.set(k, (c = { lat: i * dLat, lon: j * dLon, dLat, dLon, heard: 0, missed: 0, margins: [], relayed: 0, last: 0 }));
		return c;
	};
	const byNode = new Map<string, Point[]>();
	for (const p of points) {
		if (p.lat == null || p.lon == null) continue;
		const c = cell(p.lat, p.lon);
		c.heard++;
		c.last = Math.max(c.last, p.t);
		if (p.snr != null) c.margins.push(p.snr - SNR_LIMIT);
		if (p.hops) c.relayed++;
		let a = byNode.get(p.node);
		if (!a) byNode.set(p.node, (a = []));
		a.push(p);
	}
	for (const pts of byNode.values()) {
		pts.sort((a, b) => a.t - b.t);
		// This tracker's usual interval while moving: the median of steps between moving positions (up to 15 min, so a
		// long-life tracker's ~5 min steps count as normal, not as missed packets).
		const steps: number[] = [];
		for (let i = 1; i < pts.length; i++) {
			const dt = pts[i].t - pts[i - 1].t;
			if (dt > 0 && dt < 900 && haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) > 20) steps.push(dt);
		}
		const usual = Math.max(MOVE_INTERVAL, median(steps) ?? MOVE_INTERVAL);
		for (let i = 1; i < pts.length; i++) {
			const a = pts[i - 1], b = pts[i], dt = b.t - a.t;
			if (dt > MAX_GAP) continue;
			const d = haversine(a.lat, a.lon, b.lat, b.lon);
			const moving = d > 60;
			const expected = moving ? Math.min(Math.max(STILL_INTERVAL, usual), Math.max(usual, 25 / Math.max(d / dt, 0.2))) : Math.max(STILL_INTERVAL, usual);
			if (dt < expected * 2.5) continue;
			const missing = Math.round(dt / expected) - 1;
			if (!moving) { cell(a.lat, a.lon).missed += missing; continue; }
			for (let k = 1; k <= missing; k++) {
				const f = k / (missing + 1);
				cell(a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f).missed++;
			}
		}
	}
	return [...cells.values()];
}

export const median = (xs: number[]) => {
	if (!xs.length) return null;
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
};
/** Share of expected packets that arrived (heard ones can outnumber expected ones, e.g. when standing still). */
export const reliability = (c: CoverageCell) => c.heard / (c.heard + c.missed);

export function classify(c: CoverageCell): CoverageClass {
	if (!c.heard) return 'lost';
	const r = reliability(c), m = median(c.margins);
	if (r >= 0.9 && (m == null || m >= 10)) return 'good';
	if (r >= 0.6 && (m == null || m >= 3)) return 'ok';
	return 'weak';
}
/** Observations in a square (positions heard or missed). One or two passes say little: signals swing ±8 dB. */
export const samples = (c: CoverageCell) => c.heard + c.missed;
export const FEW_SAMPLES = 5;
/** Fill opacity: faint for a single observation, full from 10. */
export const confidence = (c: CoverageCell) => 0.12 + 0.43 * Math.min(1, (samples(c) - 1) / 9);
export const COVERAGE_COLORS: Record<CoverageClass, string> = { good: '#12a594', ok: '#e2b203', weak: '#f76b15', lost: '#e5484d' };
