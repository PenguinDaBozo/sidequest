const EARTH_RADIUS_KM = 6371.0088;
const DISTANCE_EPSILON_KM = 1e-5;

export function isValidCoordinate(point) {
  return Array.isArray(point) && point.length === 2
    && Number.isFinite(point[0]) && point[0] >= -90 && point[0] <= 90
    && Number.isFinite(point[1]) && point[1] >= -180 && point[1] <= 180;
}

export function haversineDistanceKm(from, to) {
  if (!isValidCoordinate(from) || !isValidCoordinate(to)) return null;
  const toRadians = degrees => degrees * Math.PI / 180;
  const deltaLat = toRadians(to[0] - from[0]);
  const deltaLng = toRadians(to[1] - from[1]);
  const lat1 = toRadians(from[0]);
  const lat2 = toRadians(to[0]);
  const a = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function classifyRoutingDistance(distanceKm, previousBand, config) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return "unavailable";
  const autoKm = config.autoRouteKm;
  const localKm = config.localAreaKm;
  const bufferKm = config.hysteresisKm;
  if (!(autoKm > 0) || !(localKm > autoKm) || !(bufferKm >= 0)) return "unavailable";
  if (previousBand === "automatic" && distanceKm <= autoKm + bufferKm + DISTANCE_EPSILON_KM) return "automatic";
  if (previousBand === "outside" && distanceKm >= localKm - bufferKm - DISTANCE_EPSILON_KM) return "outside";
  if (previousBand === "explicit" && distanceKm >= autoKm - bufferKm - DISTANCE_EPSILON_KM && distanceKm <= localKm + bufferKm + DISTANCE_EPSILON_KM) return "explicit";
  if (distanceKm <= autoKm + DISTANCE_EPSILON_KM) return "automatic";
  if (distanceKm <= localKm + DISTANCE_EPSILON_KM) return "explicit";
  return "outside";
}
