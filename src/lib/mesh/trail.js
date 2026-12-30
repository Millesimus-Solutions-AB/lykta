/* The line drawn after a tracker, without the GPS drift. A tracker lying still indoors reports positions that wander some
 * 10 to 30 m, and joining them all fills the map with small lines that look like movement. Only the line is cleaned:
 * history, alerts and the marker keep using every position as it came. */
import { haversine } from "./geo.js";

/** Movements shorter than this (m) aren't drawn. Someone walking covers it in under half a minute. */
const STILL_M = 30;
/** A single position this close (m) that is followed by one back where it was is a GPS jump, not a trip. */
const JUMP_M = 75;
/** At home, and in other marked places up to this size (m, radius), the line rests: the place already says where they are. */
const SMALL_PLACE_M = 100;
/** In a larger place, like a park, only movements longer than this (m) are drawn. Indoors, the GPS can be 75 m off. */
const STILL_IN_PLACE_M = 100;

/** The points worth drawing, in order (oldest first). zones: the family's marked places.
 * @param {any[]} points @param {any[]} zones @returns {any[]} */
export function steadyTrail(points, zones = []) {
  /** @param {any} a @param {any} b */
  const dist = (a, b) => haversine(a.lat, a.lon, b.lat, b.lon);
  /** The marked places that both positions are in. @param {any} a @param {any} b */
  const sharedPlaces = (a, b) => zones.filter((z) => dist(z, a) <= z.radius && dist(z, b) <= z.radius);
  /** The place where the line rests between these two, if any. @param {any} a @param {any} b */
  const restingPlace = (a, b) => sharedPlaces(a, b).find((z) => z.kind === "home" || z.radius <= SMALL_PLACE_M);
  /** Not far enough to tell from drift, which can be larger inside a place. @param {any} a @param {any} b */
  const still = (a, b) => dist(a, b) < STILL_M || (dist(a, b) < STILL_IN_PLACE_M && sharedPlaces(a, b).length > 0);
  /** @param {any} a @param {any} b */
  const same = (a, b) => still(a, b) || !!restingPlace(a, b);

  /** @type {any[]} */
  const out = [];
  points.forEach((p, i) => {
    const last = out.at(-1), next = points[i + 1];
    if (!last) return void out.push(p);
    const place = restingPlace(last, p);
    if (place) {
      // One point stands for the whole visit: the one nearest the middle, so that the line doesn't stop at the edge.
      if (dist(place, p) < dist(place, last)) out[out.length - 1] = p;
      return;
    }
    const jumpedAndBack = next && dist(last, p) < JUMP_M && same(last, next);
    if (!still(last, p) && !jumpedAndBack) out.push(p);
  });
  return out;
}
