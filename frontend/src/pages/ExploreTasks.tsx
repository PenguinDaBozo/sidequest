import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import Icon from "../components/Icon";
import type { GeocodedAddress } from "../components/AddressLookup";
import { isMobileViewport } from "../hooks/useMobileViewport";
import { lookupMITMapLocation } from "../data/mitCampusLocationLookup";
import { CAMBRIDGE_CENTER, attachThemeAwareMapTiles } from "../data/requests";
import type { Request } from "../data/requests";
import "./ExploreTasks.css";

export type MapSelection = { ids: string[] | null; onChange: (ids: string[] | null) => void };
const markerReward = new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const campusZoom = (mapWidth: number) => isMobileViewport() ? 15 : mapWidth < 640 ? 15.5 : 16;

type Props = {
  requests: Request[];
  activeRequests: Request[];
  query: string;
  currentKerb: string;
  selection: MapSelection;
  onPostAtLocation: (location: GeocodedAddress) => void;
};

export default function ExploreTasks({
  requests,
  activeRequests,
  query,
  currentKerb,
  selection: { ids: areaIds, onChange: selectArea },
  onPostAtLocation,
}: Props) {
  const [mapZoomVersion, setMapZoomVersion] = useState(0);
  const [selectedMapLocation, setSelectedMapLocation] = useState<GeocodedAddress | null>(null);

  const mapElement = useRef<HTMLDivElement>(null);
  const leafletMap = useRef<L.Map | null>(null);
  const selectableMarkers = useRef<{ element: HTMLElement; ids: string[] }[]>([]);
  const selectedLocationMarker = useRef<L.Marker | null>(null);
  const selectAreaRef = useRef(selectArea);
  const postAtLocationRef = useRef(onPostAtLocation);
  useEffect(() => { selectAreaRef.current = selectArea; }, [selectArea]);
  useEffect(() => { postAtLocationRef.current = onPostAtLocation; }, [onPostAtLocation]);

  const visibleRequests = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return [...requests, ...activeRequests].filter(request => {
      const status = request.status ?? "open";
      const acceptedByMe = status === "in_progress" && request.helper === currentKerb;
      return (status === "open" && !request.expired || acceptedByMe) &&
        (!normalized || [request.title, request.description, request.location, request.pickupLocation?.buildingName, request.category].join(" ").toLowerCase().includes(normalized));
    });
  }, [requests, activeRequests, query, currentKerb]);

  // Create the map once.
  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, {
      minZoom: 14,
      zoomControl: false,
      zoomSnap: 0.5,
      }).setView(CAMBRIDGE_CENTER, campusZoom(mapElement.current.clientWidth));

    const detachThemeTiles = attachThemeAwareMapTiles(map);
    const resizeObserver = new ResizeObserver(() => map.invalidateSize({ debounceMoveend: true }));
    resizeObserver.observe(mapElement.current);
    const selectMapLocation = (event: L.LeafletMouseEvent) => {
      selectAreaRef.current(null);
      const { lat, lng } = event.latlng;
      const location = lookupMITMapLocation(lat, lng);
      setSelectedMapLocation(location);
      map.panTo(event.latlng, { animate: true, duration: 0.35 });

      selectedLocationMarker.current?.remove();
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "map-post-pin-bubble";
      pin.textContent = "Post a quest here";
      pin.setAttribute("aria-label", `Post a quest at ${location.displayLabel || location.address}`);
      pin.addEventListener("click", clickEvent => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        postAtLocationRef.current(location);
      });
      selectedLocationMarker.current = L.marker(event.latlng, {
        title: "Selected quest location",
        bubblingMouseEvents: false,
        zIndexOffset: 2000,
        icon: L.divIcon({ className: "map-post-pin-icon", html: pin, iconSize: [160, 52], iconAnchor: [80, 52] }),
      }).addTo(map);
    };
    const clearPostPinAfterDrag = () => {
      const marker = selectedLocationMarker.current;
      if (!marker) return;
      const selectedPoint = map.latLngToContainerPoint(marker.getLatLng());
      const centerPoint = map.latLngToContainerPoint(map.getCenter());
      if (selectedPoint.distanceTo(centerPoint) > 120) {
        marker.remove();
        selectedLocationMarker.current = null;
        setSelectedMapLocation(null);
      }
    };
    map.on("click", selectMapLocation);
    map.on("dragend", clearPostPinAfterDrag);
    map.on("zoomend", () => setMapZoomVersion(version => version + 1));

    leafletMap.current = map;

    return () => {
      resizeObserver.disconnect();
      detachThemeTiles();
      map.off("click", selectMapLocation);
      map.off("dragend", clearPostPinAfterDrag);
      selectedLocationMarker.current?.remove();
      selectedLocationMarker.current = null;
      map.stop();
      map.remove();
      leafletMap.current = null;
    };
  }, []);

  function clearSelectedMapLocation() {
    selectedLocationMarker.current?.remove();
    selectedLocationMarker.current = null;
    setSelectedMapLocation(null);
  }

  // Refresh markers when the requests or selection change.
  useEffect(() => {
    const map = leafletMap.current;
    if (!map) return;

    const markers: L.Marker[] = [];
    const controls: { element: HTMLElement; ids: string[] }[] = [];
    function registerMarker(marker: L.Marker, localRequests: Request[], label: string) {
      markers.push(marker);
      const ids = localRequests.map(request => String(request.id));
      const select = () => {
        selectedLocationMarker.current?.remove();
        selectedLocationMarker.current = null;
        setSelectedMapLocation(null);
        selectArea(ids);
      };
      marker.on("click", select);
      const element = marker.getElement();
      if (element) {
        element.setAttribute("aria-label", label);
        element.addEventListener("keydown", event => {
          if (event.key === " ") { event.preventDefault(); select(); }
        });
        controls.push({ element, ids });
      }
    }

    const positioned = visibleRequests.flatMap(request => {
      if (typeof request.lat !== "number" || typeof request.lng !== "number" || !Number.isFinite(request.lat) || !Number.isFinite(request.lng)) return [];
      return [{ request, point: map.project([request.lat, request.lng], map.getZoom()) }];
    });
    const acceptedByMe = positioned.filter(item => item.request.status === "in_progress" && item.request.helper === currentKerb);
    const available = positioned.filter(item => !(item.request.status === "in_progress" && item.request.helper === currentKerb));
    const groups: typeof positioned[] = [];
    available.forEach(item => {
      const group = groups.find(current => current.some(member => member.point.distanceTo(item.point) < 52));
      if (group) group.push(item);
      else groups.push([item]);
    });

    const addRequestMarker = (request: Request, accepted = false) => {
      const countLabel = document.createElement("span");
      countLabel.className = "sidequest-marker__count";
      const reward = request.rewardCents == null ? Number(request.reward) : request.rewardCents / 100;
      countLabel.textContent = accepted ? "Active" : Number.isFinite(reward) ? `$${markerReward.format(reward)}` : "Quest";

      const stem = document.createElement("span");
      stem.className = "sidequest-marker__stem";

      const markerContent = document.createElement("div");
      markerContent.append(countLabel, stem);

      const label = accepted ? `${request.title} (accepted by you)` : request.title;
      const marker = L.marker([request.lat!, request.lng!], {
        bubblingMouseEvents: false,
        zIndexOffset: accepted ? 1300 : 0,
        icon: L.divIcon({
          className: accepted ? "sidequest-marker sidequest-marker--accepted" : "sidequest-marker",
          html: markerContent,
          iconSize: [64, 44],
          iconAnchor: [32, 43],
        }),
        title: label,
        alt: accepted ? "Quest you accepted" : "1 quest near this location",
      }).addTo(map);
      registerMarker(marker, [request], label);
    };

    acceptedByMe.forEach(({ request }) => addRequestMarker(request, true));

    groups.forEach(group => {
      const request = group[0].request;
      if (group.length > 1) {
        const center = L.latLng(group.reduce((sum, item) => sum + item.request.lat!, 0) / group.length, group.reduce((sum, item) => sum + item.request.lng!, 0) / group.length);
        const clusterLabel = document.createElement("span");
        clusterLabel.className = "sidequest-cluster-marker";
        clusterLabel.textContent = String(group.length);
        const label = `${group.length} quests at this pin`;
        const marker = L.marker(center, { icon: L.divIcon({ className: "sidequest-cluster-icon", html: clusterLabel, iconSize: [44, 44], iconAnchor: [22, 22] }), title: label, zIndexOffset: 1200, bubblingMouseEvents: false }).addTo(map);
        registerMarker(marker, group.map(item => item.request), label);
        return;
      }

      addRequestMarker(request);
    });

    selectableMarkers.current = controls;
    return () => {
      markers.forEach((marker) => marker.remove());
    };
  }, [visibleRequests, mapZoomVersion, currentKerb, selectArea]);

  useEffect(() => {
    for (const { element, ids } of selectableMarkers.current) {
      const selected = Boolean(areaIds && ids.some(id => areaIds.includes(id)));
      element.setAttribute("aria-pressed", String(selected));
      element.classList.toggle("is-area-selected", selected);
    }
  }, [areaIds, visibleRequests, mapZoomVersion, currentKerb, selectArea]);

  return (
    <section aria-label="Quest map" className="explore-layout relative isolate overflow-hidden">
      <div className="explore-map relative min-w-0">
        <div
          ref={mapElement}
          className="absolute inset-0 z-0"
          aria-label="Map of tasks near MIT"
        />

        <div className="explore-map-controls" role="group" aria-label="Map controls">
          <button
            onClick={() => leafletMap.current?.zoomIn()}
            type="button"
            aria-label="Zoom in"
          >
            <Icon name="plus" size={18} />
          </button>
          <button
            onClick={() => leafletMap.current?.zoomOut()}
            type="button"
            aria-label="Zoom out"
          >
            <Icon name="minus" size={18} />
          </button>
          <button
            onClick={() => {
              const map = leafletMap.current;
              if (map) map.setView(CAMBRIDGE_CENTER, campusZoom(map.getSize().x));
            }}
            type="button"
            aria-label="Recenter map"
          >
            <Icon name="location" size={18} />
          </button>
        </div>
      </div>

      {selectedMapLocation && <aside className="map-selected-location-card" aria-label="Selected map location">
        <div className="map-selected-location-row">
          <Icon name="location" size={19} />
          <div className="map-selected-location-copy" aria-live="polite">
            <strong>{selectedMapLocation.displayLabel || selectedMapLocation.buildingName || "Map point"}</strong>
            <span>{selectedMapLocation.subtitle || selectedMapLocation.address}</span>
          </div>
          <button type="button" className="map-selected-location-close" onClick={clearSelectedMapLocation} aria-label="Clear selected location">
            <Icon name="x" size={17} />
          </button>
        </div>
      </aside>}

    </section>
  );
}
