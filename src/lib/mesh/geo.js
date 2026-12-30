// @ts-nocheck
/* Distances and directions between two positions. */

const EARTH_RADIUS_M = 6371008.8;
const radians = (degrees) => (degrees * Math.PI) / 180;

/** The distance in metres along the ground (the haversine formula). */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = radians(lat2 - lat1), dLon = radians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The compass direction from the first position to the second, in degrees (0 = north, 90 = east). */
export function bearing(lat1, lon1, lat2, lon2) {
  const from = radians(lat1), to = radians(lat2), dLon = radians(lon2 - lon1);
  const x = Math.sin(dLon) * Math.cos(to);
  const y = Math.cos(from) * Math.sin(to) - Math.sin(from) * Math.cos(to) * Math.cos(dLon);
  return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
}
