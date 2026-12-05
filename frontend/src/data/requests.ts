import L from "leaflet";
export type DeliveryStage = "accepted" | "heading_to_pickup" | "arrived_at_pickup" | "picked_up" | "heading_to_dropoff" | "delivered";
export type DeliveryFields = {
  deliveryStage?: DeliveryStage;
  deliveryVersion?: number;
  deliveryMilestones?: Partial<Record<DeliveryStage, string>>;
  deliveryUndoUntil?: string | null;
  deliveryCorrection?: { state: "pending" | "approved" | "declined"; reason: string } | null;
  deliveryPreview?: { area: string; minMeters: number; maxMeters: number } | null;
  pickupRadiusMeters?: number;
};

export function deliveryFields(quest: DeliveryFields): DeliveryFields {
  const { deliveryStage, deliveryVersion, deliveryMilestones, deliveryUndoUntil, deliveryCorrection, deliveryPreview, pickupRadiusMeters } = quest;
  return { deliveryStage, deliveryVersion, deliveryMilestones, deliveryUndoUntil, deliveryCorrection, deliveryPreview, pickupRadiusMeters };
}

export type Request = DeliveryFields & {
  id: string | number;
  category: string;
  title: string;
  location: string;
  reward: string;
  rewardCents?: number;
  distance: string;
  description: string;
  posted: string;
  lat: number | null;
  lng: number | null;
  poster: string;
  start?: string | null;
  end?: string | null;
  pickup?: string | null;
  dropoff?: string | null;
  pickupLocation?: QuestAddress | null;
  dropoffLocation?: QuestAddress | null;
  createdAt?: string | null;
  expiresAt?: string | null;
  expired?: boolean;
  rating?: number | null;
  requesterRating?: number | null;
  requesterReviewCount?: number;
  imageUrl?: string | null;
  status?: "open" | "in_progress" | "pending_review" | "awaiting_payment" | "payment_sent" | "completed" | "disputed" | "cancelled" | "expired";
  expirationGraceUntil?: string | null;
  lastCancellation?: { role?: string; reason?: string; previousAcceptor?: string | null; at?: string | null } | null;
  questStage?: number;
  helper?: string | null;
  helperLocation?: { lat: number; lng: number; accuracy?: number | null; heading?: number | null; speed?: number | null; updatedAt: string } | null;
  helperLocationFresh?: boolean;
  locationSharingEnabled?: boolean;
  requester?: string | null;
  paymentMethod?: string | null;
  acceptedAt?: string | null;
  agreementSnapshot?: {
    title?: string;
    description?: string;
    category?: string;
    rewardCents?: number;
    pickup?: string;
    dropoff?: string;
    acceptedAt?: string;
    paymentMethod?: string | null;
    paymentInstructions?: string;
  };
  completionSubmission?: { description: string; evidence?: string; submittedAt: string };
  completionReceipt?: { evidence?: string; imageUrl?: string; submittedAt: string };
  requesterApprovedAt?: string | null;
  paymentSentAt?: string | null;
  paymentConfirmedAt?: string | null;
  paymentPreferenceUpdatedAt?: string | null;
  progressHistory?: { stage?: string; to?: string; at: string }[];
  statusHistory?: { from?: string | null; to: string; by?: string; at: string }[];
  reviews?: { questId: string; role: string; ratings: Record<string, number>; text: string; createdAt: string }[];
};

export type QuestAddress = { formattedAddress: string; lat: number; lng: number; provider?: string; providerPlaceId?: string; buildingName?: string; buildingId?: string; locationType?: "mit_building" | "campus_location" | "street_address"; displayLabel?: string; streetAddress?: string; roomNumber?: string; roomNumberSource?: "user_provided"; additionalInstructions?: string };

export const mapRequests: Request[] = [
  {
    id: 1,
    category: "Moving",
    title: "Help move a sofa upstairs",
    location: "450 Massachusetts Ave, Cambridge",
    reward: "85.00",
    distance: "0.4 mi",
    description:
      "I need one person to help carry a three-seat sofa from the lobby to my third-floor apartment. It should take about an hour, and I’ll be there to help.",
    posted: "18 min ago",
    lat: 42.35972,
    lng: -71.09416,
    poster: "Maya",
  },
  {
    id: 2,
    category: "Delivery",
    title: "Pick up a desk from IKEA",
    location: "Kendall Square, Cambridge",
    reward: "55.00",
    distance: "1.1 mi",
    description:
      "Pick up a flat-packed desk and deliver it to my apartment. It should fit in a standard SUV or larger vehicle.",
    posted: "32 min ago",
    lat: 42.36234,
    lng: -71.08618,
    poster: "Theo",
  },
  {
    id: 3,
    category: "Home Help",
    title: "Mount two living room shelves",
    location: "Cambridgeport, Cambridge",
    reward: "70.00",
    distance: "0.8 mi",
    description:
      "Looking for someone with tools and experience to securely mount two floating shelves on a drywall surface.",
    posted: "1 hr ago",
    lat: 42.35491,
    lng: -71.10432,
    poster: "Priya",
  },
  {
    id: 4,
    category: "Academic",
    title: "Review my calculus problem set",
    location: "77 Massachusetts Ave, Cambridge",
    reward: "32.00",
    distance: "0.2 mi",
    description:
      "I’d love a second set of eyes on my calculus problem set before tomorrow. Looking for help checking my work, not doing it for me.",
    posted: "12 min ago",
    lat: 42.36011,
    lng: -71.09212,
    poster: "Noah",
  },
  {
    id: 5,
    category: "Tech",
    title: "Set up a new Wi-Fi router",
    location: "Central Square, Cambridge",
    reward: "40.00",
    distance: "1.3 mi",
    description:
      "Help connect and configure a new Wi-Fi router in my apartment, including reconnecting three existing devices.",
    posted: "47 min ago",
    lat: 42.36502,
    lng: -71.10388,
    poster: "Lena",
  },
];

export const categories = ["All", "Delivery", "Moving", "Home Help", "Tech", "Academic"];
export const CAMBRIDGE_CENTER: L.LatLngTuple = [42.3604, -71.0942];

export const MAP_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
export const MAP_TILE_OPTIONS = { attribution: "Tiles &copy; Esri", maxZoom: 19 };
export function attachThemeAwareMapTiles(map: L.Map) {
  let layer: L.TileLayer | null = null;
  let activeTheme = "";
  const updateLayer = () => {
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    if (theme === activeTheme) return;
    layer?.remove();
    // Keep the reliable live street tiles in every palette. Darken the rendered
    // tiles with CSS instead of swapping to a basemap service that may be unavailable.
    layer = L.tileLayer(MAP_TILE_URL, MAP_TILE_OPTIONS).addTo(map);
    const tiles = layer.getContainer();
    if (tiles) tiles.classList.toggle("leaflet-theme-dark-tiles", theme === "dark");
    activeTheme = theme;
  };
  const observer = new MutationObserver(updateLayer);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  updateLayer();
  return () => {
    observer.disconnect();
    layer?.remove();
    layer = null;
  };
}
