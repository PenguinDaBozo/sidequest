import { apiFetch } from "../api";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, FormEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";


import L from "leaflet";


import Icon from "../components/Icon";
import useDismissible from "../hooks/useDismissible";
import Avatar from "../components/Avatar";
import DeliveryProgress, { deliveryPreviewText, deliveryStages } from "../components/DeliveryProgress";




import { MAP_TILE_URL, MAP_TILE_OPTIONS } from "../data/requests";


import type { Request } from "../data/requests";
import { uploadImage } from "../data/imageUpload";
import { classifyRoutingDistance, haversineDistanceKm, type RoutingBand } from "../data/routingPolicy.mjs";


type TransportMode = "foot" | "driving" | "cycling";

const configuredAutoRouteKm = Number(import.meta.env.VITE_AUTO_ROUTE_MAX_KM ?? 2);
const configuredLocalAreaKm = Number(import.meta.env.VITE_LOCAL_DELIVERY_MAX_KM ?? 5);
const configuredDistanceBufferKm = Number(import.meta.env.VITE_ROUTE_DISTANCE_BUFFER_KM ?? 0.1);
const ROUTING_CONFIG = {
  autoRouteKm: Number.isFinite(configuredAutoRouteKm) && configuredAutoRouteKm > 0 ? configuredAutoRouteKm : 2,
  localAreaKm: Number.isFinite(configuredLocalAreaKm) && configuredLocalAreaKm > configuredAutoRouteKm ? configuredLocalAreaKm : 5,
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

function initialQuestMapHeight() {
  return Math.max(200, Math.min(280, Math.round(window.innerHeight * 0.29)));
}


type Props = { selectedRequest: Request; stage: 1 | 2 | 3; setStage: (stage: 1 | 2 | 3) => void; currentKerb: string; activeAcceptedQuestCount: number; onBack: () => void; onComplete: () => void; onCancelled: (status?: string, cancellation?: Request["lastCancellation"]) => void; onAccept?: () => void; onEdit?: () => void; onDelete?: () => void; onViewUser?: (kerb: string) => void; onMessage?: () => void };


export default function ActiveQuest({selectedRequest, stage, setStage, currentKerb, activeAcceptedQuestCount, onBack, onComplete, onCancelled, onAccept, onEdit, onDelete, onViewUser, onMessage}: Props) {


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
  const [sharedAcceptorLocation, setSharedAcceptorLocation] = useState<L.LatLngTuple | null>(initialSharedLocation && isValidLocation(initialSharedLocation) && Number.isFinite(initialSharedLocationAge) && initialSharedLocationAge >= 0 && initialSharedLocationAge < 120_000 ? initialSharedLocation : null);
  const [locationSharingEnabled, setLocationSharingEnabled] = useState(Boolean(selectedRequest.locationSharingEnabled));
  const [locationSharingBusy, setLocationSharingBusy] = useState(false);
  const [followAcceptor, setFollowAcceptor] = useState(false);
  const [currentLocationResolved, setCurrentLocationResolved] = useState(false);

  const [directionsCollapsed, setDirectionsCollapsed] = useState(true);
  const [mapHeight, setMapHeight] = useState(() => initialQuestMapHeight());
  const mapResizeStart = useRef<{ y: number; height: number } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);
  const manageMenuRef = useDismissible<HTMLDivElement>(manageMenuOpen, () => setManageMenuOpen(false), "global-popover");
  const directionsRef = useDismissible<HTMLDivElement>(!directionsCollapsed, () => setDirectionsCollapsed(true), "global-popover");


  const [routeError, setRouteError] = useState("");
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
  const deliveryStep = selectedRequest.deliveryStage ? deliveryStages.indexOf(selectedRequest.deliveryStage) : -1;
  const canCancelDelivery = isDelivery && questStatus === "in_progress" && deliveryStep >= 0 && deliveryStep < 3;
  const canReportDelivery = isDelivery && ["in_progress", "pending_review", "awaiting_payment", "payment_sent"].includes(questStatus);
  const latestPickupFix = useRef<{ lat: number; lng: number; accuracy: number; at: number } | null>(null);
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
  const routeOrigin = questStatus === "in_progress" ? (isHelper ? currentUserLocation : isRequester ? sharedAcceptorLocation : null) : null;
  const routeDistanceKm = routeOrigin && routeDestination ? haversineDistanceKm(routeOrigin, routeDestination) : null;
  const activeRouteKey = routeDestination ? `${selectedRequest.id}:${mode}:${routeDestination[0].toFixed(6)}:${routeDestination[1].toFixed(6)}` : "";
  const directionsRequested = Boolean(activeRouteKey && requestedDirectionsKey === activeRouteKey);
  const googleDirectionsUrl = routeDestination && routeOrigin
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
    setLocationSharingEnabled(Boolean(selectedRequest.locationSharingEnabled));
    setFollowAcceptor(false);
    setShowDistantAcceptor(false);
    setRequestedDirectionsKey("");
    setAcceptorInViewport(false);
    followAcceptorRef.current = false;
    if (isRequester && selectedRequest.locationSharingEnabled && selectedRequest.helperLocation) {
      const tuple: L.LatLngTuple = [selectedRequest.helperLocation.lat, selectedRequest.helperLocation.lng];
      const age = Date.now() - new Date(selectedRequest.helperLocation.updatedAt).getTime();
      if (isValidLocation(tuple) && Number.isFinite(age) && age >= 0 && age < 120_000) setSharedAcceptorLocation(tuple);
    }
  }, [selectedRequest.id, isRequester]);

  useEffect(() => {
    latestPickupFix.current = null;
    if (!isHelper || questStatus !== "in_progress" || (!locationSharingEnabled && !isDelivery)) {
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
    let lastSentAt = 0;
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
      latestPickupFix.current = { lat, lng, accuracy: position.coords.accuracy, at: position.timestamp };
      firstFixReceived = true;
      window.clearTimeout(firstFixTimer);
      setLocationError("");
      setCurrentUserLocation(current => !current || L.latLng(current).distanceTo(L.latLng(point)) >= 5 ? point : current);
      setCurrentLocationResolved(true);
      if (locationSharingEnabled && Date.now() - lastSentAt >= 25_000) {
        lastSentAt = Date.now();
        void apiFetch(`/api/requests/${encodeURIComponent(String(selectedRequest.id))}/location`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lat, lng }),
        }).catch(() => {});
      }
    };
    setCurrentLocationResolved(false);
    let watchId: number | undefined;
    const startWatching = () => {
      if (active) watchId = navigator.geolocation.watchPosition(onPosition, onLocationError, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 });
    };
    if (locationSharingEnabled || privateNavigationEnabled) startWatching();
    else {
      void navigator.permissions?.query({ name: "geolocation" }).then(permission => {
        if (permission.state === "granted") startWatching();
        else if (active) { window.clearTimeout(firstFixTimer); setCurrentLocationResolved(true); }
      }).catch(() => { if (active) { window.clearTimeout(firstFixTimer); setCurrentLocationResolved(true); } });
    }
    return () => { active = false; window.clearTimeout(firstFixTimer); if (watchId !== undefined) navigator.geolocation.clearWatch(watchId); };
  }, [isHelper, isDelivery, privateNavigationEnabled, questStatus, locationSharingEnabled, selectedRequest.id]);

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
    if (isDelivery || !isRequester || questStatus !== "in_progress") return;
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
          const persistedStage = Number(latestQuest?.questStage ?? 0);
          if (active && Number.isFinite(persistedStage)) setStage(persistedStage >= 2 ? 3 : persistedStage >= 1 ? 2 : 1);
          const location = latestQuest?.helperLocation;
          const sharing = latestQuest?.locationSharingEnabled === true;
          if (active) setLocationSharingEnabled(sharing);
          if (active && sharing && location) {
            const point: L.LatLngTuple = [location.lat, location.lng];
            const age = Date.now() - new Date(location.updatedAt).getTime();
            if (isValidLocation(point) && Number.isFinite(age) && age >= 0 && age < 120_000) setSharedAcceptorLocation(current => !current || L.latLng(current).distanceTo(L.latLng(point)) >= 10 ? point : current);
            else setSharedAcceptorLocation(null);
          } else if (active) setSharedAcceptorLocation(null);
        }).catch(() => {}).finally(() => { requestInFlight = false; });
    };
    refreshAcceptorLocation();
    const timer = window.setInterval(refreshAcceptorLocation, 10_000);
    return () => { active = false; controller.abort(); window.clearInterval(timer); };
  }, [isDelivery, isRequester, questStatus, selectedRequest.id]);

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
      .then(result => { if (live) { const submitted = Boolean(result?.reviewed); setReviewed(submitted); setReviewEligible(Boolean(result?.eligible)); if (!submitted && result?.eligible) setReviewOpen(true); } }).catch(() => {});
    return () => { live = false; };
  }, [selectedRequest.id, questStatus, isRequester, isHelper]);





  const routeMapElement = useRef<HTMLDivElement>(null);


  const routeMap = useRef<L.Map | null>(null);
  const latestOriginForMap = useRef<L.LatLngTuple | null>(routeOrigin);
  latestOriginForMap.current = routeOrigin;
  const originMarker = useRef<L.Marker | null>(null);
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
  const routeCache = useRef(new Map<string, { points: L.LatLngTuple[]; minutes: number; miles: number; expiresAt: number }>());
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
    L.tileLayer(MAP_TILE_URL, MAP_TILE_OPTIONS).addTo(map);

    const stopFollowingAfterInteraction = () => {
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
      if (routeRequestTimer.current != null) window.clearTimeout(routeRequestTimer.current);
      routeController.current?.abort();
      map.stop();
      map.remove();
      routeMap.current = null;
      originMarker.current = null;
      routeLine.current = null;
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
    const originCandidate = isHelper ? currentUserLocation : isRequester ? sharedAcceptorLocation : null;
    const origin = questStatus === "in_progress" && originCandidate && isValidLocation(originCandidate) ? originCandidate : null;

    const questLocationIcon = L.divIcon({ className: "route-destination-marker", html: '<span class="route-destination-marker__dot"></span>', iconSize: [24, 24], iconAnchor: [12, 12] });
    const updateQuestMarker = (marker: L.Marker | null, point: L.LatLngTuple | null, title: string) => {
      if (!point) { marker?.remove(); return null; }
      if (marker) { marker.setLatLng(point); return marker; }
      return L.marker(point, { icon: questLocationIcon, title, zIndexOffset: 900 }).addTo(map);
    };
    pickupMarker.current = updateQuestMarker(pickupMarker.current, isDelivery && trackingDropoff ? null : pickupCoordinates, "Quest pickup location");
    dropoffMarker.current = updateQuestMarker(dropoffMarker.current, isDelivery && !trackingDropoff ? null : dropoffCoordinates, "Quest drop-off location");

    if (origin && destination) {
      const userArrowAngle = Math.atan2(destination[1] - origin[1], destination[0] - origin[0]) * 180 / Math.PI;
      const userIcon = L.divIcon({
        className: "route-user-marker",
        html: '<span class="route-user-marker__arrow" style="transform:rotate(' + userArrowAngle + 'deg)" aria-hidden="true"></span>',
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      const inViewport = map.getBounds().contains(origin);
      const isVisible = inViewport || showDistantAcceptor || (followAcceptorRef.current && isRequester);
      setAcceptorInViewport(value => value === inViewport ? value : inViewport);
      if (!isVisible) {
        originMarker.current?.remove();
        originMarker.current = null;
      } else if (originMarker.current) {
        originMarker.current.setLatLng(origin);
        originMarker.current.setIcon(userIcon);
      } else {
        originMarker.current = L.marker(origin, {
          icon: userIcon,
          title: isHelper ? "Your shared current location" : "Current location shared by the quest acceptor",
          zIndexOffset: 1000,
        }).addTo(map);
      }
      if (followAcceptorRef.current && isRequester) map.setView(origin, map.getZoom(), { animate: false });
    } else if (originMarker.current) {
      originMarker.current.remove();
      originMarker.current = null;
      setAcceptorInViewport(false);
    }

    const clearRoute = (error = "") => {
      if (routeRequestTimer.current != null) window.clearTimeout(routeRequestTimer.current);
      routeRequestTimer.current = null;
      latestRouteRequest.current = null;
      routeController.current?.abort();
      routeController.current = null;
      routeLine.current?.remove();
      routeLine.current = null;
      setRouteDetails(null);
      setRouteError(error);
      setRouteLoading(false);
    };

    if (!origin || !destination || questStatus !== "in_progress" || routeBand === "unavailable") {
      clearRoute();
      return;
    }

    const automaticallyAllowed = routeBand === "automatic" && mode === "foot";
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
    if (previousNoRoute?.targetKey === targetKey && distanceMoved < 250) {
      clearRoute("Directions are temporarily unavailable.");
      return;
    }
    const forceRequest = directionsRequestVersion !== lastDirectionsRequestVersion.current;
    if (!targetChanged && distanceMoved < 60 && routeRequestTimer.current == null && !forceRequest) return;
    lastDirectionsRequestVersion.current = directionsRequestVersion;

    if (targetChanged || distanceMoved >= 60) {
      routeController.current?.abort();
      routeController.current = null;
      if (routeLine.current) { routeLine.current.remove(); routeLine.current = null; }
      setRouteDetails(null);
    }
    setRouteError("");
    setRouteLoading(true);

    const routeStyle: L.PolylineOptions = isDelivery
      ? { color: "#4b68a0", weight: 5, opacity: 0.95, lineCap: "round", lineJoin: "round", dashArray: isRequester ? "5 7" : undefined }
      : { color: "#2081C3", weight: 7, opacity: 0.95, lineCap: "round", lineJoin: "round" };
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
        setRouteDetails({ minutes: cached.minutes, miles: cached.miles });
        setRouteLoading(false);
        return;
      }
      const url = `/api/requests/${encodeURIComponent(String(selectedRequest.id))}/directions?mode=${request.mode}${isDelivery ? `&deliveryVersion=${selectedRequest.deliveryVersion ?? 0}` : ""}`;
      const privateOrigin = isDelivery && isHelper ? {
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
              const error = new Error("The deliverer is currently outside the local delivery area.");
              (error as Error & { outsideArea?: boolean }).outsideArea = true;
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
            if (controller.signal.aborted || (error as Error & { noRoute?: boolean; outsideArea?: boolean }).noRoute || (error as Error & { outsideArea?: boolean }).outsideArea || attempt === 2) throw error;
            await new Promise<void>((resolve, reject) => {
              const retryTimer = window.setTimeout(resolve, 400 * (2 ** attempt));
              controller.signal.addEventListener("abort", () => { window.clearTimeout(retryTimer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
            });
          }
        }
        if (controller.signal.aborted || routeController.current !== controller || routeMap.current !== map) return;
        const route = data.data;
        const points = route.points.map(([lat, lng]: [number, number]) => [lat, lng] as L.LatLngTuple);
        if (points.length < 2 || points.some(point => !isValidLocation(point))) throw new Error("Invalid route response.");
        const minutes = Number.isFinite(route.duration) ? Math.max(1, Math.round(route.duration / 60)) : 0;
        const miles = Number.isFinite(route.distance) ? Math.round((route.distance / 1609.344) * 10) / 10 : 0;
        routeLine.current?.remove();
        routeLine.current = L.polyline(points, routeStyle).addTo(map);
        const details = { minutes, miles };
        setRouteDetails(details);
        routeCache.current.set(request.cacheKey, { points, ...details, expiresAt: Date.now() + 5 * 60_000 });
        while (routeCache.current.size > 30) routeCache.current.delete(routeCache.current.keys().next().value!);
      } catch (error) {
        if (routeController.current !== controller || routeMap.current !== map) return;
        noRouteFailure.current = { targetKey: request.targetKey, origin: request.origin };
        routeLine.current?.remove();
        routeLine.current = null;
        setRouteDetails(null);
        setRouteError((error as Error & { outsideArea?: boolean }).outsideArea
          ? "The deliverer is currently outside the local delivery area."
          : "Directions are temporarily unavailable.");
      } finally {
        window.clearTimeout(timeout);
        if (routeController.current === controller) setRouteLoading(false);
      }
    };

    if (routeRequestTimer.current != null) return;
    const waitMs = targetChanged ? Math.max(0, 750 - (Date.now() - lastRouteRequestedAt.current)) : Math.max(0, 30_000 - (Date.now() - lastRouteRequestedAt.current));
    routeRequestTimer.current = window.setTimeout(() => {
      routeRequestTimer.current = null;
      const latest = latestRouteRequest.current;
      if (latest) void runRouteRequest(latest);
    }, waitMs);
  }, [selectedRequest.id, selectedRequest.deliveryVersion, isDelivery, mode, currentUserLocation, sharedAcceptorLocation, isHelper, isRequester, questStatus, routeDestination, trackingDropoff, routeBand, directionsRequested, directionsRequestVersion, showDistantAcceptor, acceptorInViewport]);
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
      setLocationSharingEnabled(result.enabled === true);
      if (!result.enabled) setCurrentUserLocation(null);
    } catch (error) {
      setLocationError(error instanceof Error ? error.message : "Could not update location sharing.");
    } finally {
      setLocationSharingBusy(false);
    }
  }

  function recenterRouteMap() {
    const target = routeOrigin ?? routeDestination;
    if (!target || !routeMap.current) return;
    if (routeOrigin && isRequester && !acceptorInViewport) setShowDistantAcceptor(true);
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
  const questDetails = <details className={showDeliveryView ? "group border-t border-neutral-200" : "mt-5 rounded-xl border border-[#BED8D4] bg-white p-3"}>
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
                {selectedRequest.imageUrl && <figure><img src={selectedRequest.imageUrl} alt={`Photo attached to ${selectedRequest.title}`} className="max-h-72 rounded-lg object-contain" /><figcaption className="mt-1 text-xs text-slate-500">Quest attachment</figcaption></figure>}
              </section>
              </details>;
  const participantContact = otherKerb && <section className={showDeliveryView ? "flex items-center justify-between gap-3 border-t border-neutral-200 pt-3.5" : "mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#BED8D4] bg-white p-4"}>
      <div className="flex min-w-0 items-center gap-2.5">
        <Avatar initials={(otherUser?.name ?? otherKerb).slice(0, 1).toUpperCase()} />
        <div className="min-w-0">
          {onViewUser ? <button type="button" onClick={() => onViewUser(otherKerb)} className="block max-w-full truncate text-left font-semibold hover:underline">{otherUser?.name ?? otherKerb}</button> : <p className="truncate font-semibold">{otherUser?.name ?? otherKerb}</p>}
          <p className="text-xs text-neutral-600">{isRequester ? (isDelivery ? "Deliverer" : "Completer") : "Quest requester"}{otherUser?.rating != null ? ` · ★ ${otherUser.rating.toFixed(1)}` : ""}{isRequester && otherUser ? ` · ${otherUser.completedQuests} completed quests` : ""}</p>
        </div>
      </div>
      {(isRequester || isHelper) && onMessage && <button type="button" aria-label="Message participant" onClick={onMessage} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-neutral-200 hover:bg-neutral-100"><Icon name="chat" size={17} /></button>}
    </section>;

  return (


        <main className="isolate min-h-dvh bg-white lg:grid lg:h-[calc(100dvh-64px)] lg:min-h-0 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-x-3 lg:p-3">
          <header className="relative z-[600] flex min-h-12 items-center justify-between gap-2 border-b border-neutral-200 px-4 text-neutral-950 lg:col-start-1 lg:row-start-1 lg:px-3">
            <button type="button" onClick={onBack} className="flex min-h-10 items-center gap-2 text-sm font-semibold hover:underline"><Icon name="arrow" size={16} /> {showDeliveryView && isRequester ? "Track your quest" : "Quest details"}</button>
            <div className="flex items-center gap-1">
              {isHelper && otherKerb && onMessage && <button type="button" aria-label="Open quest chat" onClick={onMessage} className="grid h-10 w-10 place-items-center rounded-md hover:bg-neutral-100"><Icon name="chat" size={17} /></button>}
              {canReportDelivery && (isRequester || isHelper) && <div ref={deliveryMenuRef} className="relative w-fit">
                  <button type="button" aria-label="Delivery options" aria-expanded={deliveryMenuOpen} onClick={() => setDeliveryMenuOpen(open => !open)} className="grid h-10 w-10 place-items-center rounded-md text-xl font-semibold hover:bg-neutral-100">⋯</button>
                  {deliveryMenuOpen && <div className="absolute right-0 top-11 z-[700] min-w-44 rounded-lg border border-[#BED8D4] bg-white p-1 shadow-lg">
                    {canCancelDelivery && <button type="button" disabled={actionBusy !== null} onClick={() => { setDeliveryMenuOpen(false); setCancelDialogOpen(true); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Cancel quest</button>}
                    <button type="button" onClick={() => { setDeliveryMenuOpen(false); setReportOpen(true); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold text-red-700 hover:bg-red-50">Report problem</button>
                  </div>}
                </div>}
            </div>
          </header>


          <section style={{ "--quest-map-height": `${mapHeight}px` } as CSSProperties} className="relative h-[var(--quest-map-height)] min-h-[200px] border-b border-neutral-200 bg-[#e8eae0] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:h-full lg:min-h-0 lg:overflow-hidden lg:rounded-xl lg:border">


            <div


              ref={routeMapElement}


              className="absolute inset-0"


              aria-label={`${mode === "foot" ? "Walking" : mode === "cycling" ? "Cycling" : "Driving"} route to ${trackingDropoff ? "the drop-off location" : "the pickup location"} for ${selectedRequest.title}`}


            />


            {showDeliveryView && questStatus === "in_progress" && <p className="pointer-events-none absolute left-4 top-3 z-[500] rounded-lg bg-white/95 px-3 py-2 text-xs font-semibold text-neutral-700 shadow-sm">{isRequester ? (trackingDropoff ? "Drop-off" : "Pickup") : (trackingDropoff ? "Route to drop-off" : "Route to pickup")}</p>}
            <button type="button" onClick={() => resizeMapTo(mapExpanded ? defaultMapHeight : Math.round(window.innerHeight * 0.72))} aria-label={mapExpanded ? "Shrink map" : "Expand map"} className="absolute right-4 top-3 z-[500] grid h-9 w-9 place-items-center rounded-lg bg-white text-xl text-neutral-700 shadow-sm lg:hidden"><span aria-hidden="true">{mapExpanded ? "−" : "⛶"}</span></button>
            {directionsCollapsed ? <button type="button" onClick={() => setDirectionsCollapsed(false)} className="absolute bottom-4 right-4 z-[500] rounded-lg border border-[#BED8D4] bg-white px-4 py-2.5 text-sm font-bold text-[#08679e] shadow-[0_1px_3px_rgba(0,0,0,0.08)]">Directions</button> : <div ref={directionsRef} className="absolute bottom-4 right-4 z-[500] w-[min(320px,calc(100%-32px))] rounded-lg border border-[#BED8D4] bg-white p-1.5 shadow-[0_1px_3px_rgba(0,0,0,0.08)]">


              <div className="mb-0.5 flex justify-end">
                <button type="button" onClick={() => setDirectionsCollapsed(true)} aria-label="Minimize directions" title="Minimize directions" className="grid h-4 w-4 place-items-center rounded text-slate-600 hover:bg-[#BED8D4]/40"><Icon name="minus" size={12} /></button>
              </div>

              <div className="flex gap-0.5 border-b border-[#BED8D4] pb-1">


                {transportModes.map((item) => (
                  <button key={item.id} type="button" onClick={() => setMode(item.id)} aria-label={item.label} title={item.label} aria-pressed={mode === item.id}
                    className={`flex flex-1 items-center justify-center rounded-md px-1.5 py-1 ${mode === item.id ? "bg-[#2081C3] text-white" : "text-slate-600 hover:bg-[#BED8D4]/40"}`}>
                    <Icon name={item.icon} size={18} />
                  </button>
                ))}


              </div>


              <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1.5 px-0.5">
              <div className="min-w-0">


                {routeDetails ? (


                  <>


                    <p className="font-extrabold">~{formatRouteDuration(routeDetails.minutes)}</p>


                    <p className="mt-0.5 text-xs text-slate-500">{routeDetails.miles} mi</p>


                  </>


                ) : <p className={`text-xs ${routeError ? "text-slate-500" : "text-slate-600"}`}>{routeError || (routeBand === "outside" ? "The deliverer is currently outside the local delivery area." : routeLoading ? "Finding directions…" : routeBand === "explicit" ? "The deliverer is nearby. Request directions when needed." : routeBand === "automatic" && mode !== "foot" ? "Walking directions calculate automatically nearby." : isHelper && questStatus === "in_progress" && locationSharingEnabled && !currentLocationResolved ? "Finding your current location…" : isRequester && questStatus === "in_progress" && !sharedAcceptorLocation ? "Waiting for a shared location…" : routeBand === "unavailable" ? "Directions are temporarily unavailable." : "Waiting for a valid location…")}</p>}
                {locationError && <p className="mt-1 text-[10px] text-slate-500">{locationError}</p>}
                {isDelivery && isHelper && questStatus === "in_progress" && !currentUserLocation && !privateNavigationEnabled && !locationSharingEnabled && <button type="button" onClick={() => setPrivateNavigationEnabled(true)} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline">Use my location for directions</button>}
                {isHelper && questStatus === "in_progress" && <button type="button" onClick={() => void toggleLocationSharing()} disabled={locationSharingBusy} aria-pressed={locationSharingEnabled} className="mt-1 text-left text-[10px] font-semibold text-[#08679e] underline disabled:opacity-60">{locationSharingBusy ? "Updating location sharing…" : locationSharingEnabled ? "Stop sharing my location" : "Share my live location with the requester"}</button>}
                {isRequester && questStatus === "in_progress" && !locationSharingEnabled && <p className="mt-1 text-[10px] text-slate-500">The acceptor has not enabled location sharing.</p>}
                {isRequester && questStatus === "in_progress" && locationSharingEnabled && !sharedAcceptorLocation && <p className="mt-1 text-[10px] text-slate-500">Waiting for the acceptor’s next location update.</p>}
                {isRequester && questStatus === "in_progress" && trackingDropoff && sharedAcceptorLocation && <p className="mt-1 text-[10px] font-medium text-[#08679e]">Tracking the acceptor toward the drop-off location.</p>}
                {questStatus === "in_progress" && routeBand === "explicit" && <button type="button" onClick={requestDirections} disabled={routeLoading || !routeOrigin || !routeDestination || Boolean(noRouteFailure.current?.targetKey === activeRouteKey)} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline disabled:opacity-50">{routeError ? "Directions unavailable" : directionsRequested ? "Directions requested" : "Get directions"}</button>}
                {questStatus === "in_progress" && routeBand === "automatic" && mode !== "foot" && <button type="button" onClick={requestDirections} disabled={routeLoading || !routeOrigin || !routeDestination || Boolean(noRouteFailure.current?.targetKey === activeRouteKey)} className="mt-1 block text-left text-[10px] font-semibold text-[#08679e] underline disabled:opacity-50">{directionsRequested ? "Directions requested" : `Get ${mode === "cycling" ? "cycling" : "driving"} directions`}</button>}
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


                onClick={() => { setAcceptorFollowMode(false); setShowDistantAcceptor(false); routeMap.current?.zoomIn(); }}


                className="grid h-9 w-9 place-items-center border-b border-[#BED8D4] text-lg hover:bg-[#BED8D4]/25"


                aria-label="Zoom route in"


              >


                +


              </button>


              <button


                onClick={() => { setAcceptorFollowMode(false); setShowDistantAcceptor(false); routeMap.current?.zoomOut(); }}


                className="grid h-9 w-9 place-items-center text-lg hover:bg-[#BED8D4]/25"


                aria-label="Zoom route out"


              >


                −


              </button>

              <button type="button" onClick={recenterRouteMap} disabled={!routeOrigin && !routeDestination} title={routeOrigin ? "Recenter on current acceptor location" : "Recenter on quest location"} aria-label="Recenter map" className="grid h-9 w-9 place-items-center border-t border-[#BED8D4] text-[#08679e] hover:bg-[#BED8D4]/25 disabled:opacity-40"><Icon name="location" size={17} /></button>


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





          <div className="mx-auto min-w-0 max-w-4xl px-4 pb-3 pt-4 lg:col-start-1 lg:row-start-2 lg:mx-0 lg:min-h-0 lg:max-w-none lg:overflow-y-auto lg:overscroll-contain lg:px-3" aria-label="Request details">


            <section className="flex min-h-full flex-col">


              {!showDeliveryView && <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-3 text-neutral-950">


                <div className="flex min-w-0 flex-1 items-center gap-4">


                  <div className="min-w-0">
                    <h1 className="[overflow-wrap:anywhere] text-xl font-extrabold">{selectedRequest.title}</h1>
                    <p className="mt-1 text-sm text-slate-500">Posted by {selectedRequest.poster}</p>
                    <p className="mt-1 text-xs font-semibold capitalize text-slate-500">{selectedRequest.expired && questStatus === "open" ? "expired" : questStatus.replaceAll("_", " ")}</p>
                    {(!isDelivery || !selectedRequest.deliveryStage) && <div className="mt-3 grid gap-2 rounded-xl border border-neutral-200 p-3 text-sm">
                      <p className="min-w-0 break-words"><span className="font-bold text-slate-600">Pickup:</span> {selectedRequest.pickup || selectedRequest.location || "Location shown on the map"}</p>
                      <p className="min-w-0 break-words"><span className="font-bold text-slate-600">Drop-off:</span> {selectedRequest.dropoff || (isDelivery ? deliveryPreviewText(selectedRequest.deliveryPreview) : "Not specified")}</p>
                    </div>}
                  </div>


                </div>


                <p className="text-xl font-semibold">${selectedRequest.reward}</p>


                {stageError && !actionBusy && <p role="alert" className="mr-2 text-sm text-red-700">{stageError}</p>}
                {isRequester && (questStatus === "open" || (isExpiredQuest && graceRemainingMs > 0)) && <div ref={manageMenuRef} className="relative"><button type="button" aria-label="Quest management" aria-expanded={manageMenuOpen} onClick={() => setManageMenuOpen(open => !open)} className="grid h-10 w-10 place-items-center rounded-md border border-[#BED8D4] text-xl font-bold hover:bg-[#E5F1F3]">⋯</button>{manageMenuOpen && <div className="absolute right-0 top-11 z-20 min-w-40 rounded-lg border border-[#BED8D4] bg-white p-1 shadow-lg">{isExpiredQuest ? <><button type="button" onClick={() => { setManageMenuOpen(false); setWorkflowError(""); setExtendDeadlineOpen(true); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Extend deadline</button><button type="button" onClick={() => { setManageMenuOpen(false); onEdit?.(); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Repost quest</button></> : <button type="button" onClick={() => { setManageMenuOpen(false); onEdit?.(); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Edit quest</button>}<button type="button" onClick={() => { setManageMenuOpen(false); onDelete?.(); }} className="block w-full rounded px-3 py-2 text-left text-sm font-semibold text-red-700 hover:bg-red-50">Delete quest</button></div>}</div>}
                {!isRequester && !isHelper && questStatus === "open" && !selectedRequest.expired && <div className="col-span-2 grid gap-2"><button type="button" disabled={activeAcceptedQuestCount >= 3} onClick={() => onAccept?.()} className="min-h-11 rounded-full bg-neutral-950 px-5 py-2 text-sm font-bold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-slate-400 lg:rounded-lg lg:bg-[#465f86] lg:disabled:bg-slate-400">{activeAcceptedQuestCount >= 3 ? "Quest limit reached (3/3)" : "Accept quest"}</button>{activeAcceptedQuestCount >= 3 && <p role="status" className="text-sm text-slate-600">You can have up to 3 active accepted quests. Finish or resolve one before accepting another.</p>}</div>}
                {!isDelivery && (isRequester || isHelper) && ["in_progress", "pending_review", "awaiting_payment"].includes(questStatus) && <div className="flex min-w-44 flex-col gap-2">
                  {isRequester && questStatus === "in_progress" && <button type="button" onClick={() => { setWorkflowError(""); setCompletionOpen(true); }} className="inline-flex min-h-12 w-full items-center justify-center rounded-md bg-[#2081C3] px-5 py-3 text-sm font-bold text-white hover:bg-[#176FA9]">Mark as complete</button>}
                  {(isRequester || isHelper) && ["in_progress", "pending_review", "awaiting_payment"].includes(questStatus) && <button type="button" disabled={actionBusy !== null} onClick={() => setCancelDialogOpen(true)} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-md border border-[#BED8D4] px-4 py-3 text-sm font-bold text-slate-600 hover:bg-[#E5F1F3] disabled:opacity-70">
                    {actionBusy === "cancel" ? <span role="status" aria-label="Cancelling" className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : "Cancel quest"}
                  </button>}
                </div>}

                {!isDelivery && isHelper && questStatus === "in_progress" && stage < 3 && <button type="button" disabled={actionBusy !== null || workflowBusy} onClick={() => { void advanceQuest(); }} className="inline-flex min-h-12 min-w-44 items-center justify-center gap-2 rounded-md bg-[#2081C3] px-5 py-3 text-sm font-bold text-white hover:bg-[#176FA9] disabled:opacity-70">
                  {actionBusy === "progress" ? <span role="status" aria-label="Saving progress" className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" /> : stage === 1 ? "Mark as In Progress" : "Mark pickup complete"}
                </button>}


              </div>}

              {showDeliveryView && <DeliveryProgress key={String(selectedRequest.id)} quest={selectedRequest}
                requester={isRequester} helper={isHelper} currentKerb={currentKerb} now={countdownNow} onRefresh={onComplete}
                contact={participantContact} details={questDetails}
                route={routeDetails ? { distance: `${routeDetails.miles} mi`, duration: formatRouteDuration(routeDetails.minutes), mode: mode === "foot" ? "Walking" : mode === "cycling" ? "Cycling" : "Driving" } : undefined}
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


              {!showDeliveryView && <>{questDetails}{participantContact}</>}

              {(isRequester || isHelper) && <section className={showDeliveryView && questStatus === "in_progress" && !workflowError ? "contents" : "mt-5 grid gap-4 border-t border-[#BED8D4] pt-5"}>
                {cancelDialogOpen && <div className="fixed inset-0 z-[1000] grid place-items-center bg-[#102A3A]/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && actionBusy !== "cancel") setCancelDialogOpen(false); }}><section role="dialog" aria-modal="true" aria-labelledby="cancel-quest-title" className="w-full max-w-lg rounded-2xl border border-[#BED8D4] bg-[#F7F9F9] p-6 shadow-xl"><div className="mb-4 flex items-center justify-between"><h2 id="cancel-quest-title" className="text-xl font-extrabold">Cancel quest</h2><button type="button" disabled={actionBusy === "cancel"} onClick={() => setCancelDialogOpen(false)} aria-label="Close cancellation form" className="rounded-md p-2 hover:bg-[#BED8D4]/40 disabled:opacity-50"><Icon name="x" size={20} /></button></div><p className="text-sm text-slate-600">{isHelper ? "Your assignment will be cancelled. If the quest is eligible and its deadline is still open, it will return to the marketplace." : "This will cancel the quest for its current acceptor."}</p><form className="mt-4 grid gap-3" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); void cancelQuest(String(values.get("reason") ?? "").trim()); }}><label className="grid gap-1 text-sm font-semibold">Reason for cancellation<textarea name="reason" required minLength={3} maxLength={500} className="min-h-24 resize-none rounded-md border border-[#BED8D4] bg-white p-3 font-normal" placeholder="Briefly explain why you’re cancelling." /></label>{stageError && <p role="alert" className="text-sm text-red-700">{stageError}</p>}<div className="flex justify-end gap-2"><button type="button" disabled={actionBusy === "cancel"} onClick={() => setCancelDialogOpen(false)} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold">Keep quest</button><button type="submit" disabled={actionBusy === "cancel"} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{actionBusy === "cancel" ? "Cancelling…" : "Confirm cancellation"}</button></div></form></section></div>}
                {questStatus === "pending_review" && <p className="rounded-lg bg-[#EAF3F2] p-3 text-sm">{isRequester ? "Review the submitted completion." : "Waiting for the requester to review your submission."}</p>}
                {questStatus === "awaiting_payment" && <p className="rounded-lg bg-[#EAF3F2] p-3 text-sm">{isRequester ? `Send the agreed $${selectedRequest.reward} reward.` : `Waiting for your $${selectedRequest.reward} reward.`}</p>}
                {questStatus === "payment_sent" && <p className="rounded-lg bg-[#EAF3F2] p-3 text-sm">{isRequester ? "Waiting for the completer to confirm receipt." : "Confirm that you received your reward."}</p>}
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
                {questStatus === "pending_review" && <div className="grid gap-2 rounded-lg border border-[#BED8D4] bg-white p-4 text-sm">
                  <h3 className="font-bold">Completion submitted</h3><p>{selectedRequest.completionSubmission?.description}</p>{selectedRequest.completionSubmission?.evidence && <p className="text-slate-600">Evidence notes: {selectedRequest.completionSubmission.evidence}</p>}
                  {isRequester && <button type="button" disabled={workflowBusy || selectedRequest.deliveryCorrection?.state === "pending"} onClick={() => void workflowAction(`/api/requests/${selectedRequest.id}/approve-completion`)} className="w-fit rounded-md bg-[#2081C3] px-4 py-2 font-bold text-white disabled:opacity-60">{workflowBusy ? "Saving…" : "Approve completion"}</button>}
                  {isHelper && <p className="text-slate-600">Waiting for the requester to review the work.</p>}
                </div>}
                {questStatus === "awaiting_payment" && <div className="grid gap-2 rounded-lg border border-[#BED8D4] bg-white p-4 text-sm">
                  <h3 className="font-bold">Arrange the reward directly</h3><p>SideQuest does not collect, hold, or verify payment. Contact the other participant if needed.</p>
                  {selectedRequest.completionReceipt?.imageUrl && <figure><img src={selectedRequest.completionReceipt.imageUrl} alt="Receipt submitted by the requester" className="max-h-64 rounded-lg object-contain" /><figcaption className="mt-1 text-xs text-slate-500">Receipt image provided by the requester</figcaption></figure>}
                  {selectedRequest.completionReceipt?.evidence && <p className="text-slate-600">Completion notes: {selectedRequest.completionReceipt.evidence}</p>}
                  {selectedRequest.agreementSnapshot?.paymentMethod && <p>Preferred method: <strong>{selectedRequest.agreementSnapshot.paymentMethod}</strong></p>}
                  {selectedRequest.agreementSnapshot?.paymentInstructions && <p>Payment details: {selectedRequest.agreementSnapshot.paymentInstructions}</p>}
                  {isRequester && <button type="button" disabled={workflowBusy} onClick={() => void workflowAction(`/api/requests/${selectedRequest.id}/payment-sent`)} className="w-fit rounded-md bg-[#2081C3] px-4 py-2 font-bold text-white disabled:opacity-60">{workflowBusy ? "Saving…" : "I sent the reward"}</button>}
                </div>}
                {questStatus === "payment_sent" && <div className="grid gap-2 rounded-lg border border-[#BED8D4] bg-white p-4 text-sm">
                  <p>The requester says they sent the reward. This is self-reported and has not been verified by SideQuest.</p>
                  {isHelper && <button type="button" disabled={workflowBusy} onClick={() => void workflowAction(`/api/requests/${selectedRequest.id}/confirm-payment`)} className="w-fit rounded-md bg-[#2081C3] px-4 py-2 font-bold text-white disabled:opacity-60">{workflowBusy ? "Saving…" : "Confirm I received it"}</button>}
                </div>}
                {questStatus === "completed" && <p className="rounded-lg bg-[#E5F1F3] p-3 text-sm">Both participants have self-reported that the external reward was received. SideQuest does not verify the transaction.</p>}
                {workflowError && <p role="alert" className="text-sm text-red-700">{workflowError}</p>}
                {reviewMessage && <p role="status" className="text-sm text-green-700">{reviewMessage}</p>}
                {questStatus === "completed" && reviewEligible && !reviewed && <button type="button" onClick={() => { setWorkflowError(""); setReviewOpen(true); }} className="w-fit rounded-md border border-[#BED8D4] px-4 py-2 text-sm font-bold text-[#08679e]">Leave a review</button>}
                {questStatus !== "disputed" && questStatus !== "cancelled" && questStatus !== "completed" && <div className="grid gap-3">
                  {!isDelivery && <button type="button" onClick={() => setReportOpen(true)} className="w-fit rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700">Report problem</button>}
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
        </main>


  );
}
