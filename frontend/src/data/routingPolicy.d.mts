export type RoutingBand = "automatic" | "explicit" | "outside" | "unavailable";
export type RoutingConfig = { autoRouteKm: number; localAreaKm: number; hysteresisKm: number };
export function isValidCoordinate(point: unknown): point is [number, number];
export function haversineDistanceKm(from: unknown, to: unknown): number | null;
export function classifyRoutingDistance(distanceKm: number | null, previousBand: RoutingBand | null, config: RoutingConfig): RoutingBand;
