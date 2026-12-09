import { apiFetch } from "../api";
import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import Icon from "./Icon";
import AddressLookup, { type GeocodedAddress } from "./AddressLookup";
import { attachThemeAwareMapTiles } from "../data/requests";
import { addressPolicyError } from "../data/addressPolicy";
import "./DropoffPicker.css";

type BuildingType = "House" | "Apartment" | "Office" | "Hotel" | "Other";
export type SavedAddress = { id: string; address: string; label: string; instructions: string; buildingType: BuildingType; lat?: number; lng?: number; provider?: string; providerPlaceId?: string; buildingName?: string; buildingId?: string; roomNumber?: string; roomNumberSource?: "user_provided"; locationType?: "mit_building" | "campus_location" | "street_address"; displayLabel?: string; streetAddress?: string; additionalInstructions?: string; suggestionTitle?: string; suggestionSubtitle?: string };
type PhotonFeature = { geometry?: { coordinates?: [number, number] }; properties?: { name?: string; ref?: string; osm_value?: string; housenumber?: string; street?: string; district?: string; locality?: string; city?: string; county?: string; state?: string; postcode?: string; country?: string; osm_id?: number; osm_type?: string } };
type Props = { purpose: "saved" | "nearby"; onClose: () => void; onSelectAddress: (address: SavedAddress | null) => void };
const STORAGE_KEY = "sidequest-saved-dropoffs";
const BUILDING_TYPES: BuildingType[] = ["House", "Apartment", "Office", "Hotel", "Other"];

function readAddresses(): SavedAddress[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((item): item is SavedAddress => typeof item?.id === "string" && typeof item?.address === "string").map(item => ({ buildingType: "Other", instructions: "", label: "Home", ...item })) : [];
  } catch { return []; }
}

