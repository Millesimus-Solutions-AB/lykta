// @ts-nocheck
/* Usual trips: learned from the position history on this device, never sent anywhere.
 *
 * A trip is "left place A, arrived at place B": derived from stored positions with the same place logic the live map
 * uses, so every device that has the same history (see sync.js) derives the same trips. They are kept in IndexedDB
 * next to the history and used to guess where a tracker is going and how long that usually takes.
 */

const EARTH_R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
export function haversine(lat1, lon1, lat2, lon2) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

const MIN_TRIP_S = 60;          // shorter: GPS wandering across two neighbouring places
const MAX_TRIP_S = 3 * 3600;    // longer: not one trip (a day out, or a gap in reception)
const MAX_GAP_S = 45 * 60;      // no position for this long while away: we don't know what happened in between
const PATH_POINTS = 40;         // route kept per trip, enough to measure progress along it

/** Thin a route to at most `max` points, always keeping the first and last. */
function thin(points, max = PATH_POINTS) {
  if (points.length <= max) return points;
  const out = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round((i * (points.length - 1)) / (max - 1))]);
  return out;
}

function pathLength(path) {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += haversine(path[i - 1][0], path[i - 1][1], path[i][0], path[i][1]);
  return s;
}

/** Trips in one tracker's positions (sorted by time). Same hysteresis as Tracker.zoneUpdate. */
export function deriveTrips(node, positions, zones) {
  const trips = [];
  let cur = null, from = null, start = null, path = [], prevT = null;
  for (const p of positions) {
    if (start != null && prevT != null && p.t - prevT > MAX_GAP_S) { from = null; start = null; path = []; }
    prevT = p.t;
    if (cur) {
      const d = haversine(cur.lat, cur.lon, p.lat, p.lon);
      if (d <= cur.radius + Math.max(15, 0.15 * cur.radius)) continue;
      from = cur; start = p.t; path = []; cur = null;
    }
    let inside = null, best = Infinity;
    for (const z of zones) {
      const d = haversine(z.lat, z.lon, p.lat, p.lon);
      if (d <= z.radius && d < best) { best = d; inside = z; }
    }
    if (inside) {
      if (from && from.id !== inside.id && start != null) {
        const dur = p.t - start;
        if (dur >= MIN_TRIP_S && dur <= MAX_TRIP_S) {
          const route = thin([...path, [p.lat, p.lon]].map(([a, b]) => [+a.toFixed(5), +b.toFixed(5)]));
          trips.push({ node, from: from.id, to: inside.id, start, end: p.t, dur, path: route, len: Math.round(pathLength(route)) });
        }
      }
      cur = inside; from = null; start = null; path = [];
    } else if (start != null) path.push([p.lat, p.lon]);
  }
  return trips;
}

// ---- prediction
const minuteOfDay = (t) => { const d = new Date(t * 1000); return d.getHours() * 60 + d.getMinutes(); };
const isWeekend = (t) => { const w = new Date(t * 1000).getDay(); return w === 0 || w === 6; };

/** How much a past trip says about a trip that started at `t`: same time of day, same kind of day, recent. */
function similarity(trip, t) {
  const dm = Math.abs(minuteOfDay(trip.start) - minuteOfDay(t));
  const diff = Math.min(dm, 1440 - dm);
  const time = diff <= 90 ? 1 : diff <= 180 ? 0.4 : 0.1;
  const day = isWeekend(trip.start) === isWeekend(t) ? 1 : 0.3;
  const ageDays = Math.max(0, (t - trip.start) / 86400);
  return { w: time * day * 0.5 ** (ageDays / 60), close: diff <= 90 && day === 1 };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Where trips from place `fromId`, started at `t`, usually go. Returns the likeliest destination, or null when the
 * history doesn't point clearly at one: at least 2 similar trips (same time of day ±90 min, weekday/weekend) with
 * at least half the weight, or at least 3 trips from here that nearly all (80 %) went to the same place.
 */
export function usualDestination(trips, fromId, t) {
  const by = new Map();
  let total = 0, all = 0;
  for (const tr of trips) {
    if (tr.from !== fromId || tr.start >= t) continue;
    const { w, close } = similarity(tr, t);
    const e = by.get(tr.to) || { to: tr.to, weight: 0, close: 0, count: 0 };
    e.weight += w; e.count++; if (close) e.close++;
    by.set(tr.to, e);
    total += w; all++;
  }
  const best = [...by.values()].sort((a, b) => b.weight - a.weight)[0];
  if (!best || !total) return null;
  const share = best.weight / total;
  if ((best.close >= 2 && share >= 0.5) || (all >= 3 && share >= 0.8)) return { ...best, share };
  return null;
}

/** Usual duration of trips from → to around time `t`, and a typical route. Null with fewer than 2 such trips. */
export function usualTrip(trips, fromId, toId, t) {
  const same = trips.filter((x) => x.from === fromId && x.to === toId && x.start < t);
  if (same.length < 2) return null;
  // The most relevant trips: similar time of day and recent first.
  const ranked = same.map((x) => [similarity(x, t).w, x]).sort((a, b) => b[0] - a[0]).slice(0, 10).map(([, x]) => x);
  const dur = median(ranked.map((x) => x.dur));
  const typical = ranked.reduce((a, b) => (Math.abs(b.dur - dur) < Math.abs(a.dur - dur) ? b : a));
  return { dur, count: same.length, path: typical.path, len: typical.len };
}

/** Where on a route a position is: fraction of the route's length behind it, and how far off the route it is. */
export function progressAlong(path, lat, lon) {
  if (!path || path.length < 2) return null;
  const kx = Math.cos(rad(lat)) * 111320, ky = 110540; // local flat projection, metres
  const P = path.map(([a, b]) => [(b - lon) * kx, (a - lat) * ky]);
  let done = 0, total = 0, best = { d: Infinity, at: 0 };
  for (let i = 1; i < P.length; i++) {
    const [x1, y1] = P[i - 1], [x2, y2] = P[i];
    const L = Math.hypot(x2 - x1, y2 - y1);
    const f = L ? Math.max(0, Math.min(1, -(x1 * (x2 - x1) + y1 * (y2 - y1)) / (L * L))) : 0;
    const d = Math.hypot(x1 + f * (x2 - x1), y1 + f * (y2 - y1));
    if (d < best.d) best = { d, at: total + f * L };
    total += L;
  }
  done = best.at;
  return { fraction: total ? done / total : 0, offRoute: best.d, length: total };
}
