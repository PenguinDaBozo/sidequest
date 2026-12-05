/**
 * Address eligibility guidance for SideQuest request locations.
 * MIT buildings may be publicly accessible only during posted hours. Restricted,
 * locked, private, construction, rooftop/dome, steam-tunnel and HVAC areas are
 * not valid task locations. Residence hall tasks must meet at the front desk or
 * lobby; delivery workers should not be sent past the desk without authorization.
 */
const RESTRICTED_LOCATION_TERMS = [
  /\bsteam tunnels?\b/i,
  /\bhvac\b/i,
  /\brooftops?\b/i,
  /\bdomes?\b/i,
  /\bconstruction sites?\b/i,
  /\blocked (?:office|lab|laboratory|room|building|area)\b/i,
  /\bprivate (?:area|building|residence)\b/i,
];

/** Public place names and aliases checked against MIT's campus map. The
 * selected geocoder feature supplies coordinates; room numbers are never
 * interpreted as coordinates or treated as verified room records. */
export const MIT_CAMPUS_LOCATIONS = [
  { buildingId: "7", name: "Rogers Building", aliases: ["Lobby 7"] },
  { buildingId: "10", name: "Maclaurin Buildings", aliases: ["Lobby 10"] },
  { buildingId: "32", name: "Ray and Maria Stata Center", aliases: ["Stata Center"] },
  { buildingId: "W16", name: "Kresge Auditorium", aliases: [] },
  { buildingId: "W20", name: "Stratton Student Center", aliases: ["Student Center"] },
  { buildingId: "W46", name: "New Vassar", aliases: ["New Vassar Residence Hall"] },
  { buildingId: "E14", name: "Media Lab", aliases: ["MIT Media Lab"] },
  { buildingId: "E28", name: "MIT Museum", aliases: ["MIT Museum and MIT Press Bookstore"] },
  { buildingId: "E38", name: "MIT Welcome Center", aliases: ["Welcome Center"] },
  { buildingId: "E51", name: "Tang Center", aliases: ["Wong Auditorium"] },
  { buildingId: "E52", name: "Samberg Center", aliases: [] },
] as const;

type CampusLocation = typeof MIT_CAMPUS_LOCATIONS[number];
export type MITBuildingQuery = { query: string; isBuilding: boolean; error: string | null; buildingId?: string; roomNumber?: string; location?: CampusLocation };

function normalizeCampusText(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

export function addressPolicyError(address: string, instructions = ""): string | null {
  const combined = address + " " + instructions;
  if (RESTRICTED_LOCATION_TERMS.some((term) => term.test(combined))) {
    return "Choose an accessible public address. Restricted or locked locations cannot be used.";
  }
  if (/\bresidence hall\b/i.test(combined) && !/\b(front desk|lobby|authorized entrance)\b/i.test(combined)) {
    return "For residence halls, meet at the lobby or front desk unless you have authorization to enter.";
  }
  return null;
}

export function resolveMITBuildingQuery(value: string): MITBuildingQuery {
  const input = value.trim();
  const normalized = normalizeCampusText(input);
  const namedAliases = MIT_CAMPUS_LOCATIONS.flatMap(location => [location.name, ...location.aliases, "building " + location.buildingId].map(name => ({ location, name: normalizeCampusText(name) })));
  const exactAlias = namedAliases.find(item => item.name === normalized);
  let alias = exactAlias?.location;
  let aliasRoom = "";
  if (!alias) {
    const roomSuffix = namedAliases.map(item => ({ ...item, suffix: normalized.startsWith(item.name + " ") ? normalized.slice(item.name.length).trim() : "" }))
      .find(item => item.suffix && /^(?:room|rm\.?|#|-)?\s*[A-Z]?\d+[A-Z]?(?:[ ./#-]\w+)*$/i.test(item.suffix));
    if (roomSuffix) {
      alias = roomSuffix.location;
      aliasRoom = roomSuffix.suffix.replace(/^(?:room|rm\.?|#|-)?\s*/i, "").trim();
    }
  }
  if (alias) return { query: alias.buildingId + ", " + alias.name + ", MIT, Cambridge, Massachusetts", isBuilding: true, error: null, buildingId: alias.buildingId, ...(aliasRoom ? { roomNumber: aliasRoom } : {}), location: alias };

  const idPattern = "(?:[A-Z]{1,2}\\d{1,3}[A-Z]?|\\d{1,3})";
  const roomPattern = "([A-Z]?\\d+[A-Z]?(?:[ ./#-]\\w+)*)";
  const match = input.match(new RegExp("^(?:MIT\\s+)?(?:(?:building|bldg\\.?)\\s*#?\\s*)?(?:lobby\\s+)?(" + idPattern + ")(?:\\s*[-,]?\\s*(?:(?:(?:room|rm\\.?)\\s*#?\\s*)?" + roomPattern + "))?$", "i"));
  if (!match) return { query: input, isBuilding: false, error: null };
  const buildingId = match[1].toUpperCase();
  const roomNumber = (match[2] ?? "").trim();
  const invalidNumber = /^\d+$/.test(buildingId) && (Number(buildingId) < 1 || Number(buildingId) > 76);
  if (invalidNumber) return { query: input, isBuilding: true, error: "Enter an MIT building number from 1 to 76, or a campus building code such as W20." };
  const location = MIT_CAMPUS_LOCATIONS.find(item => item.buildingId.toLocaleLowerCase("en-US") === buildingId.toLocaleLowerCase("en-US"));
  return {
    query: location ? buildingId + ", " + location.name + ", MIT, Cambridge, Massachusetts" : "MIT Building " + buildingId + ", Cambridge, Massachusetts",
    isBuilding: true,
    error: null,
    buildingId,
    roomNumber,
    ...(location ? { location } : {}),
  };
}

/** Only accept a building result that names the requested building or one of
 * the explicitly verified public aliases above. This keeps nearby street
 * addresses from masquerading as a numbered MIT building. */
export function isMatchingMITBuilding(name: string | undefined, query: string): boolean {
  if (!name) return false;
  const request = resolveMITBuildingQuery(query);
  if (!request.isBuilding || !request.buildingId) return false;
  const normalizedName = normalizeCampusText(name.replace(/^MIT\s+/i, ""));
  const candidates = [request.buildingId, `Building ${request.buildingId}`, `Bldg ${request.buildingId}`, request.location?.name, ...(request.location?.aliases ?? [])].filter((item): item is string => Boolean(item));
  return candidates.some(candidate => {
    const normalizedCandidate = normalizeCampusText(candidate);
    return normalizedName === normalizedCandidate || normalizedName.startsWith(normalizedCandidate + " ");
  });
}

export function isWithinMITCampus(lat: number, lng: number): boolean {
  return lat >= 42.35 && lat <= 42.38 && lng >= -71.13 && lng <= -71.08;
}
