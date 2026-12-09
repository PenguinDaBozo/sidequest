import { apiFetch } from "../api";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, FormEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";


import L from "leaflet";


import Icon from "../components/Icon";
import useDismissible from "../hooks/useDismissible";
import Avatar from "../components/Avatar";
import DeliveryProgress, { deliveryPreviewText, deliveryStages } from "../components/DeliveryProgress";




import { attachThemeAwareMapTiles } from "../data/requests";


import type { Request } from "../data/requests";
import { uploadImage } from "../data/imageUpload";
import { classifyRoutingDistance, haversineDistanceKm, type RoutingBand } from "../data/routingPolicy.mjs";


type TransportMode = "foot" | "driving" | "cycling";
type NavigationPreferences = { preferredTravelMode: TransportMode; distanceUnit: "miles" | "kilometers"; followLocation: boolean; showGpsAccuracy: boolean; showRouteOverview: boolean };
type PickupFix = { lat: number; lng: number; accuracy: number; heading: number | null; speed: number | null; at: number };
type RouteGeometry = { points: L.LatLngTuple[]; distanceMeters: number; durationSeconds: number };

const configuredAutoRouteKm = Number(import.meta.env.VITE_AUTO_ROUTE_MAX_KM ?? 2);
const configuredLocalAreaKm = Number(import.meta.env.VITE_LOCAL_DELIVERY_MAX_KM ?? 80.4672);
const configuredDistanceBufferKm = Number(import.meta.env.VITE_ROUTE_DISTANCE_BUFFER_KM ?? 0.1);
const configuredWalkDeviationMeters = Number(import.meta.env.VITE_WALK_REROUTE_DEVIATION_METERS ?? 40);
const configuredCycleDeviationMeters = Number(import.meta.env.VITE_CYCLE_REROUTE_DEVIATION_METERS ?? 50);
const configuredDriveDeviationMeters = Number(import.meta.env.VITE_DRIVE_REROUTE_DEVIATION_METERS ?? 85);
const ROUTING_CONFIG = {
  autoRouteKm: Number.isFinite(configuredAutoRouteKm) && configuredAutoRouteKm > 0 ? configuredAutoRouteKm : 2,
  localAreaKm: Number.isFinite(configuredLocalAreaKm) && configuredLocalAreaKm > configuredAutoRouteKm ? configuredLocalAreaKm : 80.4672,
  hysteresisKm: Number.isFinite(configuredDistanceBufferKm) && configuredDistanceBufferKm >= 0 ? configuredDistanceBufferKm : 0.1,
};


const transportModes: { id: TransportMode; label: string; icon: "walk" | "car" | "bike" }[] = [


  { id: "foot", label: "Walking", icon: "walk" },


  { id: "cycling", label: "Cycling", icon: "bike" },


  { id: "driving", label: "Driving", icon: "car" },


];

function isValidLocation(value: unknown): value is L.LatLngTuple {
  return Array.isArray(value) && value.length === 2
    && typeof value[0] === "number" && Number.isFinite(value[0]) && value[0] >= -90 && value[0] <= 90
    && typeof value[1] === "number" && Number.isFinite(value[1]) && value[1] >= -180 && value[1] <= 180;
}

function formatRouteDuration(totalMinutes: number) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours ? `${hours} hr${hours === 1 ? "" : "s"} ${minutes} min` : `${minutes} min`;
}

function formatDistance(miles: number, unit: NavigationPreferences["distanceUnit"]) {
  const value = unit === "kilometers" ? Math.round(miles * 1.609344 * 10) / 10 : miles;
  return `${value} ${unit === "kilometers" ? "km" : "mi"}`;
}

function retryAfterMilliseconds(value: string | null) {
  if (!value) return 1000;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(1000, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(1000, date - Date.now()) : 1000;
}

function routeProgress(position: L.LatLngTuple, points: L.LatLngTuple[], routeMeters: number) {
  if (points.length < 2 || !Number.isFinite(routeMeters) || routeMeters <= 0) return null;
  const [lat, lng] = position;
  const metersPerDegree = 111_320;
  const longitudeScale = metersPerDegree * Math.cos(lat * Math.PI / 180);
  let totalGeometryMeters = 0;
  let travelledGeometryMeters = 0;
  let closestDistanceMeters = Infinity;
  let closestAlongMeters = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const ax = (a[1] - lng) * longitudeScale;
    const ay = (a[0] - lat) * metersPerDegree;
    const bx = (b[1] - lng) * longitudeScale;
    const by = (b[0] - lat) * metersPerDegree;
    const vx = bx - ax;
    const vy = by - ay;
    const segmentMeters = Math.hypot(vx, vy);
    if (!Number.isFinite(segmentMeters)) continue;
    const lengthSquared = vx * vx + vy * vy;
    const fraction = lengthSquared ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / lengthSquared)) : 0;
    const distanceMeters = Math.hypot(ax + vx * fraction, ay + vy * fraction);
    if (distanceMeters < closestDistanceMeters) {
      closestDistanceMeters = distanceMeters;
      closestAlongMeters = travelledGeometryMeters + segmentMeters * fraction;
    }
    travelledGeometryMeters += segmentMeters;
    totalGeometryMeters += segmentMeters;
  }
  if (!Number.isFinite(closestDistanceMeters) || totalGeometryMeters <= 0) return null;
  const progress = Math.max(0, Math.min(1, closestAlongMeters / totalGeometryMeters));
  return { deviationMeters: closestDistanceMeters, remainingMeters: routeMeters * (1 - progress) };
}

function routeSummary(route: RouteGeometry, position?: L.LatLngTuple) {
  const progress = position ? routeProgress(position, route.points, route.distanceMeters) : null;
  const remainingMeters = progress?.remainingMeters ?? route.distanceMeters;
  const fraction = route.distanceMeters > 0 ? remainingMeters / route.distanceMeters : 0;
  return {
    miles: Math.round((remainingMeters / 1609.344) * 10) / 10,
    minutes: remainingMeters > 0 ? Math.max(1, Math.round(route.durationSeconds * Math.max(0, Math.min(1, fraction)) / 60)) : 0,
  };
}

function initialQuestMapHeight() {
  return Math.max(200, Math.min(280, Math.round(window.innerHeight * 0.29)));
}


type Props = { selectedRequest: Request; stage: 1 | 2 | 3; setStage: (stage: 1 | 2 | 3) => void; currentKerb: string; activeAcceptedQuestCount: number; onBack: () => void; onComplete: () => void; onQuestUpdate?: (quest: Partial<Request>) => void; onCancelled: (status?: string, cancellation?: Request["lastCancellation"]) => void; onAccept?: () => Promise<void>; onViewActivity?: () => void; onEdit?: () => void; onDelete?: () => void; onViewUser?: (kerb: string) => void; onMessage?: () => void };


