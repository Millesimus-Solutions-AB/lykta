/* The line drawn after a tracker, without the GPS drift. A tracker lying still indoors reports positions that wander some
 * 10 to 30 m, and joining them all fills the map with small lines that look like movement. Only the line is cleaned:
 * history, alerts and the marker keep using every position as it came. */
import { haversine } from "./tracker.js";

/** Movements shorter than this (m) aren't drawn. Someone walking covers it in under half a minute. */
export const STILL_M = 30;
/** A single position this close (m) that is followed by one back where it was is a GPS jump, not a trip. */
const JUMP_M = 75;
/** Inside a marked place up to this size (m, radius) the line rests: the place already says where they are. In a larger
 * one, like a park, it is drawn as usual. */
const SMALL_PLACE_M = 100;

/** The points worth drawing, in order (oldest first). zones: the family's marked places.
 * @param {any[]} points @param {any[]} zones @returns {any[]} */
export function steadyTrail(points, zones = []) {
  /** @param {any} a @param {any} b */
  const dist = (a, b) => haversine(a.lat, a.lon, b.lat, b.lon);
  const small = zones.filter((z) => z.radius <= SMALL_PLACE_M);
  /** Has the tracker stayed where it was? Same small place, or not far enough to tell from drift.
   * @param {any} a @param {any} b */
  const same = (a, b) => dist(a, b) < STILL_M || small.some((z) => dist(z, a) <= z.radius && dist(z, b) <= z.radius);
  /** @type {any[]} */
  const out = [];
  points.forEach((p, i) => {
    const last = out.at(-1), next = points[i + 1];
    if (last && (same(last, p) || (next && dist(last, p) < JUMP_M && same(last, next)))) return;
    out.push(p);
  });
  return out;
}
