import rawCampusLocations from "./mitCampusMapLocations.json";
import type { GeocodedAddress } from "../components/AddressLookup";
import { isWithinMITCampus } from "./addressPolicy";

type Point = [longitude: number, latitude: number];
type PolygonCoordinates = Point[][];
type MultiPolygonCoordinates = Point[][][];
type CampusBuilding = [
  facility: string,
  name: string,
  address: string,
  latitude: number,
  longitude: number,
  geometryType: "Polygon" | "MultiPolygon",
  coordinates: PolygonCoordinates | MultiPolygonCoordinates,
];
type CampusPlace = [id: string, name: string, type: string, latitude: number, longitude: number];
type CampusLocationData = { buildings: CampusBuilding[]; places: CampusPlace[] };

// MIT Facilities GIS snapshot (2026-12-09), layers MIT_BUILDINGS and MIT_SITE_POI:
// https://maps.mit.edu/pub/rest/services/fisgis/admin_base/MapServer
// Kept local so map taps resolve synchronously without a network geocoder.
const campusLocations = rawCampusLocations as unknown as CampusLocationData;
const campusBuildings = campusLocations.buildings;
const campusPlaces = campusLocations.places;

function titleCase(value: string): string {
  return value.toLocaleLowerCase("en-US")
    .replace(/\b([a-z])/g, letter => letter.toLocaleUpperCase("en-US"))
    .replace(/\b(And|Of|The|At|For)\b/g, word => word.toLocaleLowerCase("en-US"))
    .replace(/\bMit\b/g, "MIT");
}

function ringContains(latitude: number, longitude: number, ring: Point[]): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [currentLongitude, currentLatitude] = ring[index];
    const [previousLongitude, previousLatitude] = ring[previous];
    const crossesLatitude = (currentLatitude > latitude) !== (previousLatitude > latitude);
    if (crossesLatitude && longitude < (previousLongitude - currentLongitude) * (latitude - currentLatitude) / (previousLatitude - currentLatitude) + currentLongitude) {
      inside = !inside;
    }
  }
  return inside;
}

function polygonContains(latitude: number, longitude: number, rings: PolygonCoordinates): boolean {
  return Boolean(rings[0] && ringContains(latitude, longitude, rings[0]))
    && !rings.slice(1).some(hole => ringContains(latitude, longitude, hole));
}

function buildingContains(latitude: number, longitude: number, building: CampusBuilding): boolean {
  const [, , , , , geometryType, coordinates] = building;
  if (geometryType === "Polygon") return polygonContains(latitude, longitude, coordinates as PolygonCoordinates);
  return (coordinates as MultiPolygonCoordinates).some(polygon => polygonContains(latitude, longitude, polygon));
}

function distanceMeters(latitude: number, longitude: number, targetLatitude: number, targetLongitude: number): number {
  const meanLatitude = (latitude + targetLatitude) / 2 * Math.PI / 180;
  const north = (latitude - targetLatitude) * 111_320;
  const east = (longitude - targetLongitude) * 111_320 * Math.cos(meanLatitude);
  return Math.hypot(north, east);
}

function coordinatesLabel(latitude: number, longitude: number): string {
  return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
}

function buildingAddress(latitude: number, longitude: number, building: CampusBuilding, exact: boolean): GeocodedAddress {
  const [facility, rawName, rawAddress] = building;
  const name = titleCase(rawName);
  const streetAddress = titleCase(rawAddress);
  const buildingLabel = `Building ${facility} · ${name}`;
  const displayLabel = exact ? buildingLabel : `Near ${buildingLabel}`;
  return {
    address: [buildingLabel, streetAddress, "MIT, Cambridge, MA"].filter(Boolean).join(", "),
    lat: latitude,
    lng: longitude,
    provider: "mit-campus-cache",
    providerPlaceId: `building:${facility}`,
    buildingName: name,
    ...(exact ? { buildingId: facility } : {}),
    locationType: exact ? "mit_building" : "campus_location",
    displayLabel,
    title: displayLabel,
    subtitle: streetAddress || "MIT campus",
    ...(streetAddress ? { streetAddress } : {}),
  };
}

function namedPlaceAddress(latitude: number, longitude: number, place: CampusPlace): GeocodedAddress {
  const [id, name, type] = place;
  return {
    address: `${name}, MIT, Cambridge, MA`,
    lat: latitude,
    lng: longitude,
    provider: "mit-campus-cache",
    providerPlaceId: `place:${id || name}`,
    locationType: "campus_location",
    displayLabel: name,
    title: name,
    subtitle: type ? `${type} · MIT campus` : "MIT campus",
  };
}

/** Resolves a map tap against the bundled MIT building and named-place cache. */
export function lookupMITMapLocation(latitude: number, longitude: number): GeocodedAddress {
  const containingBuilding = campusBuildings.find(building => buildingContains(latitude, longitude, building));
  if (containingBuilding) return buildingAddress(latitude, longitude, containingBuilding, true);

  let nearest: { distance: number; address: GeocodedAddress } | null = null;
  for (const building of campusBuildings) {
    const [, , , buildingLatitude, buildingLongitude] = building;
    const distance = distanceMeters(latitude, longitude, buildingLatitude, buildingLongitude);
    if (!nearest || distance < nearest.distance) {
      nearest = { distance, address: buildingAddress(latitude, longitude, building, false) };
    }
  }
  for (const place of campusPlaces) {
    const [, , , placeLatitude, placeLongitude] = place;
    const distance = distanceMeters(latitude, longitude, placeLatitude, placeLongitude);
    if (!nearest || distance < nearest.distance) {
      nearest = { distance, address: namedPlaceAddress(latitude, longitude, place) };
    }
  }
  if (nearest && nearest.distance <= 125) return nearest.address;

  const coordinate = coordinatesLabel(latitude, longitude);
  const withinCampus = isWithinMITCampus(latitude, longitude);
  const label = withinCampus ? "MIT campus point" : "Map point";
  return {
    address: `${label} (${coordinate})`,
    lat: latitude,
    lng: longitude,
    provider: "mit-campus-cache",
    providerPlaceId: "point",
    locationType: withinCampus ? "campus_location" : "street_address",
    displayLabel: label,
    title: label,
    subtitle: coordinate,
  };
}
