import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import L from "leaflet";
import Icon from "../components/Icon";
import QuestCountdown from "../components/QuestCountdown";
import useDismissible from "../hooks/useDismissible";
import { CAMBRIDGE_CENTER, attachThemeAwareMapTiles } from "../data/requests";
import type { Request } from "../data/requests";
import "./ExploreTasks.css";

function QuestArtwork({ request }: { request: Request }) {
  const title = request.title.toLowerCase();
  const category = request.category.toLowerCase();
  let artwork: ReactNode;
  if (/key|lost|found/.test(`${title} ${category}`)) {
    artwork = <g className="quest-art-key"><circle cx="105" cy="74" r="30" /><circle cx="105" cy="74" r="12" /><path d="m128 94 79 47 13-15 16 10 13-16 14 9 13-18-124-75" /><path d="m236 126 18 11m-3 8 15 8" /></g>;
  } else if (/necklace|chain|jewel|repair|fix/.test(title)) {
    artwork = <g className="quest-art-chain"><path d="M65 87c8-33 29-49 48-37 11 7 10 22-1 29-11 7-24-2-19-13 4-9 18-8 23 2m0 0 37 37m0 0c10 10 26 9 33-2 7-11 0-24-11-24s-17 14-8 21c8 6 20 1 19-10" /><path d="m145 103 14-14m-19 20 14-14m-59-18-7 13m127 4 8-12" className="quest-art-chain-detail" /><path d="m160 110 10 14-10 14-10-14Z" className="quest-art-gem" /></g>;
  } else if (/delivery|food|lunch|errand/.test(`${title} ${category}`)) {
    artwork = <g className="quest-art-bag"><path d="M104 66h112l12 71H92Z" /><path d="M132 67c0-24 10-38 28-38s28 14 28 38" /><path d="m125 91 8 34m58-34-8 34" className="quest-art-bag-detail" /></g>;
  } else if (/moving|monitor|furniture|box/.test(`${title} ${category}`)) {
    artwork = <g className="quest-art-box"><path d="m82 65 80-36 78 36-78 39Z" /><path d="M82 65v65l80 34v-60Zm158 0v65l-78 34v-60Z" /><path d="m130 43 80 37m-49-51v76" className="quest-art-box-detail" /></g>;
  } else if (/tech|computer|laptop|phone|screen/.test(`${title} ${category}`)) {
    artwork = <g className="quest-art-device"><rect x="77" y="34" width="166" height="101" rx="10" /><path d="M60 151h200l-15-16H76Z" /><path d="M126 112h68" className="quest-art-device-detail" /></g>;
  } else if (/academic|tutor|study|book|class/.test(`${title} ${category}`)) {
    artwork = <g className="quest-art-book"><path d="M160 55c-34-24-70-25-105-11v91c36-14 71-13 105 11Zm0 0c34-24 70-25 105-11v91c-36-14-71-13-105 11Z" /><path d="M72 64c24-7 46-4 68 6m-68 14c24-7 46-4 68 6m40-20c22-10 44-13 68-6m-68 34c22-10 44-13 68-6" className="quest-art-book-detail" /></g>;
  } else {
    artwork = <g className="quest-art-generic"><path d="m160 30 14 48 48 14-48 14-14 48-14-48-48-14 48-14Z" /><circle cx="160" cy="94" r="16" /></g>;
  }
  return <div className="quest-preview-art quest-preview-art--detail" role="img" aria-label={`Illustration for ${request.title}`}><svg viewBox="0 0 320 180" aria-hidden="true"><circle cx="160" cy="88" r="70" className="quest-art-disc" /><ellipse cx="160" cy="160" rx="110" ry="7" className="quest-art-shadow" />{artwork}<path d="m54 48 4-9m211 7 5-10" className="quest-art-spark" /></svg></div>;
}

function questLocation(address: Request["pickupLocation"], fallback?: string | null) {
  return {
    title: address?.buildingName || address?.displayLabel || fallback || "Location shown on map",
    detail: address?.streetAddress || (address?.buildingName ? address.formattedAddress : ""),
  };
}

type Props = {
  requests: Request[];
  query: string;
  currentKerb: string;
  selectedRequestId: string | number;
  setSelectedRequestId: (id: string | number) => void;
  onViewQuest: (id: string | number) => void;
};