export default function DropoffPicker({ purpose, onClose: closePicker, onSelectAddress }: Props) {
  const [addresses, setAddresses] = useState(readAddresses);
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem("sidequest-selected-dropoff") ?? "");
  const [detail, setDetail] = useState<SavedAddress | null>(null);
  const [resolveChoices, setResolveChoices] = useState<SavedAddress[]>([]);
  const [locationBusy, setLocationBusy] = useState(false);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [error, setError] = useState("");
  const preview = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function onClose() {
    dialog.current?.close();
    closePicker();
  }

  useEffect(() => {
    if (!detail || !preview.current || typeof detail.lat !== "number" || typeof detail.lng !== "number") return;
    const map = L.map(preview.current, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false }).setView([detail.lat, detail.lng], 18);
    const detachThemeTiles = attachThemeAwareMapTiles(map);
    L.circleMarker([detail.lat, detail.lng], { radius: 8, color: "white", weight: 3, fillColor: "#08679e", fillOpacity: 1 }).addTo(map);
    return () => { detachThemeTiles(); map.stop(); map.remove(); };
  }, [detail]);

  function persist(next: SavedAddress[]) {
    setAddresses(next);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }

  async function select(address: SavedAddress) {
    if (!Number.isFinite(address.lat) || !Number.isFinite(address.lng)) {
      try {
        setSuggestionsLoading(true);
        const response = await apiFetch("/api/resolve-address", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: address.address, roomNumber: address.roomNumber ?? "" }) });
        const body = await response.json().catch(() => null);
        if (response.status === 409 && body?.needsConfirmation) {
        const suggestions: SavedAddress[] = (body.suggestions ?? []).map((item: SavedAddress & { formattedAddress?: string }) => ({ ...address, ...item, address: item.formattedAddress ?? item.address, id: crypto.randomUUID(), suggestionTitle: item.buildingName || item.formattedAddress || item.address, suggestionSubtitle: item.formattedAddress ?? item.address }));
          setResolveChoices(suggestions);
          setError("Choose the matching address to confirm its map location.");
          return;
        }
        if (!response.ok || !body?.data) throw new Error(body?.msg ?? "Could not resolve this saved address.");
        address = { ...address, address: body.data.formattedAddress, lat: body.data.lat, lng: body.data.lng, provider: body.data.provider, providerPlaceId: body.data.providerPlaceId, buildingName: body.data.buildingName };
        persist(addresses.map(item => item.id === address.id ? address : item));
      } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not resolve this saved address."); return; }
      finally { setSuggestionsLoading(false); }
    }
    const issue = addressPolicyError(address.address, address.instructions);
    if (issue) { setError(issue); return; }
    setSelectedId(address.id);
    localStorage.setItem("sidequest-selected-dropoff", address.id);
    localStorage.setItem("sidequest-default-dropoff", address.address);
    localStorage.removeItem("sidequest-dropoff-coordinates");
    onSelectAddress(address);
    setError("");
  }

  function openEditor(address: SavedAddress) {
    setDetail({ ...address });
    setResolveChoices([]);
    setError("");
  }

  function openSuggestedAddress(address: GeocodedAddress) {
    openEditor({
      id: crypto.randomUUID(), address: address.address, label: "Home", instructions: address.additionalInstructions ?? "", buildingType: "Other",
      lat: address.lat, lng: address.lng, provider: address.provider, providerPlaceId: address.providerPlaceId,
      buildingName: address.buildingName, buildingId: address.buildingId, roomNumber: address.roomNumber,
      roomNumberSource: address.roomNumberSource, locationType: address.locationType, displayLabel: address.displayLabel,
      streetAddress: address.streetAddress, additionalInstructions: address.additionalInstructions,
      suggestionTitle: address.title, suggestionSubtitle: address.subtitle,
    });
  }

  async function useTypedAddress(addressText: string) {
    setError("");
    setSuggestionsLoading(true);
    try {
      const response = await apiFetch("/api/resolve-address", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: addressText }),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 409 && body?.needsConfirmation) {
        setResolveChoices((body.suggestions ?? []).map((item: SavedAddress & { formattedAddress?: string }) => ({
          id: crypto.randomUUID(),
          address: item.formattedAddress ?? item.address,
          label: "Home",
          instructions: "",
          buildingType: "Other",
          lat: item.lat,
          lng: item.lng,
          provider: item.provider,
          providerPlaceId: item.providerPlaceId,
          buildingName: item.buildingName,
          suggestionTitle: item.buildingName ?? item.formattedAddress ?? item.address,
          suggestionSubtitle: item.formattedAddress ?? item.address,
        })));
        setError("Choose the matching address to confirm its map location.");
        return;
      }
      if (!response.ok || !body?.data) throw new Error(body?.msg ?? "Could not find that address.");
      openSuggestedAddress({
        address: body.data.formattedAddress,
        lat: body.data.lat,
        lng: body.data.lng,
        provider: body.data.provider,
        providerPlaceId: body.data.providerPlaceId,
        buildingName: body.data.buildingName,
        title: body.data.buildingName ?? body.data.formattedAddress,
        subtitle: body.data.formattedAddress,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not find that address.");
    } finally {
      setSuggestionsLoading(false);
    }
  }

  function saveDetail() {
    if (!detail) return;
    if (typeof detail.lat !== "number" || typeof detail.lng !== "number") { setError("Choose a suggested address to confirm its map location before saving."); return; }
    const issue = addressPolicyError(detail.address, detail.instructions);
    if (issue) { setError(issue); return; }
    const exists = addresses.some(address => address.id === detail.id);
    persist(exists ? addresses.map(address => address.id === detail.id ? detail : address) : [...addresses, detail]);
    setSelectedId(detail.id);
    localStorage.setItem("sidequest-selected-dropoff", detail.id);
    localStorage.setItem("sidequest-default-dropoff", detail.address);
    localStorage.removeItem("sidequest-dropoff-coordinates");
    onSelectAddress(detail);
    setDetail(null);
    setError("");
  }

  function useDetail() {
    if (!detail) return;
    if (typeof detail.lat !== "number" || typeof detail.lng !== "number") { setError("Choose a suggested address to confirm its map location before using it."); return; }
    const issue = addressPolicyError(detail.address, detail.instructions);
    if (issue) { setError(issue); return; }
    if (addresses.some(address => address.id === detail.id)) {
      setSelectedId(detail.id);
      localStorage.setItem("sidequest-selected-dropoff", detail.id);
      localStorage.removeItem("sidequest-dropoff-coordinates");
    } else {
      setSelectedId("");
      localStorage.removeItem("sidequest-selected-dropoff");
      localStorage.setItem("sidequest-dropoff-coordinates", JSON.stringify({ lat: detail.lat, lng: detail.lng }));
    }
    localStorage.setItem("sidequest-default-dropoff", detail.address);
    onSelectAddress(detail);
    onClose();
  }

  function removeDetail() {
    if (!detail) return;
    const next = addresses.filter(address => address.id !== detail.id);
    if (next.length !== addresses.length) persist(next);
    if (selectedId === detail.id) {
      setSelectedId("");
      localStorage.removeItem("sidequest-selected-dropoff");
      localStorage.removeItem("sidequest-default-dropoff");
      localStorage.removeItem("sidequest-dropoff-coordinates");
      onSelectAddress(null);
    }
    setDetail(null);
    setError("");
  }

  function useCurrentLocation() {
    if (locationBusy) return;
    if (!navigator.geolocation) { setError("This browser does not support location sharing."); return; }
    setError("");
    setLocationBusy(true);
    navigator.geolocation.getCurrentPosition(async position => {
      try {
        const { latitude, longitude } = position.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error("Your device returned an invalid location. Try again or search for an address.");
        let displayAddress = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        let buildingName: string | undefined;
        try {
          const params = new URLSearchParams({ lat: String(latitude), lon: String(longitude), lang: "en" });
          const response = await apiFetch(`https://photon.komoot.io/reverse?${params.toString()}`, { headers: { Accept: "application/geo+json, application/json" } });
          if (response.ok) {
            const result: { features?: PhotonFeature[] } = await response.json();
            const properties = result.features?.[0]?.properties;
            const street = [properties?.housenumber, properties?.street].filter(Boolean).join(" ");
            const locality = [properties?.district, properties?.city, properties?.county, properties?.state, properties?.postcode, properties?.country]
              .filter((part, index, parts): part is string => Boolean(part) && parts.indexOf(part) === index).join(", ");
            const place = properties?.name || street;
            if (place || locality) displayAddress = [place, locality].filter(Boolean).join(", ");
            buildingName = properties?.name || undefined;
          }
        } catch {
          // Coordinates are enough to select a location if reverse geocoding is unavailable.
        }
        const address: SavedAddress = { id: crypto.randomUUID(), address: displayAddress, label: "Current location", instructions: "", buildingType: "Other", lat: latitude, lng: longitude, ...(buildingName ? { buildingName } : {}) };
        openEditor(address);
      } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not use your current location. Try again or search for an address."); }
      finally { setLocationBusy(false); }
    }, reason => {
      setLocationBusy(false);
      setError(reason.code === reason.PERMISSION_DENIED
        ? "Location permission was denied. Allow location access in your browser settings, or search for an address."
        : reason.code === reason.TIMEOUT
          ? "Your browser could not find your location in time. Allow location access and turn on device Location Services, then try again."
          : "Your device could not provide a location. Turn on Location Services or search for an address.");
    }, { enableHighAccuracy: false, timeout: 25000, maximumAge: 120000 });
  }

  return <dialog ref={dialog} aria-labelledby="dropoff-title" className="location-dialog" onCancel={event => { event.preventDefault(); onClose(); }} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="dropoff-drawer flex h-[min(660px,calc(100dvh-2rem))] w-full flex-col overflow-hidden bg-[var(--sq-surface)] text-[var(--sq-text)]">
      <header className="flex items-center justify-between border-b border-[#BED8D4] px-5 py-4">
        <div className="flex items-center gap-3">{detail && <button type="button" onClick={() => { setDetail(null); setError(""); }} aria-label="Back to saved addresses" className="product-icon-button"><Icon name="arrow" /></button>}<h2 id="dropoff-title" className="text-xl font-extrabold">{detail ? "Address details" : purpose === "nearby" ? "Search near" : "Saved locations"}</h2></div>
        <button type="button" onClick={onClose} aria-label="Close locations" className="product-icon-button" autoFocus><Icon name="x" /></button>
      </header>

      {detail ? <div className="flex-1 overflow-y-auto p-5">
        <div ref={preview} className="h-40 overflow-hidden rounded-[5px] border border-[#BED8D4] bg-[#E6EEEE]" />
        <p className="mt-4 text-sm font-semibold">{detail.address}</p>
        <label className="mt-4 block text-sm font-semibold">Room number (optional)
          <input value={detail.roomNumber ?? ""} maxLength={30} onChange={event => setDetail({ ...detail, roomNumber: event.target.value })} className="mt-1 w-full rounded-[5px] border border-[#BED8D4] bg-white p-3" placeholder="e.g. 407" />
        </label>
        <p className="mt-1 text-xs text-slate-500">Room numbers are provided by you and are not verified. The map pin marks the building, not an indoor location.</p>
        <label className="mt-5 block text-sm font-semibold">Building type
          <select value={detail.buildingType} onChange={event => setDetail({ ...detail, buildingType: event.target.value as BuildingType })} className="mt-1 w-full rounded-[5px] border border-[#BED8D4] bg-white p-3">
            {BUILDING_TYPES.map(type => <option key={type}>{type}</option>)}
          </select>
        </label>
        <label className="mt-4 block text-sm font-semibold">Instructions for delivery person
          <textarea value={detail.instructions} onChange={event => setDetail({ ...detail, instructions: event.target.value })} rows={4} className="mt-1 w-full rounded-[5px] border border-[#BED8D4] bg-white p-3 text-sm" placeholder="Entrance, lobby, or where to leave the item" />
        </label>
        <label className="mt-4 block text-sm font-semibold">Address label
          <input value={detail.label} onChange={event => setDetail({ ...detail, label: event.target.value })} className="mt-1 w-full rounded-[5px] border border-[#BED8D4] bg-white p-3" placeholder="Home, work, dorm…" />
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      </div> : <div className="flex flex-1 flex-col overflow-y-auto p-5">
        <AddressLookup id="dropoff-picker-address" label="Find a location" placeholder="MIT building, campus landmark, or street address" onSelect={address => { setError(""); if (address) openSuggestedAddress(address); }} onUseTypedAddress={address => void useTypedAddress(address)} />
        <button type="button" onClick={useCurrentLocation} disabled={locationBusy} className="mt-3 flex w-full items-center gap-2 py-1 text-left text-sm font-bold text-[#08679e] disabled:cursor-wait"><Icon name="location" size={18} />Use my current location{locationBusy && <span role="status" aria-label="Finding your location" className="ml-1 h-4 w-4 animate-spin rounded-full border-2 border-[#08679e] border-t-transparent" />}</button>
        {suggestionsLoading && <p role="status" className="mt-2 text-xs text-slate-500">Resolving saved address…</p>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        {resolveChoices.length > 0 && <div className="my-3 space-y-2 rounded-[5px] border border-[#BED8D4] bg-white p-3"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">Possible address matches</p>{resolveChoices.map(address => <button key={address.id} type="button" onClick={() => openEditor(address)} className="block w-full rounded-[5px] p-2 text-left text-sm hover:bg-[#EAF3F2]"><span className="block font-semibold">{address.suggestionTitle ?? address.address}</span>{address.suggestionSubtitle && <span className="mt-1 block text-xs text-slate-500">{address.suggestionSubtitle}</span>}</button>)}</div>}
        {addresses.length ? <div className="space-y-2">{addresses.map(address => <article key={address.id} className={`rounded-[5px] border bg-white p-3 ${selectedId === address.id ? "border-[#2081C3]" : "border-[#BED8D4]"}`}>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => select(address)} className="flex min-w-0 flex-1 items-center gap-3 text-left"><Icon name="location" size={19} /><span className="min-w-0"><span className="block font-bold">{address.label || address.buildingType}</span><span className="block truncate text-xs text-slate-500">{address.address}</span></span></button>
            <button type="button" onClick={() => openEditor(address)} disabled={typeof address.lat !== "number" || typeof address.lng !== "number"} aria-label={`Edit ${address.label || "address"}`} className="rounded-[5px] p-2 text-[#08679e] hover:bg-[#BED8D4]/40 disabled:opacity-40"><Icon name="edit" size={18} /></button>
          </div>
        </article>)}</div> : <div className="flex flex-1 items-center justify-center"><p className="max-w-xs text-center text-sm text-slate-600">Add a place to use for distance sorting or to prefill a delivery.</p></div>}
      </div>}

      <footer className="border-t border-[#BED8D4] bg-white p-5">
        <div className="flex gap-2">
          {detail && addresses.some(address => address.id === detail.id) && <button onClick={removeDetail} className="rounded-[5px] border border-red-200 px-4 py-3 font-bold text-red-700 hover:bg-red-50">Remove</button>}
          {detail ? <><button onClick={useDetail} className="flex-1 rounded-[5px] bg-[#08679e] p-3 font-bold text-white">Use this address</button><button onClick={saveDetail} className="rounded-[5px] border border-[#BED8D4] px-4 py-3 font-bold text-[#08679e]">Save</button></> : <button onClick={onClose} className="w-full rounded-[5px] bg-[#08679e] p-3 font-bold text-white">Done</button>}
        </div>
      </footer>
    </section>
  </dialog>;
}