export default function ActiveQuest({selectedRequest, stage, setStage, currentKerb, activeAcceptedQuestCount, onBack, onComplete, onQuestUpdate, onCancelled, onAccept, onViewActivity, onEdit, onDelete, onViewUser, onMessage}: Props) {


  const [mode, setMode] = useState<TransportMode>("foot");


  const [routeDetails, setRouteDetails] = useState<{ minutes: number; miles: number } | null>(null);
  const [routeBand, setRouteBand] = useState<RoutingBand>("unavailable");
  const [routeLoading, setRouteLoading] = useState(false);
  const [requestedDirectionsKey, setRequestedDirectionsKey] = useState("");
  const [directionsRequestVersion, setDirectionsRequestVersion] = useState(0);
  const [showDistantAcceptor, setShowDistantAcceptor] = useState(false);
  const [acceptorInViewport, setAcceptorInViewport] = useState(false);
  const initialSharedLocation: L.LatLngTuple | null = selectedRequest.locationSharingEnabled && selectedRequest.helperLocation
    ? [selectedRequest.helperLocation.lat, selectedRequest.helperLocation.lng] : null;
  const initialSharedLocationAge = selectedRequest.helperLocation ? Date.now() - new Date(selectedRequest.helperLocation.updatedAt).getTime() : Infinity;
  const [currentUserLocation, setCurrentUserLocation] = useState<L.LatLngTuple | null>(null);
  const [currentPositionMetadata, setCurrentPositionMetadata] = useState<Pick<PickupFix, "accuracy" | "heading" | "speed" | "at"> | null>(null);
  const [sharedAcceptorLocation, setSharedAcceptorLocation] = useState<L.LatLngTuple | null>(initialSharedLocation && isValidLocation(initialSharedLocation) && Number.isFinite(initialSharedLocationAge) && initialSharedLocationAge >= 0 && initialSharedLocationAge < 600_000 ? initialSharedLocation : null);
  const [sharedAcceptorFresh, setSharedAcceptorFresh] = useState(Boolean(selectedRequest.helperLocationFresh));
  const [sharedAcceptorUpdatedAt, setSharedAcceptorUpdatedAt] = useState<string | null>(selectedRequest.helperLocation?.updatedAt ?? null);
  const [locationSharingEnabled, setLocationSharingEnabled] = useState(Boolean(selectedRequest.locationSharingEnabled));
  const [locationSharingBusy, setLocationSharingBusy] = useState(false);
  const [lastLocationSyncAt, setLastLocationSyncAt] = useState<string | null>(null);
  const [locationSyncError, setLocationSyncError] = useState("");
  const [followAcceptor, setFollowAcceptor] = useState(false);
  const [followLocation, setFollowLocation] = useState(true);
  const [distanceUnit, setDistanceUnit] = useState<NavigationPreferences["distanceUnit"]>("miles");
  const [showGpsAccuracy, setShowGpsAccuracy] = useState(true);
  const [showRouteOverview, setShowRouteOverview] = useState(true);
  const [currentLocationResolved, setCurrentLocationResolved] = useState(false);

  const [directionsCollapsed, setDirectionsCollapsed] = useState(true);
  const [mapHeight, setMapHeight] = useState(() => initialQuestMapHeight());
  const [showMap, setShowMap] = useState(false);
  const acceptDialog = useRef<HTMLDialogElement>(null);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState("");
  const [sheetState, setSheetState] = useState<"collapsed" | "default" | "expanded">("default");
  const sheetDragStart = useRef<number | null>(null);
  const sheetDragMoved = useRef(false);
  const mapResizeStart = useRef<{ y: number; height: number } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);
  const manageMenuRef = useDismissible<HTMLDivElement>(manageMenuOpen, () => setManageMenuOpen(false), "global-popover");
  const directionsRef = useDismissible<HTMLDivElement>(!directionsCollapsed, () => setDirectionsCollapsed(true), "global-popover");


  const [routeError, setRouteError] = useState("");
  const [providerRetryUntil, setProviderRetryUntil] = useState(0);
  const [locationError, setLocationError] = useState("");
  const [stageError, setStageError] = useState("");
  const [actionBusy, setActionBusy] = useState<"cancel" | "progress" | "complete" | null>(null);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [workflowError, setWorkflowError] = useState("");
  const [completionOpen, setCompletionOpen] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [completionImageId, setCompletionImageId] = useState("");
  const [completionImageUploading, setCompletionImageUploading] = useState(false);
  const [completionImageName, setCompletionImageName] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [reviewMessage, setReviewMessage] = useState("");
  const [reviewEligible, setReviewEligible] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewTags, setReviewTags] = useState<string[]>([]);
  const reviewStarRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [extendDeadlineOpen, setExtendDeadlineOpen] = useState(false);
  const [countdownNow, setCountdownNow] = useState(0);
  const isRequester = selectedRequest.requester === currentKerb;
  const isHelper = selectedRequest.helper === currentKerb;
  const questStatus = selectedRequest.status ?? "open";
  const isDelivery = selectedRequest.category === "Delivery";
  const showDeliveryView = isDelivery && Boolean(selectedRequest.deliveryStage);
  const navigatingDelivery = showDeliveryView && questStatus === "in_progress";
  const showRouteMap = navigatingDelivery || showMap;
  const lifecyclePhase = questStatus === "completed" || questStatus === "payment_sent" || questStatus === "awaiting_payment" ? 3 : questStatus === "pending_review" ? 2 : questStatus === "in_progress" ? 1 : 0;
  const deliveryStep = selectedRequest.deliveryStage ? deliveryStages.indexOf(selectedRequest.deliveryStage) : -1;
  const canCancelDelivery = isDelivery && questStatus === "in_progress" && deliveryStep >= 0 && deliveryStep < 3;
  const canReportDelivery = isDelivery && ["in_progress", "pending_review", "awaiting_payment", "payment_sent"].includes(questStatus);
  const latestPickupFix = useRef<PickupFix | null>(null);
  const locationSharingEnabledRef = useRef(locationSharingEnabled);
  locationSharingEnabledRef.current = locationSharingEnabled;
  const routeGeometryRef = useRef<RouteGeometry | null>(null);
  const routeModeRef = useRef<TransportMode>(mode);
  routeModeRef.current = mode;
  const offRouteSamples = useRef<{ since: number; count: number }>({ since: 0, count: 0 });
  const lastRerouteAt = useRef(0);
  const lastLocationSyncAttemptAt = useRef(0);
  const permissionRevokedStop = useRef(false);
  const followLocationRef = useRef(followLocation);
  followLocationRef.current = followLocation;
  useEffect(() => {
    const apply = (value: Partial<NavigationPreferences>) => {
      if (value.preferredTravelMode && ["foot", "cycling", "driving"].includes(value.preferredTravelMode)) setMode(value.preferredTravelMode);
      if (value.distanceUnit === "miles" || value.distanceUnit === "kilometers") setDistanceUnit(value.distanceUnit);
      if (typeof value.followLocation === "boolean") { setFollowLocation(value.followLocation); followLocationRef.current = value.followLocation; }
      if (typeof value.showGpsAccuracy === "boolean") setShowGpsAccuracy(value.showGpsAccuracy);
      if (typeof value.showRouteOverview === "boolean") setShowRouteOverview(value.showRouteOverview);
    };
    const controller = new AbortController();
    apiFetch("/api/profile/discovery", { signal: controller.signal }).then(async response => response.ok ? response.json() : null)
      .then(result => { if (!controller.signal.aborted && result?.data) apply(result.data); }).catch(() => {});
    const listener = (event: Event) => apply((event as CustomEvent<Partial<NavigationPreferences>>).detail ?? {});
    window.addEventListener("sq-notification-preferences", listener);
    return () => { controller.abort(); window.removeEventListener("sq-notification-preferences", listener); };
  }, []);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [privateNavigationEnabled, setPrivateNavigationEnabled] = useState(false);
  const deliveryMenuRef = useDismissible<HTMLDivElement>(deliveryMenuOpen, () => setDeliveryMenuOpen(false), "global-popover");
  const otherKerb = isRequester ? selectedRequest.helper : selectedRequest.requester;
  const pickupCoordinates: L.LatLngTuple | null = useMemo(() => {
    const candidate: L.LatLngTuple | null = selectedRequest.pickupLocation
      ? [selectedRequest.pickupLocation.lat, selectedRequest.pickupLocation.lng]
      : selectedRequest.lat != null && selectedRequest.lng != null ? [selectedRequest.lat, selectedRequest.lng] : null;
    return candidate && isValidLocation(candidate) ? candidate : null;
  }, [selectedRequest.pickupLocation?.lat, selectedRequest.pickupLocation?.lng, selectedRequest.lat, selectedRequest.lng]);
  const dropoffCoordinates: L.LatLngTuple | null = useMemo(() => {
    const candidate: L.LatLngTuple | null = selectedRequest.dropoffLocation
      ? [selectedRequest.dropoffLocation.lat, selectedRequest.dropoffLocation.lng] : null;
    return candidate && isValidLocation(candidate) ? candidate : null;
  }, [selectedRequest.dropoffLocation?.lat, selectedRequest.dropoffLocation?.lng]);
  const trackingDropoff = (isDelivery ? deliveryStep >= 3 : questStatus === "in_progress" && stage >= 3) && Boolean(dropoffCoordinates);
  const routeDestination = useMemo(() => trackingDropoff ? dropoffCoordinates : pickupCoordinates, [trackingDropoff, dropoffCoordinates, pickupCoordinates]);
  const canRouteFromOwnLocation = Boolean(routeDestination) && questStatus === "in_progress" && isHelper
    && (isDelivery || locationSharingEnabled || privateNavigationEnabled);
  const routeOrigin = questStatus === "in_progress" && isHelper
    ? currentUserLocation
    : questStatus === "in_progress" && isRequester ? sharedAcceptorLocation : null;
  const routeDistanceKm = routeOrigin && routeDestination ? haversineDistanceKm(routeOrigin, routeDestination) : null;
  const activeRouteKey = routeDestination ? `${selectedRequest.id}:${mode}:${routeDestination[0].toFixed(6)}:${routeDestination[1].toFixed(6)}` : "";
  const directionsRequested = Boolean(activeRouteKey && requestedDirectionsKey === activeRouteKey);
  const googleDirectionsUrl = routeDestination && routeOrigin && (!isRequester || sharedAcceptorFresh)
    ? "https://www.google.com/maps/dir/?api=1&origin=" + encodeURIComponent(routeOrigin[0] + "," + routeOrigin[1])
      + "&destination=" + encodeURIComponent(routeDestination[0] + "," + routeDestination[1])
      + "&travelmode=" + (mode === "foot" ? "walking" : mode === "cycling" ? "bicycling" : "driving")
    : undefined;
  const [otherUser, setOtherUser] = useState<{ kerb: string; name: string; rating: number | null; reviewCount: number; completedQuests: number; identityVerificationStatus: string } | null>(null);
  const isExpiredQuest = questStatus === "expired" || (questStatus === "open" && Boolean(selectedRequest.expired));
  const graceEndMs = selectedRequest.expirationGraceUntil ? new Date(selectedRequest.expirationGraceUntil).getTime() : selectedRequest.end ? new Date(selectedRequest.end).getTime() + 24 * 60 * 60 * 1000 : 0;
  const graceRemainingMs = Math.max(0, graceEndMs - countdownNow);
  const defaultMapHeight = initialQuestMapHeight();
  const minMapHeight = 200;
  const maxMapHeight = Math.round(window.innerHeight * 0.85);
  const mapExpanded = mapHeight > defaultMapHeight + 20;

  function resizeMapTo(height: number) {
    setMapHeight(Math.max(minMapHeight, Math.min(maxMapHeight, Math.round(height))));
  }

  function onMapResizePointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    mapResizeStart.current = { y: event.clientY, height: mapHeight };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onMapResizePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!mapResizeStart.current) return;
    resizeMapTo(mapResizeStart.current.height + event.clientY - mapResizeStart.current.y);
  }

  useEffect(() => {
    const initialTick = window.setTimeout(() => setCountdownNow(Date.now()), 0);
    const timer = window.setInterval(() => setCountdownNow(Date.now()), 30_000);
    return () => { window.clearTimeout(initialTick); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    const nextBand = classifyRoutingDistance(routeDistanceKm, routeBand, ROUTING_CONFIG);
    if (nextBand !== routeBand) setRouteBand(nextBand);
    if (nextBand === "outside" && requestedDirectionsKey) setRequestedDirectionsKey("");
  }, [routeDistanceKm, routeBand, requestedDirectionsKey]);

  useEffect(() => {
    setCurrentUserLocation(null);
    setSharedAcceptorLocation(null);
    setSharedAcceptorUpdatedAt(null);
    setSharedAcceptorFresh(false);
    setLocationSharingEnabled(Boolean(selectedRequest.locationSharingEnabled));
    setFollowAcceptor(false);
    setShowDistantAcceptor(false);
    setRequestedDirectionsKey("");
    setAcceptorInViewport(false);
    followAcceptorRef.current = false;
    if (isRequester && selectedRequest.locationSharingEnabled && selectedRequest.helperLocation) {
      const tuple: L.LatLngTuple = [selectedRequest.helperLocation.lat, selectedRequest.helperLocation.lng];
      const age = Date.now() - new Date(selectedRequest.helperLocation.updatedAt).getTime();
      if (isValidLocation(tuple) && Number.isFinite(age) && age >= 0 && age < 600_000) {
        setSharedAcceptorLocation(tuple);
        setSharedAcceptorUpdatedAt(selectedRequest.helperLocation.updatedAt);
        setSharedAcceptorFresh(age < 120_000);
      }
    }
  }, [selectedRequest.id, isRequester]);

  async function syncHelperLocation(fix: PickupFix) {
    if (!isHelper || questStatus !== "in_progress" || !locationSharingEnabledRef.current) return;
    const now = Date.now();
    // Keep the shared pin feeling live while limiting repeated D1 quest writes.
    // Requesters treat updates under two minutes old as fresh.
    if (now - lastLocationSyncAttemptAt.current < 40_000) return;
    lastLocationSyncAttemptAt.current = now;
    try {
      const response = await apiFetch(`/api/requests/${encodeURIComponent(String(selectedRequest.id))}/location`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, heading: fix.heading, speed: fix.speed }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not sync your shared location.");
      setLastLocationSyncAt(result?.updatedAt ?? new Date().toISOString());
      setLocationSyncError("");
    } catch (error) {
      setLocationSyncError(error instanceof Error ? error.message : "Could not sync your shared location.");
    }
  }

  useEffect(() => {
    latestPickupFix.current = null;
    setCurrentPositionMetadata(null);
    if (!canRouteFromOwnLocation) {
      setCurrentUserLocation(null);
      setLocationError("");
      setCurrentLocationResolved(true);
      return;
    }
    if (!navigator.geolocation) {
      setLocationError("Location access is unavailable. Your location is not being shared.");
      setCurrentLocationResolved(true);
      return;
    }
    let active = true;
    let firstFixReceived = false;
    const firstFixTimer = window.setTimeout(() => {
      if (!active || firstFixReceived) return;
      setCurrentLocationResolved(true);
      setLocationError("Location is taking a while. Check browser location permission; no location will be shown until a valid fix arrives.");
    }, 15_000);
    const onLocationError = (error: GeolocationPositionError) => {
      if (!active) return;
      setCurrentLocationResolved(true);
      window.clearTimeout(firstFixTimer);
      if (error.code === error.PERMISSION_DENIED && isHelper && locationSharingEnabledRef.current && !permissionRevokedStop.current) {
        permissionRevokedStop.current = true;
        void apiFetch(`/api/requests/${encodeURIComponent(String(selectedRequest.id))}/location-sharing`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: false }),
        }).then(async response => {
          const result = await response.json().catch(() => null);
          if (!response.ok) throw new Error(result?.msg ?? "Could not stop location sharing.");
          locationSharingEnabledRef.current = false;
          setLocationSharingEnabled(false);
          setLastLocationSyncAt(null);
          setLocationSyncError("");
        }).catch(() => setLocationSyncError("GPS permission was revoked, but Busy Beaver could not confirm that location sharing stopped. Use Stop sharing and retry."));
      }
      setLocationError(error.code === error.PERMISSION_DENIED
        ? "Location access is blocked. Allow it in browser settings to use your location."
        : error.code === error.TIMEOUT
          ? "Location is taking a while; waiting for a valid GPS fix."
          : "Current location is unavailable; waiting for a valid GPS fix.");
    };
    const onPosition = (position: GeolocationPosition) => {
      if (!active) return;
      const { latitude: lat, longitude: lng } = position.coords;
      const point: L.LatLngTuple = [lat, lng];
      if (!isValidLocation(point) || !Number.isFinite(position.coords.accuracy) || position.coords.accuracy > 500) return;
      const heading = Number.isFinite(position.coords.heading) && position.coords.heading! >= 0 && position.coords.heading! < 360 ? position.coords.heading! : null;
      const speed = Number.isFinite(position.coords.speed) && position.coords.speed! >= 0 ? position.coords.speed! : null;
      const fix: PickupFix = { lat, lng, accuracy: position.coords.accuracy, heading, speed, at: position.timestamp };
      latestPickupFix.current = fix;
      firstFixReceived = true;
      window.clearTimeout(firstFixTimer);
      setLocationError("");
      setCurrentUserLocation(current => !current || L.latLng(current).distanceTo(L.latLng(point)) >= 5 ? point : current);
      setCurrentPositionMetadata({ accuracy: fix.accuracy, heading: fix.heading, speed: fix.speed, at: fix.at });
      setCurrentLocationResolved(true);
      const geometry = routeGeometryRef.current;
      if (geometry) {
        const progress = routeProgress(point, geometry.points, geometry.distanceMeters);
        if (progress) {
          const remainingMiles = Math.max(0, progress.remainingMeters / 1609.344);
          const fraction = geometry.distanceMeters > 0 ? progress.remainingMeters / geometry.distanceMeters : 0;
          const remainingMinutes = Math.max(0, Math.round(geometry.durationSeconds * Math.max(0, Math.min(1, fraction)) / 60));
          setRouteDetails(previous => previous
            && Math.abs(previous.miles - Math.round(remainingMiles * 10) / 10) < 0.1
            && previous.minutes === remainingMinutes
            ? previous
            : { miles: Math.round(remainingMiles * 10) / 10, minutes: remainingMinutes });
          const threshold = routeModeRef.current === "foot" ? configuredWalkDeviationMeters : routeModeRef.current === "cycling" ? configuredCycleDeviationMeters : configuredDriveDeviationMeters;
          if (progress.deviationMeters - fix.accuracy > threshold) {
            const now = Date.now();
            if (offRouteSamples.current.count === 0) offRouteSamples.current.since = now;
            offRouteSamples.current.count += 1;
            if (offRouteSamples.current.count >= 2 && now - offRouteSamples.current.since >= 8_000 && now - lastRerouteAt.current >= 30_000) {
              offRouteSamples.current = { since: 0, count: 0 };
              lastRerouteAt.current = now;
              setDirectionsRequestVersion(version => version + 1);
            }
          } else {
            offRouteSamples.current = { since: 0, count: 0 };
          }
        }
      }
      if (isHelper && questStatus === "in_progress" && locationSharingEnabledRef.current) {
        void syncHelperLocation(fix);
      }
    };
    setCurrentLocationResolved(false);
    let watchId: number | undefined;
    const startWatching = () => {
      if (active) watchId = navigator.geolocation.watchPosition(onPosition, onLocationError, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 });
    };
    startWatching();
    return () => { active = false; window.clearTimeout(firstFixTimer); if (watchId !== undefined) navigator.geolocation.clearWatch(watchId); };
  }, [canRouteFromOwnLocation, isDelivery, isHelper, privateNavigationEnabled, questStatus, selectedRequest.id]);

  useEffect(() => {
    if (isDelivery && (isRequester || isHelper)) {
      setLocationSharingEnabled(Boolean(selectedRequest.locationSharingEnabled));
    }
    if (isDelivery && isRequester) {
      const point = selectedRequest.helperLocation;
      setSharedAcceptorLocation(point ? [point.lat, point.lng] : null);
    }
  }, [isDelivery, isHelper, isRequester, selectedRequest.helperLocation, selectedRequest.locationSharingEnabled]);

  useEffect(() => {
    if (!isRequester || questStatus !== "in_progress") return;
    let active = true;
    let requestInFlight = false;
    const controller = new AbortController();
    const refreshAcceptorLocation = () => {
      if (requestInFlight) return;
      requestInFlight = true;
      void apiFetch(`/api/quests/${encodeURIComponent(String(selectedRequest.id))}`, { signal: controller.signal, cache: "no-store" })
        .then(response => response.ok ? response.json() : null)
        .then(result => {
          const latestQuest = result?.data;
          if (isDelivery && active && latestQuest) onQuestUpdate?.(latestQuest);
          const persistedStage = Number(latestQuest?.questStage ?? 0);
          if (!isDelivery && active && Number.isFinite(persistedStage)) setStage(persistedStage >= 2 ? 3 : persistedStage >= 1 ? 2 : 1);
          const location = latestQuest?.helperLocation;
          const sharing = latestQuest?.locationSharingEnabled === true;
          if (active) setLocationSharingEnabled(sharing);
          if (active && sharing && location) {
            const point: L.LatLngTuple = [location.lat, location.lng];
            const age = Date.now() - new Date(location.updatedAt).getTime();
            if (isValidLocation(point) && Number.isFinite(age) && age >= 0 && age < 600_000) {
              setSharedAcceptorLocation(current => !current || L.latLng(current).distanceTo(L.latLng(point)) >= 10 ? point : current);
              setSharedAcceptorUpdatedAt(location.updatedAt);
              setSharedAcceptorFresh(latestQuest.helperLocationFresh === true && age < 120_000);
            } else {
              setSharedAcceptorLocation(null);
              setSharedAcceptorUpdatedAt(null);
              setSharedAcceptorFresh(false);
            }
          } else if (active) {
            setSharedAcceptorLocation(null);
            setSharedAcceptorUpdatedAt(null);
            setSharedAcceptorFresh(false);
          }
        }).catch(() => {}).finally(() => { requestInFlight = false; });
    };
    refreshAcceptorLocation();
    const timer = window.setInterval(refreshAcceptorLocation, 10_000);
    return () => { active = false; controller.abort(); window.clearInterval(timer); };
  }, [isDelivery, isRequester, questStatus, selectedRequest.id]);

  useEffect(() => {
    if (!isRequester || !sharedAcceptorFresh || !sharedAcceptorLocation || !routeGeometryRef.current) return;
    setRouteDetails(routeSummary(routeGeometryRef.current, sharedAcceptorLocation));
  }, [isRequester, sharedAcceptorLocation, sharedAcceptorFresh, mode, routeDestination]);

  useEffect(() => {
    if (!otherKerb) { setOtherUser(null); return; }
    const controller = new AbortController();
    apiFetch(`/api/user-profiles/${encodeURIComponent(otherKerb)}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : null).then(data => { if (!controller.signal.aborted) setOtherUser(data); })
      .catch(() => { if (!controller.signal.aborted) setOtherUser(null); });
    return () => controller.abort();
  }, [otherKerb]);

  useEffect(() => {
    if (questStatus !== "completed" || (!isRequester && !isHelper)) return;
    let live = true;
    apiFetch(`/api/quests/${selectedRequest.id}/review-status`).then(response => response.ok ? response.json() : null)
      .then(result => { if (live) { const submitted = Boolean(result?.reviewed); setReviewed(submitted); setReviewEligible(Boolean(result?.eligible)); } }).catch(() => {});
    return () => { live = false; };
  }, [selectedRequest.id, questStatus, isRequester, isHelper]);





  const routeMapElement = useRef<HTMLDivElement>(null);


  const routeMap = useRef<L.Map | null>(null);
  const latestOriginForMap = useRef<L.LatLngTuple | null>(routeOrigin);
  latestOriginForMap.current = routeOrigin;
  const originMarker = useRef<L.Marker | null>(null);
  const originMarkerFrame = useRef<number | null>(null);
  const accuracyCircle = useRef<L.Circle | null>(null);
  const pickupMarker = useRef<L.Marker | null>(null);
  const dropoffMarker = useRef<L.Marker | null>(null);
  const routeLine = useRef<L.Polyline | null>(null);
  const routeController = useRef<AbortController | null>(null);
  const routeRequestTimer = useRef<number | null>(null);
  const lastRouteDestination = useRef<string>("");
  const lastRouteOrigin = useRef<L.LatLngTuple | null>(null);
  const lastRouteMode = useRef<TransportMode | null>(null);
  const lastRouteRequestedAt = useRef(0);
  const lastDirectionsRequestVersion = useRef(0);
  const routeCache = useRef(new Map<string, RouteGeometry & { expiresAt: number }>());
  const routeAutoRetryCount = useRef(0);
  const routeAutoRetryTimer = useRef<number | null>(null);
  const routeRetryAfterTimer = useRef<number | null>(null);
  const routeRetryAfter = useRef(0);
  const noRouteFailure = useRef<{ targetKey: string; origin: L.LatLngTuple } | null>(null);
  const latestRouteRequest = useRef<{ origin: L.LatLngTuple; destination: L.LatLngTuple; mode: TransportMode; targetKey: string; cacheKey: string } | null>(null);
  const followAcceptorRef = useRef(false);


  useEffect(() => {
    const element = routeMapElement.current;
    const initialCenter = routeDestination ?? pickupCoordinates ?? dropoffCoordinates;
    if (!element || !initialCenter) return;

    setRouteDetails(null);
    setRouteError("");
    lastRouteDestination.current = "";
    lastRouteOrigin.current = null;
    lastRouteMode.current = null;
    lastRouteRequestedAt.current = 0;
    const map = L.map(element, { attributionControl: true, minZoom: 14, zoomControl: false }).setView(initialCenter, 16);
    if (!isDelivery && pickupCoordinates && dropoffCoordinates) {
      map.fitBounds(L.latLngBounds(pickupCoordinates, dropoffCoordinates), { padding: [60, 60], maxZoom: 16 });
    }
    routeMap.current = map;
    const detachThemeTiles = attachThemeAwareMapTiles(map);
    map.attributionControl.addAttribution('<a href="https://project-osrm.org/">OSRM routing</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>');

    const stopFollowingAfterInteraction = () => {
      followLocationRef.current = false;
      setFollowLocation(false);
      followAcceptorRef.current = false;
      setShowDistantAcceptor(false);
      setFollowAcceptor(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest("button, a, input, select, textarea")) return;
      stopFollowingAfterInteraction();
    };
    const onWheel = () => stopFollowingAfterInteraction();
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("wheel", onWheel, { passive: true });
    map.on("dragstart", stopFollowingAfterInteraction);
    const onMoveEnd = () => {
      const current = latestOriginForMap.current;
      const inView = Boolean(current && map.getBounds().contains(current));
      setAcceptorInViewport(value => value === inView ? value : inView);
      if (!inView) setShowDistantAcceptor(false);
      if (!inView && !followAcceptorRef.current) {
        originMarker.current?.remove();
        originMarker.current = null;
        accuracyCircle.current?.remove();
        accuracyCircle.current = null;
      }
      const shouldFollow = isRequester ? followAcceptorRef.current : followLocationRef.current;
      if (current && shouldFollow && map.getCenter().distanceTo(L.latLng(current)) > 80) {
        map.panTo(current, { animate: true, duration: 0.35 });
      }
    };
    map.on("moveend", onMoveEnd);

    const resizeObserver = new ResizeObserver(() => map.invalidateSize({ debounceMoveend: true }));
    resizeObserver.observe(element);

    return () => {
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("wheel", onWheel);
      map.off("dragstart", stopFollowingAfterInteraction);
      map.off("moveend", onMoveEnd);
      resizeObserver.disconnect();
      detachThemeTiles();
      if (routeRequestTimer.current != null) window.clearTimeout(routeRequestTimer.current);
      routeController.current?.abort();
      if (routeAutoRetryTimer.current != null) window.clearTimeout(routeAutoRetryTimer.current);
      if (routeRetryAfterTimer.current != null) window.clearTimeout(routeRetryAfterTimer.current);
      if (originMarkerFrame.current != null) window.cancelAnimationFrame(originMarkerFrame.current);
      map.stop();
      map.remove();
      routeMap.current = null;
      originMarker.current = null;
      accuracyCircle.current = null;
      routeLine.current = null;
      routeGeometryRef.current = null;
      pickupMarker.current = null;
      dropoffMarker.current = null;
      latestRouteRequest.current = null;
      noRouteFailure.current = null;
    };
  }, [selectedRequest.id]);

  useEffect(() => {
    if (isDelivery && routeDestination) routeMap.current?.panTo(routeDestination, { animate: false });
  }, [isDelivery, routeDestination]);

  useEffect(() => {
    const map = routeMap.current;
    if (!map) return;

    const destination = routeDestination && isValidLocation(routeDestination) ? routeDestination : null;
    const origin = routeOrigin && isValidLocation(routeOrigin) ? routeOrigin : null;

    const questLocationIcon = L.divIcon({ className: "route-destination-marker", html: '<span class="route-destination-marker__dot"></span>', iconSize: [24, 24], iconAnchor: [12, 12] });
    const updateQuestMarker = (marker: L.Marker | null, point: L.LatLngTuple | null, title: string) => {
      if (!point) { marker?.remove(); return null; }
      if (marker) { marker.setLatLng(point); return marker; }
      return L.marker(point, { icon: questLocationIcon, title, zIndexOffset: 900 }).addTo(map);
    };
    pickupMarker.current = updateQuestMarker(pickupMarker.current, isDelivery && trackingDropoff ? null : pickupCoordinates, "Quest pickup location");
    dropoffMarker.current = updateQuestMarker(dropoffMarker.current, isDelivery && !trackingDropoff ? null : dropoffCoordinates, "Quest drop-off location");

    if (origin && destination) {
      const headingReliable = canRouteFromOwnLocation && currentPositionMetadata?.heading != null && (currentPositionMetadata.speed ?? 0) > 0.5;
      const heading = headingReliable ? currentPositionMetadata.heading! : null;
      const markerDot = '<span style="position:relative;display:block;width:18px;height:18px;border:2px solid white;border-radius:50%;background:#2081c3;box-shadow:0 1px 5px #102a3a88">'
        + (heading == null ? "" : '<i style="position:absolute;top:-8px;left:4px;width:0;height:0;border-right:4px solid transparent;border-left:4px solid transparent;border-bottom:10px solid #0c4a6e;transform:rotate(' + heading + 'deg);transform-origin:50% 17px"></i>')
        + "</span>";
      const userIcon = L.divIcon({
        className: "route-user-marker",
        html: markerDot,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });
      const inViewport = map.getBounds().contains(origin);
      const isVisible = inViewport || showDistantAcceptor || (followAcceptorRef.current && isRequester);
      setAcceptorInViewport(value => value === inViewport ? value : inViewport);
      if (!isVisible) {
        originMarker.current?.remove();
        originMarker.current = null;
        accuracyCircle.current?.remove();
        accuracyCircle.current = null;
      } else if (originMarker.current) {
        originMarker.current.setIcon(userIcon);
        const current = originMarker.current.getLatLng();
        const target = L.latLng(origin);
        if (current.distanceTo(target) < 3) {
          originMarker.current.setLatLng(target);
        } else {
          if (originMarkerFrame.current != null) window.cancelAnimationFrame(originMarkerFrame.current);
          const from: L.LatLngTuple = [current.lat, current.lng];
          const started = performance.now();
          const duration = Math.min(650, Math.max(220, current.distanceTo(target) * 8));
          const animate = (time: number) => {
            const fraction = Math.min(1, (time - started) / duration);
            originMarker.current?.setLatLng([
              from[0] + (origin[0] - from[0]) * fraction,
              from[1] + (origin[1] - from[1]) * fraction,
            ]);
            if (fraction < 1) originMarkerFrame.current = window.requestAnimationFrame(animate);
            else originMarkerFrame.current = null;
          };
          originMarkerFrame.current = window.requestAnimationFrame(animate);
        }
      } else {
        originMarker.current = L.marker(origin, {
          icon: userIcon,
          title: canRouteFromOwnLocation ? "Your current location" : "Current location shared by the quest acceptor",
          zIndexOffset: 1000,
        }).addTo(map);
      }
      originMarker.current?.setOpacity(isRequester && !sharedAcceptorFresh ? 0.58 : 1);
      if (showGpsAccuracy && canRouteFromOwnLocation && currentPositionMetadata?.accuracy != null && isVisible) {
        if (accuracyCircle.current) {
          accuracyCircle.current.setLatLng(origin);
          accuracyCircle.current.setRadius(Math.min(currentPositionMetadata.accuracy, 500));
        } else {
          accuracyCircle.current = L.circle(origin, {
            radius: Math.min(currentPositionMetadata.accuracy, 500),
            color: "#2081C3",
            weight: 1,
            opacity: 0.45,
            fillColor: "#2081C3",
            fillOpacity: 0.08,
            interactive: false,
          }).addTo(map);
        }
      } else {
        accuracyCircle.current?.remove();
        accuracyCircle.current = null;
      }
      if (canRouteFromOwnLocation && followLocationRef.current && map.getCenter().distanceTo(L.latLng(origin)) > 30) {
        map.panTo(origin, { animate: true, duration: 0.4 });
      }
      if (followAcceptorRef.current && isRequester) map.setView(origin, map.getZoom(), { animate: false });
    } else if (originMarker.current) {
      originMarker.current.remove();
      originMarker.current = null;
      accuracyCircle.current?.remove();
      accuracyCircle.current = null;
      setAcceptorInViewport(false);
    }

    const clearRoute = (error = "") => {
      if (routeRequestTimer.current != null) window.clearTimeout(routeRequestTimer.current);
      routeRequestTimer.current = null;
      if (routeAutoRetryTimer.current != null) window.clearTimeout(routeAutoRetryTimer.current);
      routeAutoRetryTimer.current = null;
      latestRouteRequest.current = null;
      routeController.current?.abort();
      routeController.current = null;
      routeLine.current?.remove();
      routeLine.current = null;
      routeGeometryRef.current = null;
      setRouteDetails(null);
      setRouteError(error);
      setRouteLoading(false);
    };

    if (!origin || !destination || routeBand === "unavailable") {
      clearRoute();
      return;
    }
    if (isRequester && !sharedAcceptorFresh) {
      clearRoute("The last shared location is stale. Waiting for a fresh update.");
      return;
    }

    const automaticallyAllowed = routeBand === "automatic" || routeBand === "explicit";
    if (!automaticallyAllowed && !directionsRequested) {
      clearRoute();
      return;
    }

    const targetKey = `${selectedRequest.id}:${mode}:${destination[0].toFixed(6)}:${destination[1].toFixed(6)}`;
    const cacheKey = `${targetKey}:${origin[0].toFixed(5)}:${origin[1].toFixed(5)}`;
    latestRouteRequest.current = { origin, destination, mode, targetKey, cacheKey };
    const targetChanged = targetKey !== lastRouteDestination.current || mode !== lastRouteMode.current;
    const distanceMoved = lastRouteOrigin.current ? (haversineDistanceKm(lastRouteOrigin.current, origin) ?? Infinity) * 1000 : Infinity;
    const previousNoRoute = noRouteFailure.current;
    const forceRequest = directionsRequestVersion !== lastDirectionsRequestVersion.current;
    if (previousNoRoute?.targetKey === targetKey && distanceMoved < 250 && !forceRequest && !targetChanged) {
      clearRoute("Directions are temporarily unavailable.");
      return;
    }
    if (!targetChanged && !forceRequest && routeLine.current) return;
    if (!targetChanged && !forceRequest && routeAutoRetryTimer.current != null) return;
    if (!targetChanged && !forceRequest && Date.now() < (routeRetryAfter.current ?? 0)) return;
    lastDirectionsRequestVersion.current = directionsRequestVersion;

    if (targetChanged) {
      if (routeRequestTimer.current != null) window.clearTimeout(routeRequestTimer.current);
      routeRequestTimer.current = null;
      if (routeAutoRetryTimer.current != null) window.clearTimeout(routeAutoRetryTimer.current);
      routeAutoRetryTimer.current = null;
      routeAutoRetryCount.current = 0;
      routeRetryAfter.current = 0;
      noRouteFailure.current = null;
      routeController.current?.abort();
      routeController.current = null;
      if (routeLine.current) { routeLine.current.remove(); routeLine.current = null; }
      routeGeometryRef.current = null;
      setRouteDetails(null);
    }
    setRouteError("");
    setRouteLoading(true);

    const routeStyle: L.PolylineOptions = {
      color: "#2081C3",
      weight: 2,
      opacity: 0.95,
      lineCap: "round",
      lineJoin: "round",
      dashArray: isDelivery && isRequester ? "5 7" : undefined,
    };
    const runRouteRequest = async (request: NonNullable<typeof latestRouteRequest.current>) => {
      const controller = new AbortController();
      routeController.current?.abort();
      routeController.current = controller;
      lastRouteDestination.current = request.targetKey;
      lastRouteMode.current = request.mode;
      lastRouteOrigin.current = request.origin;
      lastRouteRequestedAt.current = Date.now();
      noRouteFailure.current = null;
      const cached = routeCache.current.get(request.cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        routeLine.current?.remove();
        routeLine.current = L.polyline(cached.points, routeStyle).addTo(map);
        routeGeometryRef.current = cached;
        const summary = routeSummary(cached, currentUserLocation ?? request.origin);
        setRouteDetails(summary);
        routeAutoRetryCount.current = 0;
        routeRetryAfter.current = 0;
        setProviderRetryUntil(0);
        if (targetChanged) map.fitBounds(L.latLngBounds(cached.points), { padding: [36, 36], maxZoom: 16, animate: false });
        setRouteLoading(false);
        return;
      }
      const url = `/api/requests/${encodeURIComponent(String(selectedRequest.id))}/directions?mode=${request.mode}${isDelivery ? `&deliveryVersion=${selectedRequest.deliveryVersion ?? 0}` : ""}`;
      const privateOrigin = canRouteFromOwnLocation ? {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ origin: { lat: request.origin[0], lng: request.origin[1] } }),
      } : {};
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        let data: any = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const response = await apiFetch(url, { ...privateOrigin, signal: controller.signal, cache: "no-store" });
            data = await response.json().catch(() => null);
            if (data?.data?.code === "OutsideLocalArea") {
              const error = new Error("The deliverer is outside the supported route radius.");
              (error as Error & { outsideArea?: boolean }).outsideArea = true;
              throw error;
            }
            if (response.status === 429) {
              const error = new Error(data?.msg ?? "The routing service is busy. Please wait before trying again.") as Error & { rateLimited?: boolean; retryAfterMs?: number };
              error.rateLimited = true;
              error.retryAfterMs = retryAfterMilliseconds(response.headers.get("Retry-After"));
              throw error;
            }
            if (response.status === 404 || data?.data?.code === "NoRoute" || data?.data?.code === "NoSegment" || (response.ok && !data?.data?.points?.length)) {
              const error = new Error("No suitable route exists.");
              (error as Error & { noRoute?: boolean }).noRoute = true;
              throw error;
            }
            if (!response.ok) throw new Error("Routing provider unavailable.");
            break;
          } catch (error) {
            const failure = error as Error & { noRoute?: boolean; outsideArea?: boolean; rateLimited?: boolean; retryAfterMs?: number };
            if (controller.signal.aborted || failure.noRoute || failure.outsideArea || attempt === 2 || (failure.rateLimited && (failure.retryAfterMs ?? 1000) > 10_000)) throw error;
            const retryDelay = failure.rateLimited ? (failure.retryAfterMs ?? 1000) + Math.floor(Math.random() * 250) : 400 * (2 ** attempt);
            await new Promise<void>((resolve, reject) => {
              const retryTimer = window.setTimeout(resolve, retryDelay);
              controller.signal.addEventListener("abort", () => { window.clearTimeout(retryTimer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
            });
          }
        }
        if (controller.signal.aborted || routeController.current !== controller || routeMap.current !== map) return;
        const route = data.data;
        const points = route.points.map(([lat, lng]: [number, number]) => [lat, lng] as L.LatLngTuple);
        if (points.length < 2 || points.some(point => !isValidLocation(point))) throw new Error("Invalid route response.");
        const geometry: RouteGeometry = { points, distanceMeters: route.distance, durationSeconds: route.duration };
        routeGeometryRef.current = geometry;
        routeLine.current?.remove();
        routeLine.current = L.polyline(points, routeStyle).addTo(map);
        const details = routeSummary(geometry, currentUserLocation ?? request.origin);
        setRouteDetails(details);
        setProviderRetryUntil(0);
        if (routeRetryAfterTimer.current != null) { window.clearTimeout(routeRetryAfterTimer.current); routeRetryAfterTimer.current = null; }
        routeCache.current.set(request.cacheKey, { ...geometry, expiresAt: Date.now() + 5 * 60_000 });
        while (routeCache.current.size > 30) routeCache.current.delete(routeCache.current.keys().next().value!);
        routeAutoRetryCount.current = 0;
        routeRetryAfter.current = 0;
        if (routeAutoRetryTimer.current != null) { window.clearTimeout(routeAutoRetryTimer.current); routeAutoRetryTimer.current = null; }
        offRouteSamples.current = { since: 0, count: 0 };
        if (targetChanged) {
          followLocationRef.current = details.miles < 5;
          setFollowLocation(details.miles < 5);
          if (showRouteOverview) map.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 16, animate: false });
        }
      } catch (error) {
        if (routeController.current !== controller || routeMap.current !== map) return;
        const routingFailure = error as Error & { outsideArea?: boolean; noRoute?: boolean; rateLimited?: boolean; retryAfterMs?: number };
        noRouteFailure.current = routingFailure.noRoute
          ? { targetKey: request.targetKey, origin: request.origin }
          : null;
        routeLine.current?.remove();
        routeLine.current = null;
        routeGeometryRef.current = null;
        setRouteDetails(null);
        setRouteError(routingFailure.outsideArea
          ? canRouteFromOwnLocation ? "Your location is outside the supported route radius." : "The deliverer is outside the supported route radius."
          : routingFailure.noRoute
            ? "No route was found for this travel mode. Try another mode or check the pickup location."
            : routingFailure.rateLimited
              ? `${routingFailure.message} Retry after ${Math.ceil((routingFailure.retryAfterMs ?? 1000) / 1000)} seconds.`
            : "The routing service is temporarily unavailable. Try again shortly.");
        if (routingFailure.rateLimited) {
          const wait = routingFailure.retryAfterMs ?? 1000;
          setProviderRetryUntil(Date.now() + wait);
          if (routeRetryAfterTimer.current != null) window.clearTimeout(routeRetryAfterTimer.current);
          routeRetryAfterTimer.current = window.setTimeout(() => {
            routeRetryAfterTimer.current = null;
            setProviderRetryUntil(0);
          }, wait);
        }
        if (!routingFailure.noRoute && !routingFailure.outsideArea && !routingFailure.rateLimited && routeAutoRetryCount.current < 3 && routeAutoRetryTimer.current == null) {
          routeAutoRetryCount.current += 1;
          const delay = Math.min(120_000, 30_000 * (2 ** (routeAutoRetryCount.current - 1)));
          routeRetryAfter.current = Date.now() + delay;
          routeAutoRetryTimer.current = window.setTimeout(() => {
            routeAutoRetryTimer.current = null;
            setDirectionsRequestVersion(version => version + 1);
          }, delay);
        }
      } finally {
        window.clearTimeout(timeout);
        if (routeController.current === controller) setRouteLoading(false);
      }
    };

    if (routeRequestTimer.current != null) return;
    const waitMs = targetChanged ? 0 : Math.max(0, 30_000 - (Date.now() - lastRouteRequestedAt.current));
    routeRequestTimer.current = window.setTimeout(() => {
      routeRequestTimer.current = null;
      const latest = latestRouteRequest.current;
      if (latest) void runRouteRequest(latest);
    }, waitMs);
  }, [selectedRequest.id, selectedRequest.deliveryVersion, isDelivery, mode, currentUserLocation, currentPositionMetadata, sharedAcceptorLocation, sharedAcceptorFresh, isHelper, isRequester, canRouteFromOwnLocation, questStatus, routeDestination, trackingDropoff, routeBand, directionsRequested, directionsRequestVersion, showDistantAcceptor, acceptorInViewport, showGpsAccuracy, showRouteOverview]);
  async function advanceQuest() {
    if (actionBusy || !isHelper) return;
    setStageError("");
    if (stage < 3) {
      setActionBusy("progress");
      const nextStage = stage === 1 ? "started" : "picked_up";
      try {
        const response = await apiFetch(`/api/requests/${selectedRequest.id}/progress`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stage: nextStage }) });
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.msg ?? "Could not update quest progress.");
        setStage(stage === 1 ? 2 : 3);
      } catch (reason) { setStageError(reason instanceof Error ? reason.message : "Could not update quest progress."); }
      finally { setActionBusy(null); }
      return;
    }
  }

  async function toggleLocationSharing() {
    if (!isHelper || questStatus !== "in_progress" || locationSharingBusy) return;
    const enabled = !locationSharingEnabled;
    permissionRevokedStop.current = false;
    setLocationSharingBusy(true);
    setLocationError("");
    try {
      const response = await apiFetch(`/api/requests/${encodeURIComponent(String(selectedRequest.id))}/location-sharing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not update location sharing.");
      locationSharingEnabledRef.current = result.enabled === true;
      setLocationSharingEnabled(result.enabled === true);
      if (result.enabled === true && latestPickupFix.current) void syncHelperLocation(latestPickupFix.current);
      if (!result.enabled) {
        lastLocationSyncAttemptAt.current = 0;
        setLastLocationSyncAt(null);
        setLocationSyncError("");
      }
    } catch (error) {
      setLocationError(error instanceof Error ? error.message : "Could not update location sharing.");
    } finally {
      setLocationSharingBusy(false);
    }
  }

  function recenterRouteMap() {
    const target = routeOrigin ?? routeDestination;
    if (!target || !routeMap.current) return;
    if (routeOrigin && isRequester) {
      if (!acceptorInViewport) setShowDistantAcceptor(true);
      setAcceptorFollowMode(true);
    } else if (routeOrigin && canRouteFromOwnLocation) {
      followLocationRef.current = true;
      setFollowLocation(true);
    }
    routeMap.current.setView(target, Math.max(routeMap.current.getZoom(), 16), { animate: false });
  }

  function setAcceptorFollowMode(enabled: boolean) {
    followAcceptorRef.current = enabled;
    setFollowAcceptor(enabled);
    if (enabled) setShowDistantAcceptor(true);
    if (enabled && sharedAcceptorLocation && routeMap.current) {
      routeMap.current.setView(sharedAcceptorLocation, Math.max(routeMap.current.getZoom(), 16), { animate: false });
    }
  }

  function showAcceptorOnMap() {
    if (!sharedAcceptorLocation || !routeMap.current) return;
    setShowDistantAcceptor(true);
    routeMap.current.setView(sharedAcceptorLocation, routeMap.current.getZoom(), { animate: false });
  }

  function requestDirections() {
    if (!activeRouteKey) return;
    setRequestedDirectionsKey(activeRouteKey);
    setDirectionsRequestVersion(version => version + 1);
  }

  async function cancelQuest(reason: string) {
    if (actionBusy || (!isRequester && !isHelper)) return;
    setStageError("");
    setActionBusy("cancel");
    try {
      const response = await apiFetch(`/api/requests/${selectedRequest.id}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not cancel this quest.");
      setCancelDialogOpen(false);
      onCancelled(result.status, result.cancellation);
    } catch (reason) { setStageError(reason instanceof Error ? reason.message : "Could not cancel this quest."); }
    finally { setActionBusy(null); }
  }

  async function workflowAction(path: string, body?: unknown, onSuccess?: () => void) {
    setWorkflowBusy(true); setWorkflowError("");
    try {
      const response = await apiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not update this quest.");
      onSuccess?.();
      onComplete();
    } catch (reason) { setWorkflowError(reason instanceof Error ? reason.message : "Could not update this quest."); }
    finally { setWorkflowBusy(false); }
  }

  async function submitCompletion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const evidence = String(values.get("evidence") ?? "").trim();
    if (completionImageUploading) {
      setWorkflowError("Wait for the receipt image to finish uploading.");
      return;
    }
    if (!evidence || evidence.length > 150) {
      setWorkflowError("Describe the completed work in 150 characters or fewer.");
      return;
    }
    setWorkflowBusy(true);
    setWorkflowError("");
    try {
      const response = await apiFetch(`/api/requests/${selectedRequest.id}/completion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evidence, ...(completionImageId ? { imageId: completionImageId } : {}) }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not submit completion for review.");
      setCompletionOpen(false);
      setCompletionImageId("");
      setCompletionImageName("");
      onComplete();
    } catch (reason) {
      setWorkflowError(reason instanceof Error ? reason.message : "Could not submit completion for review.");
    } finally {
      setWorkflowBusy(false);
    }
  }

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reviewRating < 1 || reviewRating > 5) { setWorkflowError("Choose a star rating before submitting."); return; }
    const form = new FormData(event.currentTarget);
    setWorkflowBusy(true); setWorkflowError("");
    try {
      const response = await apiFetch(`/api/quests/${selectedRequest.id}/reviews`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rating: reviewRating, tags: reviewTags, text: form.get("text") }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not save the review.");
      setReviewed(true); setReviewOpen(false); setReviewMessage(result?.data?.published ? "Review published. Thanks for sharing your experience." : "Review saved privately. It will be published when both participants submit or after 14 days.");
    } catch (reason) { setWorkflowError(reason instanceof Error ? reason.message : "Could not save the review."); }
    finally { setWorkflowBusy(false); }
  }

  async function extendExpiredQuest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isRequester || !isExpiredQuest || workflowBusy) return;
    const values = new FormData(event.currentTarget);
    const end = new Date(String(values.get("end") ?? ""));
    if (!Number.isFinite(end.getTime()) || end.getTime() <= Date.now()) { setWorkflowError("Choose a future deadline."); return; }
    setWorkflowBusy(true); setWorkflowError("");
    try {
      const response = await apiFetch(`/api/requests/${selectedRequest.id}/extend`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ end: end.toISOString() }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not extend this quest.");
      setExtendDeadlineOpen(false); onComplete();
    } catch (reason) { setWorkflowError(reason instanceof Error ? reason.message : "Could not extend this quest."); }
    finally { setWorkflowBusy(false); }
  }
  const questImages = [...new Set([selectedRequest.imageUrl, ...(selectedRequest.imageUrls ?? [])].filter((image): image is string => Boolean(image)))];
  async function confirmAcceptance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (accepting || !onAccept) return;
    setAcceptError("");
    setAccepting(true);
    try {
      await onAccept();
      acceptDialog.current?.close();
    } catch (reason) {
      setAcceptError(reason instanceof Error ? reason.message : "We couldn’t accept this quest. Try again.");
    } finally {
      setAccepting(false);
    }
  }

  const paymentMethod = selectedRequest.agreementSnapshot?.paymentMethod ?? selectedRequest.paymentMethod;
  const otherName = otherUser?.name ?? (isHelper ? selectedRequest.poster : null);
  const due = selectedRequest.end
    ? new Date(selectedRequest.end).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : null;
  const reward = "$" + selectedRequest.reward;
  const requestPath = "/api/requests/" + selectedRequest.id;
  const settlement = (isRequester || isHelper) && ["pending_review", "awaiting_payment", "payment_sent", "completed"].includes(questStatus) ? (
    <section className="quest-next-step" aria-label="Next step">
      {questStatus === "pending_review" && <>
        <h2>{isRequester ? "Review the completed work" : "Waiting for the requester’s review"}</h2>
        {selectedRequest.completionSubmission?.description && <p>{selectedRequest.completionSubmission.description}</p>}
        {selectedRequest.completionSubmission?.evidence && <p className="quest-next-note">{selectedRequest.completionSubmission.evidence}</p>}
        {isRequester && <button type="button" disabled={workflowBusy || selectedRequest.deliveryCorrection?.state === "pending"} onClick={() => void workflowAction(requestPath + "/approve-completion")} className="sq-button">{workflowBusy ? "Saving…" : "Approve completion"}</button>}
        {selectedRequest.deliveryCorrection?.state === "pending" && <p className="quest-next-note">Resolve the delivery correction before approving completion.</p>}
      </>}
      {questStatus === "awaiting_payment" && <>
        <h2>{isRequester ? "Send the " + reward + " reward" : "Waiting for your " + reward + " reward"}</h2>
        <p>{isRequester ? "Send the reward directly to the helper" : "The requester sends the reward directly"}{paymentMethod ? " via " + paymentMethod + "." : "."} Busy Beaver records your confirmations.</p>
        {selectedRequest.agreementSnapshot?.paymentInstructions && <p className="quest-next-note">{selectedRequest.agreementSnapshot.paymentInstructions}</p>}
        {selectedRequest.completionReceipt?.imageUrl && <figure><img src={selectedRequest.completionReceipt.imageUrl} alt="Receipt submitted by the requester" className="max-h-64 rounded-lg object-contain" /><figcaption className="mt-1 text-xs">Receipt provided by the requester</figcaption></figure>}
        {selectedRequest.completionReceipt?.evidence && <p className="quest-next-note">{selectedRequest.completionReceipt.evidence}</p>}
        <div className="quest-next-actions">
          {isRequester && <button type="button" disabled={workflowBusy} onClick={() => void workflowAction(requestPath + "/payment-sent")} className="sq-button">{workflowBusy ? "Saving…" : "I sent the reward"}</button>}
          {onMessage && <button type="button" onClick={onMessage} className="sq-button sq-button--secondary">Message {isRequester ? "helper" : "requester"}</button>}
        </div>
      </>}
      {questStatus === "payment_sent" && <>
        <h2>{isRequester ? "Waiting for the helper to confirm receipt" : (otherName ?? "The requester") + " says they sent " + reward}</h2>
        <p>{isRequester ? "The quest closes when the helper confirms they received the reward." : "Check " + (paymentMethod && paymentMethod !== "Cash" && paymentMethod !== "Other" ? paymentMethod : "your agreed payment method") + " before confirming receipt."}</p>
        <div className="quest-next-actions">
          {isHelper && <button type="button" disabled={workflowBusy} onClick={() => void workflowAction(requestPath + "/confirm-payment")} className="sq-button">{workflowBusy ? "Saving…" : "Confirm receipt"}</button>}
          {onMessage && <button type="button" onClick={onMessage} className="sq-button sq-button--secondary">Message {isRequester ? "helper" : "requester"}</button>}
        </div>
      </>}
      {questStatus === "completed" && <>
        <h2>Quest complete</h2><p>The helper confirmed receiving the {reward} reward outside Busy Beaver.</p>
        {reviewEligible && !reviewed && <button type="button" onClick={() => { setWorkflowError(""); setReviewOpen(true); }} className="sq-button sq-button--secondary">Leave a review</button>}
        {reviewMessage && <p role="status">{reviewMessage}</p>}
      </>}
      {workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}
    </section>
  ) : null;

  const questDetails = <details className={showDeliveryView ? "active-quest-disclosure group border-t border-neutral-200" : "active-quest-disclosure mt-5 rounded-xl border border-[#BED8D4] bg-white p-3"}>
              <summary className={showDeliveryView ? "flex cursor-pointer list-none items-center justify-between gap-4 py-3 text-sm font-semibold" : "cursor-pointer text-sm font-bold"}>
        <span>{showDeliveryView ? selectedRequest.title : "Quest details"}
          {showDeliveryView && <span className="mt-1 block text-xs font-normal text-neutral-500">Instructions{isRequester ? ", locations" : ""}{selectedRequest.imageUrl ? " and photos" : ""}</span>}
        </span>
        {showDeliveryView && <span className="flex shrink-0 items-center gap-2">{isRequester && <span>${selectedRequest.reward}</span>}<span className="rotate-90 group-open:-rotate-90"><Icon name="chevron" size={15} /></span></span>}
      </summary>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">


                <div><dt className="text-xs font-bold uppercase text-slate-500">Posted</dt><dd className="mt-1 font-semibold">{selectedRequest.posted || "Posting time unavailable"}</dd></div>


                <div><dt className="text-xs font-bold uppercase text-slate-500">Deadline</dt><dd className="mt-1 font-semibold">{selectedRequest.end ? new Date(selectedRequest.end).toLocaleString() : "No deadline provided"}</dd></div>
                {showDeliveryView && isRequester && <div className="sm:col-span-2"><dt className="text-xs font-bold uppercase text-slate-500">Locations</dt><dd className="mt-1 break-words">{selectedRequest.pickup || selectedRequest.location}</dd>{selectedRequest.dropoff && <dd className="mt-1 break-words">{selectedRequest.dropoff}</dd>}</div>}
                <div><dt className="text-xs font-bold uppercase text-slate-500">Quest ID</dt><dd className="mt-1 break-all">{String(selectedRequest.id)}</dd></div>


              </dl>

              <section className="mt-5 grid gap-3">
                <p className="min-w-0 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-6">{selectedRequest.description}</p>
                <p className="text-sm"><span className="font-semibold">Category:</span> {selectedRequest.category}</p>
                {questImages.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{questImages.map((image, index) => <img key={image} src={image} alt={`Quest photo ${index + 1} of ${questImages.length}`} className="aspect-[4/3] w-full rounded-lg object-cover" loading="lazy" />)}</div>}
              </section>
              </details>;
  const participantContact = otherKerb && <section className={showDeliveryView ? "flex items-center justify-between gap-3 border-t border-neutral-200 pt-3.5" : "mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#BED8D4] bg-white p-4"}>
      <div className="flex min-w-0 items-center gap-2.5">
        <Avatar initials={(otherUser?.name ?? otherKerb).slice(0, 1).toUpperCase()} />
        <div className="min-w-0">
          {onViewUser ? <button type="button" onClick={() => onViewUser(otherKerb)} className="block max-w-full truncate text-left font-semibold hover:underline">{otherUser?.name ?? otherKerb}</button> : <p className="truncate font-semibold">{otherUser?.name ?? otherKerb}</p>}
          <p className="text-xs text-neutral-600">{isRequester ? (isDelivery ? "Delivery helper" : "Helper") : "Quest requester"}{otherUser?.rating != null && otherUser.reviewCount > 0 ? ` · ★ ${otherUser.rating.toFixed(1)} · ${otherUser.reviewCount} ${otherUser.reviewCount === 1 ? "review" : "reviews"}` : " · No reviews yet"}{isRequester && otherUser ? ` · ${otherUser.completedQuests} completed quests` : ""}</p>
        </div>
      </div>
      {(isRequester || isHelper) && onMessage && <button type="button" aria-label="Message participant" onClick={onMessage} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-neutral-200 hover:bg-neutral-100"><Icon name="chat" size={17} /></button>}
    </section>;

  return (


        <main className={"active-quest-shell isolate " + (showRouteMap ? "quest-navigation lg:grid lg:h-[calc(100dvh-64px)] lg:min-h-0 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-x-3 lg:p-3" : "quest-focus")}>
          <header className="active-quest-header relative z-[600] flex min-h-12 items-center justify-between gap-2 border-b border-neutral-200 px-4 text-neutral-950 lg:col-start-1 lg:row-start-1 lg:border lg:border-b-0 lg:rounded-t-xl lg:bg-white lg:px-4">
            <button type="button" onClick={onBack} className="flex min-h-10 items-center gap-2 text-sm font-semibold hover:underline"><Icon name="arrow" size={16} /> Back<span className="sr-only"> from quest details</span></button>
            <div className="flex items-center gap-1">
              {!navigatingDelivery && <button type="button" aria-controls="quest-route-map" aria-expanded={showMap} onClick={() => { setShowMap(!showMap); if (!showMap) setSheetState("default"); }} className="quest-map-toggle"><Icon name="map" size={19} />{showMap ? "Hide map" : "Show map"}</button>}
              {(isHelper || (isRequester && !showDeliveryView)) && otherKerb && onMessage && <button type="button" aria-label="Open quest chat" onClick={onMessage} className="grid h-10 w-10 place-items-center rounded-md hover:bg-neutral-100 lg:hidden"><Icon name="chat" size={17} /></button>}
              {canReportDelivery && (isRequester || isHelper) && <div ref={deliveryMenuRef} className="relative w-fit">
                  <button type="button" aria-label="Delivery options" aria-expanded={deliveryMenuOpen} onClick={() => setDeliveryMenuOpen(open => !open)} className="grid h-10 w-10 place-items-center rounded-md text-xl font-semibold hover:bg-neutral-100">⋯</button>
                  {deliveryMenuOpen && <div className="absolute right-0 top-11 z-[700] min-w-44 rounded-lg border border-[#BED8D4] bg-white p-1 shadow-lg">
                    {canCancelDelivery && <button type="button" disabled={actionBusy !== null} onClick={() => { setDeliveryMenuOpen(false); setCancelDialogOpen(true); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Cancel quest</button>}
                    <button type="button" onClick={() => { setDeliveryMenuOpen(false); setReportOpen(true); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold text-red-700 hover:bg-red-50">Report problem</button>
                  </div>}
                </div>}
            </div>
          </header>


          <section id="quest-route-map" hidden={!showRouteMap} style={{ "--quest-map-height": `${mapHeight}px` } as CSSProperties} className="quest-route-map relative h-[var(--quest-map-height)] min-h-[200px] border-b border-neutral-200 bg-[#e8eae0] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:h-full lg:min-h-0 lg:overflow-hidden lg:rounded-xl lg:border">


            <div


              ref={routeMapElement}


              className="absolute inset-0"


              aria-label={`${mode === "foot" ? "Walking" : mode === "cycling" ? "Cycling" : "Driving"} route to ${trackingDropoff ? "the drop-off location" : "the pickup location"} for ${selectedRequest.title}`}


            />


            {showDeliveryView && questStatus === "in_progress" && (isRequester
              ? <p className="pointer-events-none absolute left-4 top-3 z-[500] rounded-lg bg-white/95 px-3 py-2 text-xs font-semibold text-neutral-700 shadow-sm">{trackingDropoff ? "Drop-off" : "Pickup"}</p>
              : <button type="button" onClick={() => { setDirectionsCollapsed(false); requestDirections(); recenterRouteMap(); }} disabled={routeLoading} aria-label={`Open route to ${trackingDropoff ? "drop-off" : "pickup"}`} className="absolute left-4 top-3 z-[500] cursor-pointer rounded-lg bg-white px-3 py-2 text-xs font-semibold text-[#102A3A] shadow-sm transition hover:bg-white/90 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2081C3] disabled:cursor-wait disabled:opacity-75">{routeLoading ? "Finding route…" : trackingDropoff ? "Route to drop-off" : "Route to pickup"}</button>)}
            <button type="button" onClick={() => resizeMapTo(mapExpanded ? defaultMapHeight : Math.round(window.innerHeight * 0.72))} aria-label={mapExpanded ? "Shrink map" : "Expand map"} className="absolute right-4 top-3 z-[500] grid h-9 w-9 place-items-center rounded-lg bg-white text-xl text-neutral-700 shadow-sm lg:hidden"><span aria-hidden="true">{mapExpanded ? "−" : "⛶"}</span></button>
            {directionsCollapsed ? <button type="button" onClick={() => setDirectionsCollapsed(false)} className="absolute bottom-4 right-4 z-[500] rounded-lg border border-[#BED8D4] bg-white px-4 py-2.5 text-sm font-bold text-[#08679e] shadow-[0_1px_3px_rgba(0,0,0,0.08)]">Directions</button> : <div ref={directionsRef} className="absolute bottom-4 right-4 z-[500] w-[min(320px,calc(100%-32px))] rounded-lg border border-[#BED8D4] bg-white p-1.5 shadow-[0_1px_3px_rgba(0,0,0,0.08)]">


              <div className="mb-0.5 flex justify-end">
                <button type="button" onClick={() => setDirectionsCollapsed(true)} aria-label="Minimize directions" title="Minimize directions" className="grid h-4 w-4 place-items-center rounded text-slate-600 hover:bg-[#BED8D4]/40"><Icon name="minus" size={12} /></button>
              </div>

              <div className="flex gap-0.5 border-b border-[#BED8D4] pb-1">


                {transportModes.map((item) => (
                  <button key={item.id} type="button" onClick={() => setMode(item.id)} disabled={providerRetryUntil > Date.now()} aria-label={item.label} title={item.label} aria-pressed={mode === item.id}
                    className={`flex flex-1 items-center justify-center rounded-md px-1.5 py-1 disabled:cursor-wait disabled:opacity-50 ${mode === item.id ? "bg-[#2081C3] text-white" : "text-slate-600 hover:bg-[#BED8D4]/40"}`}>
                    <Icon name={item.icon} size={18} />
                  </button>
                ))}


              </div>


              <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1.5 px-0.5">
              <div className="min-w-0">


                {routeDetails ? (


                  <>


                    <p className="font-extrabold">~{formatRouteDuration(routeDetails.minutes)}</p>


                    <p className="mt-0.5 text-xs text-slate-500">{formatDistance(routeDetails.miles, distanceUnit)}</p>


                  </>


                ) : <p className={`text-xs ${routeError ? "text-slate-500" : "text-slate-600"}`}>{routeError || (routeBand === "outside" ? canRouteFromOwnLocation ? "Your location is outside the supported route radius." : "The deliverer is outside the supported route radius." : routeLoading ? "Finding directions…" : routeBand === "explicit" || routeBand === "automatic" ? "The route appears automatically on the map." : canRouteFromOwnLocation && !currentLocationResolved ? "Finding your location to show the route…" : canRouteFromOwnLocation ? "Allow location access to show the route." : isRequester && questStatus === "in_progress" && !sharedAcceptorLocation ? "Waiting for a shared location…" : routeBand === "unavailable" ? "Directions are temporarily unavailable." : "Waiting for a valid location…")}</p>}
                {routeBand === "outside" && routeDistanceKm != null && <p className="text-xs text-slate-600">{(routeDistanceKm / 1.609344).toFixed(1)} mi straight-line · automatic routing is available within {Math.round(ROUTING_CONFIG.localAreaKm / 1.609344)} mi.</p>}
                {canRouteFromOwnLocation && currentPositionMetadata && <p className="text-[10px] text-slate-500">{Date.now() - currentPositionMetadata.at < 60_000 ? "GPS connected" : "GPS signal stale"} · ±{Math.round(currentPositionMetadata.accuracy)} m · updated {new Date(currentPositionMetadata.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>}
                {canRouteFromOwnLocation && <p className="text-[10px] text-slate-500">Directions use the public OSRM service, which logs route requests. The requester sees your location only when live sharing is enabled.</p>}
                {canRouteFromOwnLocation && locationSharingEnabled && lastLocationSyncAt && <p className="text-[10px] text-slate-500">Shared location updated {new Date(lastLocationSyncAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>}
                {locationSyncError && <p role="status" className="text-[10px] text-amber-800">{locationSyncError}</p>}
                {locationError && <p className="mt-1 text-[10px] text-slate-500">{locationError}</p>}
                {canRouteFromOwnLocation && !currentUserLocation && currentLocationResolved && !privateNavigationEnabled && <button type="button" onClick={() => setPrivateNavigationEnabled(true)} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline">Use my location for directions</button>}
                {isHelper && questStatus === "in_progress" && <button type="button" onClick={() => void toggleLocationSharing()} disabled={locationSharingBusy} aria-pressed={locationSharingEnabled} className="mt-1 text-left text-[10px] font-semibold text-[#08679e] underline disabled:opacity-60">{locationSharingBusy ? "Updating location sharing…" : locationSharingEnabled ? "Stop sharing my location" : "Share my live location with the requester"}</button>}
                {isRequester && questStatus === "in_progress" && !locationSharingEnabled && <p className="mt-1 text-[10px] text-slate-500">The acceptor has not enabled location sharing.</p>}
                {isRequester && questStatus === "in_progress" && locationSharingEnabled && !sharedAcceptorLocation && <p className="mt-1 text-[10px] text-slate-500">Waiting for the acceptor’s next location update.</p>}
                {isRequester && questStatus === "in_progress" && locationSharingEnabled && sharedAcceptorLocation && sharedAcceptorUpdatedAt && <p className={`mt-1 text-[10px] ${sharedAcceptorFresh ? "text-emerald-700" : "text-amber-800"}`}>{sharedAcceptorFresh ? "Live location" : "Last known location · updates are stale"} · updated {new Date(sharedAcceptorUpdatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>}
                {isRequester && questStatus === "in_progress" && trackingDropoff && sharedAcceptorLocation && <p className="mt-1 text-[10px] font-medium text-[#08679e]">Tracking the acceptor toward the drop-off location.</p>}
                {questStatus === "in_progress" && routeError && routeOrigin && routeDestination && routeBand !== "outside" && noRouteFailure.current?.targetKey !== activeRouteKey && <button type="button" onClick={requestDirections} disabled={routeLoading || providerRetryUntil > Date.now()} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline disabled:opacity-50">{providerRetryUntil > Date.now() ? "Routing service busy — wait before retrying" : "Try directions again"}</button>}
                {isRequester && questStatus === "in_progress" && sharedAcceptorLocation && !acceptorInViewport && !showDistantAcceptor && <button type="button" onClick={showAcceptorOnMap} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline">Show acceptor on map</button>}
                {isRequester && questStatus === "in_progress" && locationSharingEnabled && <button type="button" onClick={() => setAcceptorFollowMode(!followAcceptor)} disabled={!sharedAcceptorLocation} aria-pressed={followAcceptor} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline disabled:opacity-50">{followAcceptor ? "Stop following acceptor" : "Follow acceptor"}</button>}

                {(!isDelivery || !trackingDropoff) && <p className="mt-1 truncate text-[10px] text-slate-600" title={selectedRequest.pickup || selectedRequest.location || "Location shown on the map"}><span className="font-semibold text-slate-700">Pickup:</span> {selectedRequest.pickup || selectedRequest.location || "Location shown on the map"}</p>}
                {(!isDelivery || trackingDropoff) && <p className="truncate text-[10px] text-slate-600" title={selectedRequest.dropoff || "Not specified"}><span className="font-semibold text-slate-700">Drop-off:</span> {selectedRequest.dropoff || "Not specified"}</p>}


              </div>


              {googleDirectionsUrl ? <a aria-label="Open directions in Google Maps" className="self-center text-right text-[10px] font-bold text-[#2081C3] hover:underline" href={googleDirectionsUrl} target="_blank" rel="noreferrer">Open in Google Maps</a> : <span className="self-center text-right text-[10px] text-slate-400">Directions unavailable</span>}


              </div>


            </div>}


            <div className="absolute bottom-4 left-4 z-[500] overflow-hidden rounded-md border border-[#BED8D4] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08)]">


              <button


                onClick={() => { followLocationRef.current = false; setFollowLocation(false); setAcceptorFollowMode(false); setShowDistantAcceptor(false); routeMap.current?.zoomIn(); }}


                className="grid h-9 w-9 place-items-center border-b border-[#BED8D4] text-lg hover:bg-[#BED8D4]/25"


                aria-label="Zoom route in"


              >


                +


              </button>


              <button


                onClick={() => { followLocationRef.current = false; setFollowLocation(false); setAcceptorFollowMode(false); setShowDistantAcceptor(false); routeMap.current?.zoomOut(); }}


                className="grid h-9 w-9 place-items-center text-lg hover:bg-[#BED8D4]/25"


                aria-label="Zoom route out"


              >


                −


              </button>

              <button type="button" onClick={recenterRouteMap} disabled={!routeOrigin && !routeDestination} title={routeOrigin ? canRouteFromOwnLocation ? "Recenter and follow your location" : "Recenter and follow the acceptor" : "Recenter on quest location"} aria-label={routeOrigin ? "Recenter and follow location" : "Recenter map"} aria-pressed={canRouteFromOwnLocation ? followLocation : isRequester ? followAcceptor : undefined} className="grid h-9 w-9 place-items-center border-t border-[#BED8D4] text-[#08679e] hover:bg-[#BED8D4]/25 disabled:opacity-40"><Icon name="location" size={17} /></button>


            </div>

            <button
              type="button"
              aria-label={`Resize route map, currently ${mapHeight} pixels tall`}
              title="Drag to resize map; use arrow keys to adjust"
              onPointerDown={onMapResizePointerDown}
              onPointerMove={onMapResizePointerMove}
              onPointerUp={() => { mapResizeStart.current = null; }}
              onPointerCancel={() => { mapResizeStart.current = null; }}
              onKeyDown={event => {
                if (event.key === "ArrowUp") { event.preventDefault(); resizeMapTo(mapHeight + 40); }
                if (event.key === "ArrowDown") { event.preventDefault(); resizeMapTo(mapHeight - 40); }
                if (event.key === "Home") { event.preventDefault(); resizeMapTo(minMapHeight); }
                if (event.key === "End") { event.preventDefault(); resizeMapTo(maxMapHeight); }
              }}
              className="absolute bottom-0 left-1/2 z-[501] flex h-5 w-20 -translate-x-1/2 touch-none items-center justify-center rounded-t-lg border border-b-0 border-[#BED8D4] bg-white/95 shadow-sm cursor-row-resize lg:hidden"
            >
              <span aria-hidden="true" className="h-1 w-9 rounded-full bg-slate-400" />
            </button>


          </section>





          <div className="quest-details-sheet mx-auto min-w-0 max-w-4xl px-4 pb-3 pt-4 lg:col-start-1 lg:row-start-1 lg:mx-0 lg:mt-12 lg:min-h-0 lg:max-w-none lg:overflow-y-auto lg:overscroll-contain lg:border lg:border-t-0 lg:border-neutral-200 lg:rounded-b-xl lg:bg-white lg:px-4" aria-label="Quest details" data-sheet-state={sheetState}>

            <button type="button" className="quest-sheet-handle lg:hidden" aria-label={sheetState === "expanded" ? "Collapse quest details" : sheetState === "default" ? "Expand quest details" : "Open quest details"} aria-expanded={sheetState === "expanded"} onPointerDown={event => { sheetDragMoved.current = false; sheetDragStart.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerUp={event => { if (sheetDragStart.current == null) return; const delta = event.clientY - sheetDragStart.current; sheetDragStart.current = null; if (Math.abs(delta) > 28) { sheetDragMoved.current = true; setSheetState(delta < 0 ? "expanded" : "collapsed"); } }} onClick={event => { if (sheetDragMoved.current) { event.preventDefault(); sheetDragMoved.current = false; return; } setSheetState(state => state === "collapsed" ? "default" : state === "default" ? "expanded" : "default"); }}><span aria-hidden="true" /></button>


            <section className="flex min-h-full flex-col">


              {!showDeliveryView && <div className="quest-summary grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-3">


                <div className="flex min-w-0 flex-1 items-center gap-4">


                  <div className="min-w-0">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{selectedRequest.category}</p>
                    <h1 className="quest-title [overflow-wrap:anywhere]">{selectedRequest.title}</h1>
                    <p className="mt-1 text-sm text-slate-500">
                      Posted by{" "}
                      {selectedRequest.requester && onViewUser ? (
                        <button type="button" onClick={() => { if (selectedRequest.requester) onViewUser(selectedRequest.requester); }} className="font-semibold text-[var(--sq-link)] underline underline-offset-2 [overflow-wrap:anywhere]">
                          {selectedRequest.poster}
                        </button>
                      ) : selectedRequest.poster}{" "}
                      <span className="whitespace-nowrap">{selectedRequest.requesterRating != null ? `(${selectedRequest.requesterRating.toFixed(1)} / 5)` : "(No ratings yet)"}</span>
                    </p>

                  </div>


                </div>


                <div className="grid justify-items-end gap-1.5 text-right">
                  <p className="quest-reward whitespace-nowrap">${selectedRequest.reward}</p>
                  {!settlement && <p className="quest-state-label capitalize">
                    {selectedRequest.expired && questStatus === "open" ? "expired" : questStatus.replaceAll("_", " ")}
                  </p>}
                </div>
                {settlement && <div className="col-span-2">{settlement}</div>}
                <div className="quest-standard-details col-span-2 grid gap-2 text-sm">
                  {selectedRequest.description?.trim() && selectedRequest.description.trim() !== selectedRequest.title?.trim() && (
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">{selectedRequest.description}</p>
                  )}
                  {selectedRequest.end && <p className="text-slate-600"><span className="font-semibold">Deadline:</span> <time dateTime={selectedRequest.end}>{due}</time></p>}
                </div>
                {(!isDelivery || !selectedRequest.deliveryStage) && <div className="quest-location-summary col-span-2 grid gap-2 rounded-xl border border-[#BED8D4] bg-[var(--sq-surface-soft)] p-3 text-sm">
                  <p className="min-w-0 break-words"><span className="font-bold text-slate-600">{isDelivery || (selectedRequest.dropoff && selectedRequest.dropoff !== selectedRequest.pickup) ? "Pickup:" : "Location:"}</span> {selectedRequest.pickup || selectedRequest.location || "Location shown on the map"}</p>
                  {(isDelivery || (selectedRequest.dropoff && selectedRequest.dropoff !== (selectedRequest.pickup || selectedRequest.location))) && <p className="min-w-0 break-words"><span className="font-bold text-slate-600">Drop-off:</span> {selectedRequest.dropoff || deliveryPreviewText(selectedRequest.deliveryPreview)}</p>}
                </div>}

                {selectedRequest.imageUrl && <img src={selectedRequest.imageUrl} alt="Quest reference photo" className="col-span-2 max-h-48 max-w-full rounded-lg object-contain" />}

                {!["open", "cancelled", "disputed", "expired"].includes(questStatus) && <section className="active-quest-lifecycle col-span-2 border-t border-neutral-200 pt-4" aria-label="Quest progress">
                  <h2 className="mb-3 text-sm font-semibold">Quest progress</h2>
                  <ol className="grid grid-cols-4 gap-2 text-xs sm:text-sm">
                    {["Accepted", "Working", "Review", "Payment"].map((label, index) => <li key={label} aria-current={index === lifecyclePhase ? "step" : undefined} className={`active-quest-lifecycle-step ${index === lifecyclePhase ? "is-current" : index < lifecyclePhase ? "is-complete" : "is-upcoming"}`}>
                      <span aria-hidden="true" className="active-quest-lifecycle-dot">{index < lifecyclePhase ? "✓" : index + 1}</span><span>{label}</span>
                    </li>)}
                  </ol>
                </section>}


                {stageError && !actionBusy && <p role="alert" className="mr-2 text-sm text-red-700">{stageError}</p>}
                {isRequester && (questStatus === "open" || (isExpiredQuest && graceRemainingMs > 0)) && <div ref={manageMenuRef} className="relative"><button type="button" aria-label="Quest management" aria-expanded={manageMenuOpen} onClick={() => setManageMenuOpen(open => !open)} className="grid h-10 w-10 place-items-center rounded-md border border-[#BED8D4] text-xl font-bold hover:bg-[#E5F1F3]">⋯</button>{manageMenuOpen && <div className="absolute right-0 top-11 z-20 min-w-40 rounded-lg border border-[#BED8D4] bg-white p-1 shadow-lg">{isExpiredQuest ? <><button type="button" onClick={() => { setManageMenuOpen(false); setWorkflowError(""); setExtendDeadlineOpen(true); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Extend deadline</button><button type="button" onClick={() => { setManageMenuOpen(false); onEdit?.(); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Repost quest</button></> : <button type="button" onClick={() => { setManageMenuOpen(false); onEdit?.(); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Edit quest</button>}<button type="button" onClick={() => { setManageMenuOpen(false); onDelete?.(); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold text-red-700 hover:bg-red-50">Delete quest</button></div>}</div>}
                {!isRequester && !isHelper && questStatus === "open" && !selectedRequest.expired && <div className="quest-invitation col-span-2">
                  {activeAcceptedQuestCount >= 3 ? <>
                    <p>You have three active quests. Finish one before accepting another.</p>
                    <button type="button" className="sq-button sq-button--secondary" onClick={onViewActivity}>View activity</button>
                  </> : <button type="button" className="sq-button" onClick={() => { setAcceptError(""); acceptDialog.current?.showModal(); }}>Review and accept</button>}
                </div>}
                {!isDelivery && questStatus === "in_progress" && <div className="col-span-2">
                  {isHelper && stage < 3 && <button type="button" disabled={actionBusy !== null || workflowBusy} onClick={() => { void advanceQuest(); }} className="sq-button">
                    {actionBusy === "progress" ? "Saving…" : stage === 1 ? "Start working" : "Mark work finished"}
                  </button>}
                  {isRequester && <button type="button" onClick={() => { setWorkflowError(""); setCompletionOpen(true); }} className="sq-button">Mark as complete</button>}
                </div>}
              </div>}

              {showDeliveryView && <DeliveryProgress key={String(selectedRequest.id)} quest={selectedRequest}
                requester={isRequester} helper={isHelper} currentKerb={currentKerb} now={countdownNow} onRefresh={onComplete}
                onQuestUpdate={onQuestUpdate}
                nextStep={settlement} contact={participantContact} details={questDetails}
                route={routeDetails ? { distance: formatDistance(routeDetails.miles, distanceUnit), duration: formatRouteDuration(routeDetails.minutes), mode: mode === "foot" ? "Walking" : mode === "cycling" ? "Cycling" : "Driving" } : undefined}
                getLocation={() => {
                  const fix = latestPickupFix.current;
                  if (!fix || Date.now() - fix.at > 30_000) return null;
                  return { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy };
                }} />}

              {isExpiredQuest && isRequester && <section className="mt-4 rounded-lg border border-[#BED8D4] bg-white p-4 text-sm">
                <p className="font-semibold text-slate-700">{selectedRequest.lastCancellation?.role === "acceptor" ? "The acceptor cancelled. Your quest has expired." : "Your quest has expired."}</p>
                <p className="mt-1 text-slate-600">Extend your deadline to make this quest available again. {graceRemainingMs > 0 ? `This quest will be automatically removed in ${Math.floor(graceRemainingMs / 3_600_000)}h ${Math.floor((graceRemainingMs % 3_600_000) / 60_000)}m.` : "This quest is being archived."}</p>
                {graceRemainingMs > 0 && <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => { setWorkflowError(""); setExtendDeadlineOpen(true); }} className="rounded-md bg-[#2081C3] px-4 py-2 font-bold text-white">Extend deadline</button><button type="button" onClick={() => onEdit?.()} className="rounded-md border border-[#BED8D4] px-4 py-2 font-bold">Repost quest</button><button type="button" onClick={() => onDelete?.()} className="rounded-md border border-red-200 px-4 py-2 font-bold text-red-700">Delete quest</button></div>}
              </section>}

              {isRequester && questStatus === "open" && selectedRequest.lastCancellation?.role === "acceptor" && <p className="mt-3 rounded-lg bg-[#EAF3F2] p-3 text-sm text-[#08679e]">The acceptor cancelled. Your quest has been reopened.</p>}



              {(isRequester || isHelper) && <section className={showDeliveryView && questStatus === "in_progress" && !workflowError ? "contents" : "mt-5 grid gap-4 border-t border-[#BED8D4] pt-5"}>
                {cancelDialogOpen && <div className="fixed inset-0 z-[1000] grid place-items-center bg-[#102A3A]/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && actionBusy !== "cancel") setCancelDialogOpen(false); }}><section role="dialog" aria-modal="true" aria-labelledby="cancel-quest-title" className="w-full max-w-lg rounded-2xl border border-[#BED8D4] bg-[#F7F9F9] p-6 shadow-xl"><div className="mb-4 flex items-center justify-between"><h2 id="cancel-quest-title" className="text-xl font-extrabold">Cancel quest</h2><button type="button" disabled={actionBusy === "cancel"} onClick={() => setCancelDialogOpen(false)} aria-label="Close cancellation form" className="rounded-md p-2 hover:bg-[#BED8D4]/40 disabled:opacity-50"><Icon name="x" size={20} /></button></div><p className="text-sm text-slate-600">{isHelper ? "Your assignment will be cancelled. If the quest is eligible and its deadline is still open, it will return to the marketplace." : "This will cancel the quest for its current acceptor."}</p><form className="mt-4 grid gap-3" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); void cancelQuest(String(values.get("reason") ?? "").trim()); }}><label className="grid gap-1 text-sm font-semibold">Reason for cancellation<textarea name="reason" required minLength={3} maxLength={500} className="min-h-24 resize-none rounded-md border border-[#BED8D4] bg-white p-3 font-normal" placeholder="Briefly explain why you’re cancelling." /></label>{stageError && <p role="alert" className="text-sm text-red-700">{stageError}</p>}<div className="flex justify-end gap-2"><button type="button" disabled={actionBusy === "cancel"} onClick={() => setCancelDialogOpen(false)} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold">Keep quest</button><button type="submit" disabled={actionBusy === "cancel"} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{actionBusy === "cancel" ? "Cancelling…" : "Confirm cancellation"}</button></div></form></section></div>}
                {completionOpen && questStatus === "in_progress" && isRequester && createPortal(<div className="fixed inset-0 z-[9999] grid place-items-center bg-[#102A3A]/55 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !workflowBusy && !completionImageUploading) { setCompletionOpen(false); setWorkflowError(""); } }}>
                  <section role="dialog" aria-modal="true" aria-labelledby="completion-dialog-title" className="relative max-h-[min(90vh,720px)] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#BED8D4] bg-[#F7F9F9] p-6 shadow-2xl">
                    <button type="button" onClick={() => { setCompletionOpen(false); setWorkflowError(""); }} disabled={workflowBusy} aria-label="Close completion form" className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full text-xl text-slate-600 hover:bg-[#E5F1F3] disabled:opacity-50">×</button>
                    <h2 id="completion-dialog-title" className="pr-10 text-xl font-extrabold">Mark quest complete</h2>
                    <p className="mt-1 text-sm text-slate-600">Add a receipt photo or notes about the completed work. You can still arrange the external reward separately.</p>
                    <form onSubmit={submitCompletion} className="mt-5 grid gap-3">
                      <label className="grid gap-1 text-sm font-semibold">Receipt photo (optional)<input type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" onChange={async event => {
                        const file = event.currentTarget.files?.[0];
                        setCompletionImageId(""); setCompletionImageName(""); setWorkflowError("");
                        if (!file) return;
                        setCompletionImageUploading(true);
                        try {
                          const uploaded = await uploadImage(file, "completion");
                          setCompletionImageId(uploaded.id); setCompletionImageName(file.name);
                        } catch (reason) { setWorkflowError(reason instanceof Error ? reason.message : "Could not upload that image."); event.currentTarget.value = ""; }
                        finally { setCompletionImageUploading(false); }
                      }} className="rounded-md border border-[#BED8D4] bg-white p-3 font-normal" />{completionImageUploading && <span className="text-xs font-normal text-slate-500">Uploading image…</span>}{completionImageName && <span className="text-xs font-normal text-slate-600">Selected: {completionImageName}</span>}</label>
                      <label className="grid gap-1 text-sm font-semibold">Completion notes<textarea name="evidence" required maxLength={150} placeholder="Describe the completed work." className="min-h-20 resize-none rounded-md border border-[#BED8D4] bg-white p-3 font-normal" /><span className="text-xs font-normal text-slate-500">Up to 150 characters</span></label>
                      {workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}
                      <button disabled={workflowBusy || completionImageUploading} className="mt-1 w-full rounded-md bg-[#2081C3] px-4 py-3 text-sm font-bold text-white disabled:opacity-60">{completionImageUploading ? "Uploading image…" : workflowBusy ? "Saving…" : "Mark as complete"}</button>
                    </form>
                  </section>
                </div>, document.body)}
                {extendDeadlineOpen && isRequester && isExpiredQuest && createPortal(<div className="fixed inset-0 z-[10000] grid place-items-center bg-[#102A3A]/55 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !workflowBusy) setExtendDeadlineOpen(false); }}>
                  <section role="dialog" aria-modal="true" aria-labelledby="extend-deadline-title" className="w-full max-w-lg rounded-2xl border border-[#BED8D4] bg-[#F7F9F9] p-6 shadow-2xl">
                    <div className="mb-4 flex items-center justify-between"><h2 id="extend-deadline-title" className="text-xl font-extrabold">Extend quest deadline</h2><button type="button" disabled={workflowBusy} onClick={() => setExtendDeadlineOpen(false)} aria-label="Close deadline extension" className="grid h-9 w-9 place-items-center rounded-full text-xl text-slate-600 hover:bg-[#E5F1F3] disabled:opacity-50">×</button></div>
                    <p className="text-sm text-slate-600">Set a new future deadline to reopen this quest on the marketplace.</p>
                    <form onSubmit={extendExpiredQuest} className="mt-4 grid gap-3"><label className="grid gap-1 text-sm font-semibold">New deadline<input name="end" type="datetime-local" required min={new Date(countdownNow + 60_000 - new Date(countdownNow).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)} className="rounded-md border border-[#BED8D4] bg-white p-3 font-normal" /></label>{workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}<div className="flex justify-end gap-2"><button type="button" disabled={workflowBusy} onClick={() => setExtendDeadlineOpen(false)} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold">Cancel</button><button type="submit" disabled={workflowBusy} className="rounded-lg bg-[#2081C3] px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{workflowBusy ? "Saving…" : "Extend deadline"}</button></div></form>
                  </section>
                </div>, document.body)}
                {!settlement && workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}
                {!isDelivery && ["in_progress", "pending_review", "awaiting_payment"].includes(questStatus) && <button type="button" disabled={actionBusy !== null} onClick={() => setCancelDialogOpen(true)} className="quest-secondary-action">Cancel quest</button>}
                {questStatus !== "disputed" && questStatus !== "cancelled" && questStatus !== "completed" && <div className="grid gap-3">
                  {!isDelivery && <button type="button" onClick={() => setReportOpen(true)} className="quest-secondary-action">Report problem</button>}
                  {reportOpen && createPortal(<div className="fixed inset-0 z-[10001] grid place-items-center bg-[#102A3A]/55 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !workflowBusy) setReportOpen(false); }}>
                    <section role="dialog" aria-modal="true" aria-labelledby="report-problem-title" className="w-full max-w-lg rounded-2xl border border-red-200 bg-[#F7F9F9] p-6 shadow-2xl">
                      <div className="mb-4 flex items-center justify-between gap-3"><h2 id="report-problem-title" className="text-xl font-extrabold">Report a problem with this quest</h2><button type="button" disabled={workflowBusy} onClick={() => setReportOpen(false)} aria-label="Close report form" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-xl text-slate-600 hover:bg-[#E5F1F3] disabled:opacity-50">×</button></div>
                      {isDelivery && deliveryStep >= 3 && <p className="mb-4 text-sm text-slate-600">Use quest chat to coordinate returning the item or agree on another resolution.</p>}
                      <form onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); void workflowAction(`/api/requests/${selectedRequest.id}/disputes`, { reason: values.get("reason"), description: values.get("description"), evidence: values.get("evidence") }, () => setReportOpen(false)); }} className="grid gap-3">
                        <select name="reason" required defaultValue="" className="rounded-md border border-[#BED8D4] bg-white p-3 text-sm"><option value="" disabled>Choose a reason</option>{["Requester failed to pay", "Completer failed to complete the quest", "Quest requirements were misrepresented", "Payment amount was incorrect", "Harassment or inappropriate behavior", "Other"].map(reason => <option key={reason}>{reason}</option>)}</select>
                        <textarea name="description" required maxLength={2000} placeholder="Describe the issue" className="min-h-24 resize-none rounded-md border border-[#BED8D4] bg-white p-3 text-sm" />
                        <textarea name="evidence" maxLength={4000} placeholder="Evidence notes (text only)" className="min-h-16 resize-none rounded-md border border-[#BED8D4] bg-white p-3 text-sm" />
                        {workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}
                        <div className="flex justify-end gap-2"><button type="button" disabled={workflowBusy} onClick={() => setReportOpen(false)} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold disabled:opacity-50">Cancel</button><button disabled={workflowBusy} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{workflowBusy ? "Submitting…" : "Open a dispute"}</button></div>
                      </form>
                    </section>
                  </div>, document.body)}
                </div>}
              </section>}

              {reviewOpen && questStatus === "completed" && reviewEligible && !reviewed && createPortal(<div className="fixed inset-0 z-[10003] grid place-items-center bg-[#102A3A]/55 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !workflowBusy) setReviewOpen(false); }}>
                <section role="dialog" aria-modal="true" aria-labelledby="quest-review-title" className="max-h-[min(92dvh,850px)] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#BED8D4] bg-[#F7F9F9] p-5 shadow-2xl sm:p-7">
                  <div className="mb-5 flex justify-end"><button type="button" onClick={() => setReviewOpen(false)} aria-label="Close review" className="rounded-full px-2 text-2xl leading-none text-slate-500 hover:bg-[#E5F1F3]">×</button></div>
                  <form onSubmit={submitReview} className="grid gap-5">
                    <div className="text-center"><div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-[#E5F1F3] text-3xl text-[#08679e]"><Icon name="user" size={28} /></div><h2 id="quest-review-title" className="mt-3 text-2xl font-extrabold">How was your experience?</h2><p className="mt-1 text-slate-500">{selectedRequest.title ?? selectedRequest.description}</p><p className="text-sm text-slate-500">Reviewing {otherUser?.name ?? otherKerb}</p>
                      <div role="radiogroup" aria-label="Rating from one to five stars" className="mt-4 flex justify-center gap-2">{[1, 2, 3, 4, 5].map(value => <button key={value} ref={element => { reviewStarRefs.current[value - 1] = element; }} type="button" role="radio" aria-checked={reviewRating === value} aria-label={`${value} ${value === 1 ? "star" : "stars"}`} onKeyDown={event => { if (["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown", "Home", "End"].includes(event.key)) { event.preventDefault(); const next = event.key === "Home" ? 1 : event.key === "End" ? 5 : Math.max(1, Math.min(5, value + (["ArrowRight", "ArrowUp"].includes(event.key) ? 1 : -1))); setReviewRating(next); reviewStarRefs.current[next - 1]?.focus(); } }} onClick={() => setReviewRating(value)} className={`text-4xl transition hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2081C3] ${value <= reviewRating ? "text-amber-400" : "text-slate-300"}`}>★</button>)}</div>
                      {reviewRating > 0 && <p className="mt-1 font-semibold text-slate-700">{["", "Poor", "Fair", "Good", "Very good", "Excellent"][reviewRating]}</p>}
                    </div>
                    <hr className="border-[#BED8D4]" />
                    <fieldset><legend className="mb-3 text-lg font-bold">What stood out?</legend><div className="flex flex-wrap gap-2">{(isRequester ? ["On time", "Good communication", "Followed instructions", "Reliable", "Quality work"] : ["Clear instructions", "Responsive", "Respectful", "Fair reward", "Prompt payment"]).map(tag => { const active = reviewTags.includes(tag); return <button type="button" key={tag} aria-pressed={active} onClick={() => setReviewTags(current => active ? current.filter(value => value !== tag) : [...current, tag])} className={`rounded-full border px-4 py-2 text-sm font-semibold transition ${active ? "border-[#2081C3] bg-[#E5F1F3] text-[#08679e]" : "border-[#BED8D4] bg-white text-slate-600 hover:border-[#2081C3]"}`}>{active && <span aria-hidden="true">✓　</span>}{tag}</button>; })}</div></fieldset>
                    <label className="grid gap-2 text-lg font-bold">Leave a review <span className="text-sm font-normal text-slate-500">Optional</span><textarea name="text" maxLength={500} placeholder="Share your experience…" className="min-h-28 resize-none rounded-xl border border-[#BED8D4] bg-white p-4 text-base font-normal" /><span className="text-right text-sm font-normal text-slate-500">Up to 500 characters</span></label>
                    <p className="rounded-lg bg-white p-3 text-sm text-slate-600"><span className="mr-2" aria-hidden="true">🔒</span>Your review stays private until both of you submit a review or 14 days have passed.</p>
                    {workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}
                    <button disabled={workflowBusy || reviewRating < 1} className="w-full rounded-full bg-[#102A3A] px-5 py-3 font-bold text-white disabled:opacity-50">{workflowBusy ? "Saving…" : "Submit review"}</button>
                    <button type="button" onClick={() => setReviewOpen(false)} className="mx-auto px-4 py-1 font-semibold text-slate-500 hover:text-slate-800">Maybe later</button>
                  </form>
                </section>
              </div>, document.body)}


            </section>






          </div>
          <dialog ref={acceptDialog} className="quest-accept-dialog" aria-labelledby="accept-quest-title" onCancel={event => { if (accepting) event.preventDefault(); }} onClick={event => { if (event.target === event.currentTarget && !accepting) acceptDialog.current?.close(); }}>
            <form onSubmit={confirmAcceptance}>
              <h2 id="accept-quest-title">Accept this quest?</h2>
              <p>{selectedRequest.title}</p>
              <dl>
                <div><dt>Reward</dt><dd>{reward}{paymentMethod ? " via " + paymentMethod : ""}</dd></div>
                {due && <div><dt>Due</dt><dd>{due}</dd></div>}
                <div><dt>{isDelivery ? "Pickup" : "Location"}</dt><dd>{selectedRequest.pickup || selectedRequest.location}</dd></div>
                {isDelivery && <div><dt>Drop-off</dt><dd>{selectedRequest.dropoff || deliveryPreviewText(selectedRequest.deliveryPreview)}</dd></div>}
              </dl>
              <p className="quest-next-note">You’ll be assigned the quest and can message the requester. Arrange the reward directly with them.</p>
              {acceptError && <p role="alert" className="text-red-700">{acceptError}</p>}
              <div className="quest-next-actions">
                <button type="button" autoFocus disabled={accepting} className="sq-button sq-button--secondary" onClick={() => acceptDialog.current?.close()}>Keep browsing</button>
                <button type="submit" disabled={accepting || questStatus !== "open" || Boolean(selectedRequest.expired) || activeAcceptedQuestCount >= 3} className="sq-button">{accepting ? "Accepting…" : "Accept quest"}</button>
              </div>
            </form>
          </dialog>
        </main>


  );
}