export default function ExploreTasks({
  requests,
  query,
  currentKerb,
  selectedRequestId,
  setSelectedRequestId,
  onViewQuest,
}: Props) {
  const [requestOpen, setRequestOpen] = useState(false);
  const [previewImageSelection, setPreviewImageSelection] = useState({ requestId: "", index: 0 });
  const [mapViewVersion, setMapViewVersion] = useState(0);
  const [clusterRequests, setClusterRequests] = useState<Request[] | null>(null);
  const requestPanelOpen = requestOpen && Boolean(clusterRequests || requests.some(request => request.id === selectedRequestId));
  const requestPanelRef = useDismissible<HTMLElement>(requestPanelOpen, () => {
    setRequestOpen(false);
    setClusterRequests(null);
    setSelectedRequestId("");
  }, "global-popover");

  const mapElement = useRef<HTMLDivElement>(null);
  const leafletMap = useRef<L.Map | null>(null);

  const selectedRequest =
    requests.find((request) => request.id === selectedRequestId)
    ?? null;
  const previewImages = selectedRequest?.imageUrls?.length ? selectedRequest.imageUrls : selectedRequest?.imageUrl ? [selectedRequest.imageUrl] : [];
  const previewImageIndex = previewImageSelection.requestId === String(selectedRequestId) ? previewImageSelection.index : 0;
  const previewPickup = selectedRequest ? questLocation(selectedRequest.pickupLocation, selectedRequest.pickup || selectedRequest.location) : null;
  const previewPickupLabel = selectedRequest && /lost|found|key/i.test(`${selectedRequest.title} ${selectedRequest.category}`)
    ? "Last seen near"
    : selectedRequest?.dropoff && selectedRequest.dropoff === (selectedRequest.pickup || selectedRequest.location) ? "Pickup & return" : "Pickup location";

  const visibleRequests = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return requests.filter(request => {
      const status = request.status ?? "open";
      const acceptedByMe = status === "in_progress" && request.helper === currentKerb;
      return (status === "open" && !request.expired || acceptedByMe) &&
      (
        (!normalized ||
          request.title.toLowerCase().includes(normalized) ||
          request.category.toLowerCase().includes(normalized) || request.description.toLowerCase().includes(normalized))
      );
    });
  }, [requests, query, currentKerb]);

  // Create the map once.
  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, {
      minZoom: 14,
      zoomControl: false,
    }).setView(CAMBRIDGE_CENTER, 16);

    const detachThemeTiles = attachThemeAwareMapTiles(map);
    const resizeObserver = new ResizeObserver(() => map.invalidateSize({ debounceMoveend: true }));
    resizeObserver.observe(mapElement.current);
    map.on("click", () => {
      setRequestOpen(false);
      setClusterRequests(null);
      setSelectedRequestId("");
    });
    map.on("zoomend moveend", () => setMapViewVersion(version => version + 1));

    leafletMap.current = map;

    return () => {
      resizeObserver.disconnect();
      detachThemeTiles();
      map.stop();
      map.remove();
      leafletMap.current = null;
    };
  }, []);

  useEffect(() => {
    if (!selectedRequest || clusterRequests) return;
    setRequestOpen(true);
    if (typeof selectedRequest.lat === "number" && typeof selectedRequest.lng === "number") {
      leafletMap.current?.setView([selectedRequest.lat, selectedRequest.lng], Math.max(leafletMap.current.getZoom(), 17), { animate: true });
    }
  }, [selectedRequestId, clusterRequests]);

  // Refresh markers when the requests or selection change.
  useEffect(() => {
    const map = leafletMap.current;
    if (!map) return;

    const markers: L.Marker[] = [];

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
      countLabel.className = "sidequest-marker__count" + (request.id === selectedRequestId ? " is-selected" : "");
      countLabel.textContent = "1";

      const buildingLabel = document.createElement("span");
      buildingLabel.className = "sidequest-marker__building";
      const locationName = request.pickupLocation?.buildingName
        || request.pickupLocation?.displayLabel
        || request.pickup
        || request.location;
      buildingLabel.textContent = locationName.split(/[\n,]/, 1)[0].trim();

      const stem = document.createElement("span");
      stem.className = "sidequest-marker__stem";

      const markerContent = document.createElement("div");
      markerContent.append(countLabel, stem, buildingLabel);

      const marker = L.marker([request.lat!, request.lng!], {
        bubblingMouseEvents: false,
        zIndexOffset: accepted ? 1300 : 0,
        icon: L.divIcon({
          className: accepted ? "sidequest-marker sidequest-marker--accepted" : "sidequest-marker",
          html: markerContent,
          iconSize: [70, 48],
          iconAnchor: [35, 44],
        }),
        title: accepted ? `${request.title} (accepted by you)` : request.title,
        alt: accepted ? "Quest you accepted" : "1 quest near this location",
      })
        .addTo(map)
        .on("click", () => {
          setClusterRequests([request]);
          setSelectedRequestId(request.id);
          setRequestOpen(true);
        });

      markers.push(marker);
    };

    acceptedByMe.forEach(({ request }) => addRequestMarker(request, true));

    groups.forEach(group => {
      const request = group[0].request;
      if (group.length > 1) {
        const center = L.latLng(group.reduce((sum, item) => sum + item.request.lat!, 0) / group.length, group.reduce((sum, item) => sum + item.request.lng!, 0) / group.length);
        const clusterButton = document.createElement("button");
        clusterButton.type = "button";
        clusterButton.className = "sidequest-cluster-marker";
        clusterButton.textContent = String(group.length);
        clusterButton.setAttribute("aria-label", `${group.length} requests in this area`);
        const marker = L.marker(center, { icon: L.divIcon({ className: "sidequest-cluster-icon", html: clusterButton, iconSize: [40, 40], iconAnchor: [20, 20] }), zIndexOffset: 1200, bubblingMouseEvents: false })
          .addTo(map)
          .on("click", () => {
            setClusterRequests(group.map(item => item.request));
            setSelectedRequestId(group[0].request.id);
            setRequestOpen(true);
          });
        markers.push(marker);
        return;
      }

      addRequestMarker(request);
    });

    return () => {
      markers.forEach((marker) => marker.remove());
    };
  }, [visibleRequests, selectedRequestId, setSelectedRequestId, mapViewVersion, currentKerb]);

  return (
    <main className="explore-layout relative isolate overflow-hidden">
      <div className="explore-map relative min-w-0">
        <div
          ref={mapElement}
          className="absolute inset-0 z-0"
          aria-label="Map of tasks near MIT"
        />

        <div className="absolute bottom-6 left-5 z-20 overflow-hidden rounded-md border border-[#BED8D4] bg-[#F7F9F9]">
          <button
            onClick={() => leafletMap.current?.zoomIn()}
            className="grid h-10 w-10 place-items-center border-b text-xl"
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            onClick={() => leafletMap.current?.zoomOut()}
            className="grid h-10 w-10 place-items-center border-b text-xl"
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            onClick={() =>
              leafletMap.current?.setView(CAMBRIDGE_CENTER, 16)
            }
            className="grid h-10 w-10 place-items-center text-[#2081C3]"
            aria-label="Recenter map"
          >
            <Icon name="location" size={18} />
          </button>
        </div>
      </div>

      {requestOpen && clusterRequests && (
        <aside ref={requestPanelRef} role="dialog" aria-label="Requests in this area" className="map-quest-previews absolute inset-y-0 right-0 z-40 flex w-full max-w-[400px] flex-col bg-transparent">
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            <div className="flex flex-col gap-3">
              {clusterRequests.map(request => <button key={request.id} onClick={() => { setSelectedRequestId(request.id); setClusterRequests(null); if (typeof request.lat === "number" && typeof request.lng === "number") leafletMap.current?.setView([request.lat, request.lng], Math.max(leafletMap.current.getZoom(), 17), { animate: true }); }} className="w-full overflow-hidden rounded-xl border border-[#BED8D4] bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[#2081C3] hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2081C3]">
                {request.imageUrl ? <img src={request.imageUrl} alt="" className="-mx-4 -mt-4 mb-3 h-32 w-[calc(100%+2rem)] rounded-t-xl border-[6px] border-white object-cover" /> : <div aria-hidden="true" className="quest-preview-art -mx-4 -mt-4 mb-3 h-32 rounded-none border-[6px] border-white"><span className="text-3xl">↗</span></div>}
                <div className="flex items-start justify-between gap-3"><h3 className="font-extrabold">{request.title}</h3><span className="shrink-0 font-extrabold text-[#2081C3]">${request.reward}</span></div>
                <p className="mt-1 text-xs text-slate-500">Posted by {request.poster} <span className="ml-1 font-semibold text-slate-600">{request.requesterReviewCount ? <><span className="text-[#2081C3]">★</span> {request.requesterRating?.toFixed(1)} ({request.requesterReviewCount} {request.requesterReviewCount === 1 ? "rating" : "ratings"})</> : "· No reviews yet"}</span></p>
                <p className="mt-2 line-clamp-2 text-sm text-slate-600">{request.description.slice(0, 150)}</p>
              </button>)}
            </div>
          </div>
        </aside>
      )}
      {requestOpen && selectedRequest && !clusterRequests && (
        <div className="map-quest-detail-overlay fixed inset-x-0 bottom-0 top-16 z-40 flex items-center justify-center bg-[#102A3A]/35 p-3 sm:p-4" onMouseDown={event => { if (event.target === event.currentTarget) { setRequestOpen(false); setSelectedRequestId(""); } }}>
        <section
          ref={requestPanelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Quest details"
          className="relative flex max-h-[min(680px,calc(100dvh-5rem))] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#BED8D4] bg-[#F7F9F9] text-[#102A3A] shadow-2xl"
        >
          <div className="relative min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500"><span>Quest preview</span><button type="button" onClick={() => setRequestOpen(false)} aria-label="Close quest" className="grid h-8 w-8 place-items-center rounded-full hover:bg-slate-200/70"><Icon name="x" size={17} /></button></div>
            <div className="mt-1 flex items-start justify-between gap-3">
              <div className="min-w-0"><p className="text-xs font-medium text-slate-500">{selectedRequest.category}</p><h1 className="mt-1 text-xl font-semibold leading-tight text-slate-900">{selectedRequest.title}</h1></div>
              <p className="shrink-0 pt-1 text-2xl font-semibold text-[#4e87c9]">${selectedRequest.reward}</p>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3 text-sm">
              <div className="flex min-w-0 items-center gap-2"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700"><Icon name="user" size={16} /></span><span className="truncate text-slate-700">{selectedRequest.poster}</span>{selectedRequest.requesterReviewCount ? <span className="shrink-0 text-xs text-slate-500">★ {selectedRequest.requesterRating?.toFixed(1)}</span> : null}</div>
              <div className="flex shrink-0 items-center gap-1.5 text-xs text-slate-500"><span aria-hidden="true">◷</span><QuestCountdown compact expiresAt={selectedRequest.expiresAt ?? (selectedRequest.createdAt ? new Date(new Date(selectedRequest.createdAt).getTime() + 24 * 60 * 60 * 1000).toISOString() : null)} /></div>
            </div>
            {previewImages.length ? <div className="relative mt-4"><img src={previewImages[previewImageIndex] ?? previewImages[0]} alt={`${selectedRequest.title}, photo ${previewImageIndex + 1} of ${previewImages.length}`} className="h-52 w-full rounded-xl object-cover sm:h-56" />{previewImages.length > 1 && <><button type="button" aria-label="Previous quest photo" onClick={() => setPreviewImageSelection({ requestId: String(selectedRequest.id), index: (previewImageIndex - 1 + previewImages.length) % previewImages.length })} className="absolute left-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-lg shadow">‹</button><button type="button" aria-label="Next quest photo" onClick={() => setPreviewImageSelection({ requestId: String(selectedRequest.id), index: (previewImageIndex + 1) % previewImages.length })} className="absolute right-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-lg shadow">›</button><p className="absolute bottom-2 left-1/2 m-0 -translate-x-1/2 rounded-full bg-black/55 px-2 py-1 text-xs text-white">{previewImageIndex + 1} of {previewImages.length}</p></>}</div> : <div className="mt-4"><QuestArtwork request={selectedRequest} /></div>}
            <section className="mt-4"><h2 className="text-sm font-semibold text-slate-900">Description</h2><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">
              {selectedRequest.description.length > 150 ? `${selectedRequest.description.slice(0, 147).trimEnd()}…` : selectedRequest.description}
            </p></section>
            <div className="mt-4 grid gap-2">
              {previewPickup && <div className="flex items-start gap-3 rounded-xl bg-slate-50 px-4 py-3"><span className="mt-1 text-slate-700"><Icon name="location" size={17} /></span><div className="min-w-0"><p className="text-xs text-slate-500">{previewPickupLabel}</p><p className="mt-1 break-words text-sm font-semibold text-slate-900">{previewPickup.title}</p>{previewPickup.detail && previewPickup.detail !== previewPickup.title && <p className="mt-1 text-xs text-slate-500">{previewPickup.detail}</p>}</div></div>}
              {selectedRequest.dropoff && selectedRequest.dropoff !== (selectedRequest.pickup || selectedRequest.location) && <div className="flex items-start gap-3 rounded-xl bg-slate-50 px-4 py-3"><span className="mt-1 text-slate-700"><Icon name="location" size={17} /></span><div className="min-w-0"><p className="text-xs text-slate-500">Drop-off</p><p className="mt-1 break-words text-sm font-semibold text-slate-900">{selectedRequest.dropoffLocation?.buildingName || selectedRequest.dropoffLocation?.displayLabel || selectedRequest.dropoff}</p>{selectedRequest.dropoffLocation?.streetAddress && <p className="mt-1 text-xs text-slate-500">{selectedRequest.dropoffLocation.streetAddress}</p>}</div></div>}
            </div>
          </div>

          <div className="border-t border-[#BED8D4] bg-white p-4 sm:p-5">
            <button type="button"
              onClick={() => onViewQuest(selectedRequest.id)}
              className="w-full rounded-xl bg-neutral-950 py-3.5 text-sm font-bold text-white hover:bg-neutral-800"
            >
              View quest details
            </button>
          </div>
        </section>
        </div>
      )}
    </main>
  );
}
