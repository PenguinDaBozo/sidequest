import { apiFetch } from "../api";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, FormEvent } from "react";
import Icon from "./Icon";
import AddressLookup, { type GeocodedAddress } from "./AddressLookup";
import { addressPolicyError } from "../data/addressPolicy";
import { inputSchemas, MAX_REWARD_CENTS } from "../data/validation";
import { uploadImage, type UploadedImage } from "../data/imageUpload";
import "./PostRequestDialog.css";

type Props = { open: boolean; onClose: () => void; onPosted: (message: string, questId?: string | number) => void; initialPickup?: GeocodedAddress | null };
type DeadlinePreset = "1 hour" | "3 hours" | "Today" | "24 hours" | "Custom";
type QuestPhoto = UploadedImage & { name: string };
type PaymentProfile = { preferredPaymentMethod?: string };
const paymentMethods = ["Cash", "PayPal", "Venmo", "Cash App", "Zelle", "Other"];
const categoryOptions = ["Delivery", "Moving", "Home Help", "Tech", "Academic"];
const deadlineOptions: DeadlinePreset[] = ["1 hour", "3 hours", "Today", "24 hours", "Custom"];
const inputClass = "post-request-field";
const localDateValue = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const localTimeValue = (date: Date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
function readDefaultDropoff() {
  const fallback = localStorage.getItem("sidequest-default-dropoff") ?? "";
  try {
    const saved: unknown = JSON.parse(localStorage.getItem("sidequest-saved-dropoffs") ?? "[]");
    const selectedId = localStorage.getItem("sidequest-selected-dropoff");
    if (Array.isArray(saved) && selectedId) {
      const item = saved.find(value => value?.id === selectedId && typeof value.address === "string");
      if (item) {
        const address: GeocodedAddress | null = Number.isFinite(item.lat) && Number.isFinite(item.lng)
          ? { address: item.address, lat: item.lat, lng: item.lng, provider: item.provider ?? "photon", providerPlaceId: item.providerPlaceId ?? "", buildingName: item.buildingName, buildingId: item.buildingId, roomNumber: item.roomNumber, locationType: item.locationType, displayLabel: item.displayLabel, streetAddress: item.streetAddress, additionalInstructions: item.instructions ?? item.additionalInstructions }
          : null;
        return { text: item.address as string, address, roomNumber: typeof item.roomNumber === "string" ? item.roomNumber : "", instructions: typeof item.instructions === "string" ? item.instructions : typeof item.additionalInstructions === "string" ? item.additionalInstructions : "" };
      }
    }
  } catch { /* Legacy plain-text defaults are resolved by the address service. */ }
  return { text: fallback, address: null as GeocodedAddress | null, roomNumber: "", instructions: "" };
}
function toGeocodedAddress(value: Record<string, unknown>): GeocodedAddress | null {
  const address = typeof value.formattedAddress === "string" ? value.formattedAddress : typeof value.address === "string" ? value.address : "";
  const lat = Number(value.lat); const lng = Number(value.lng);
  if (!address || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { address, lat, lng, provider: typeof value.provider === "string" ? value.provider : "photon", providerPlaceId: typeof value.providerPlaceId === "string" ? value.providerPlaceId : "", buildingName: typeof value.buildingName === "string" ? value.buildingName : undefined, buildingId: typeof value.buildingId === "string" ? value.buildingId : undefined, roomNumber: typeof value.roomNumber === "string" ? value.roomNumber : undefined, locationType: value.locationType === "mit_building" || value.locationType === "campus_location" || value.locationType === "street_address" ? value.locationType : undefined, displayLabel: typeof value.displayLabel === "string" ? value.displayLabel : undefined, streetAddress: typeof value.streetAddress === "string" ? value.streetAddress : undefined, additionalInstructions: typeof value.additionalInstructions === "string" ? value.additionalInstructions : undefined };
}
function dueLabel(date: Date) { return `Due ${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; }

export default function PostRequestDialog({ open, onClose, onPosted, initialPickup = null }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const photoPreviewRef = useRef<HTMLDivElement>(null);
  const photoPreviewTrigger = useRef<HTMLButtonElement>(null);
  const dropoffEdited = useRef(false);
  const dirty = useRef(false);
  const submissionKey = useRef(crypto.randomUUID());
  const [dropoffPrefill] = useState(readDefaultDropoff);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [pay, setPay] = useState("5");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [photos, setPhotos] = useState<QuestPhoto[]>([]);
  const [photoPreviewIndex, setPhotoPreviewIndex] = useState<number | null>(null);
  const [photoProgress, setPhotoProgress] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [photoUploading, setPhotoUploading] = useState(false);
  const [pickup, setPickup] = useState<GeocodedAddress | null>(null);
  const [dropoff, setDropoff] = useState<GeocodedAddress | null>(dropoffPrefill.address);
  const [pickupRoom, setPickupRoom] = useState("");
  const [dropoffRoom, setDropoffRoom] = useState(dropoffPrefill.roomNumber);
  const [pickupInstructions, setPickupInstructions] = useState("");
  const [dropoffInstructions, setDropoffInstructions] = useState(dropoffPrefill.instructions);
  const [sameLocation, setSameLocation] = useState(false);
  const [includeSecondLocation, setIncludeSecondLocation] = useState(false);
  const [legacyDropoffSuggestions, setLegacyDropoffSuggestions] = useState<GeocodedAddress[]>([]);
  const [pickupSuggestions, setPickupSuggestions] = useState<GeocodedAddress[]>([]);
  const [resolvedDropoffPrefill, setResolvedDropoffPrefill] = useState<GeocodedAddress | null>(null);
  const [deadlinePreset, setDeadlinePreset] = useState<DeadlinePreset>("24 hours");
  const [presetDeadline, setPresetDeadline] = useState(() => new Date(Date.now() + 24 * 60 * 60 * 1000));
  const [customDate, setCustomDate] = useState(() => localDateValue(new Date(Date.now() + 24 * 60 * 60 * 1000)));
  const [customTime, setCustomTime] = useState(() => localTimeValue(new Date(Date.now() + 24 * 60 * 60 * 1000)));
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    else if (!open && element?.open) element.close();
  }, [open]);
  useEffect(() => {
    if (photoPreviewIndex === null) {
      photoPreviewTrigger.current?.focus();
      return;
    }
    photoPreviewRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setPhotoPreviewIndex(null); }
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [photoPreviewIndex]);
  useEffect(() => {
    if (!open) return;
    if (!dirty.current) {
      const current = new Date();
      const tomorrow = new Date(current.getTime() + 24 * 60 * 60 * 1000);
      setNow(current);
      setPresetDeadline(tomorrow);
      setCustomDate(localDateValue(tomorrow));
      setCustomTime(localTimeValue(tomorrow));
    }
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setPickup(initialPickup);
    setPickupRoom(initialPickup?.roomNumber ?? "");
    setPickupInstructions(initialPickup?.additionalInstructions ?? "");
    setPickupSuggestions([]);
  }, [open, initialPickup]);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/profile", { signal: controller.signal }).then(response => response.ok ? response.json() : null)
      .then((profile: PaymentProfile | null) => { if (profile?.preferredPaymentMethod && paymentMethods.includes(profile.preferredPaymentMethod)) setPaymentMethod(profile.preferredPaymentMethod); }).catch(() => {});
    return () => controller.abort();
  }, []);
  const isLostFound = /lost|found/i.test(`${title} ${category}`);
  const todayDeadline = useMemo(() => new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999), [now]);
  const todayUnavailable = todayDeadline.getTime() <= now.getTime();
  const endDate = useMemo(() => {
    if (deadlinePreset === "Custom") return new Date(`${customDate}T${customTime}`);
    return presetDeadline;
  }, [deadlinePreset, presetDeadline, customDate, customTime]);
  const locationCaption = isLostFound ? "Last seen location" : category === "Delivery" ? "Pickup location" : "Location";

  useEffect(() => {
    if (!open || !dropoffPrefill.text || dropoffPrefill.address) return;
    const controller = new AbortController();
    apiFetch("/api/resolve-address", { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify({ address: dropoffPrefill.text, roomNumber: dropoffPrefill.roomNumber }) })
      .then(async response => {
        const body = await response.json().catch(() => null);
        if (controller.signal.aborted || dropoffEdited.current) return;
        if (response.status === 409 && body?.needsConfirmation && Array.isArray(body.suggestions)) {
          setLegacyDropoffSuggestions(body.suggestions.map(toGeocodedAddress).filter((address: GeocodedAddress | null): address is GeocodedAddress => Boolean(address)));
          return;
        }
        if (!response.ok) throw new Error(body?.msg ?? "Choose a saved drop-off location from the suggestions to confirm it.");
        const address = body?.data && toGeocodedAddress(body.data);
        if (address) { address.roomNumber = dropoffPrefill.roomNumber || undefined; address.additionalInstructions = dropoffPrefill.instructions || undefined; setResolvedDropoffPrefill(address); setDropoff(address); }
      })
      .catch(reason => { if (!controller.signal.aborted && !dropoffEdited.current) setError(reason instanceof Error ? reason.message : "Select a saved address suggestion to confirm its location."); });
    return () => controller.abort();
  }, [dropoffPrefill, open]);

  function markDirty() { dirty.current = true; submissionKey.current = crypto.randomUUID(); }
  function requestClose() {
    if (busy || photoUploading) return;
    if (dirty.current) setConfirmDiscard(true);
    else onClose();
  }
  function resetForm() {
    dirty.current = false;
    setPhotoPreviewIndex(null);
    setTitle(""); setDescription(""); setCategory(""); setPay("5"); setPhotos([]); setPhotoError("");
    setPickup(null); setDropoff(dropoffPrefill.address); setPickupRoom(""); setDropoffRoom(dropoffPrefill.roomNumber);
    setPickupInstructions(""); setDropoffInstructions(dropoffPrefill.instructions); setSameLocation(false); setIncludeSecondLocation(false);
    setDeadlinePreset("24 hours"); setPresetDeadline(new Date(Date.now() + 24 * 60 * 60 * 1000));
    const custom = new Date(Date.now() + 24 * 60 * 60 * 1000); setCustomDate(localDateValue(custom)); setCustomTime(localTimeValue(custom));
    setError(""); setConfirmDiscard(false); submissionKey.current = crypto.randomUUID();
  }
  function discardAndClose() { resetForm(); onClose(); }
  function chooseDeadline(preset: DeadlinePreset) {
    markDirty(); setDeadlinePreset(preset); setError("");
    const current = new Date();
    if (preset === "1 hour") setPresetDeadline(new Date(current.getTime() + 60 * 60 * 1000));
    else if (preset === "3 hours") setPresetDeadline(new Date(current.getTime() + 3 * 60 * 60 * 1000));
    else if (preset === "24 hours") setPresetDeadline(new Date(current.getTime() + 24 * 60 * 60 * 1000));
    else if (preset === "Today") setPresetDeadline(new Date(current.getFullYear(), current.getMonth(), current.getDate(), 23, 59, 59, 999));
  }
  async function addFiles(fileList: FileList | File[]) {
    const remaining = Math.max(0, 4 - photos.length);
    const files = Array.from(fileList).slice(0, remaining);
    if (!files.length) { setPhotoError("You can add up to 4 photos."); return; }
    markDirty(); setPhotoError(""); setPhotoUploading(true);
    for (const [index, file] of files.entries()) {
      setPhotoProgress(`Uploading ${index + 1} of ${files.length}…`);
      try {
        const uploaded = await uploadImage(file, "quest");
        setPhotos(current => [...current, { ...uploaded, name: file.name }]);
      } catch (reason) {
        setPhotoError(reason instanceof Error ? reason.message : `Could not upload ${file.name}.`);
      }
    }
    setPhotoProgress(""); setPhotoUploading(false);
    if (photoInput.current) photoInput.current.value = "";
  }
  function handlePhotoDrop(event: DragEvent<HTMLButtonElement>) { event.preventDefault(); if (!busy && !photoUploading) void addFiles(event.dataTransfer.files); }
  function reorderPhoto(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= photos.length) return;
    markDirty(); setPhotos(current => { const next = [...current]; [next[index], next[target]] = [next[target], next[index]]; return next; });
  }
  function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) { if (event.currentTarget.files?.length) void addFiles(event.currentTarget.files); }

  async function resolveTypedAddress(value: string, target: "pickup" | "dropoff") {
    setError("");
    try {
      const response = await apiFetch("/api/resolve-address", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: value }) });
      const body = await response.json().catch(() => null);
      if (response.status === 409 && Array.isArray(body?.suggestions)) {
        const suggestions = body.suggestions.map(toGeocodedAddress).filter((address: GeocodedAddress | null): address is GeocodedAddress => Boolean(address));
        if (target === "pickup") setPickupSuggestions(suggestions); else setLegacyDropoffSuggestions(suggestions);
        setError(body.msg ?? "Choose a matching address from the suggestions.");
        return;
      }
      if (!response.ok) throw new Error(body?.msg ?? "Could not confirm that address. Choose a suggestion instead.");
      const address = body?.data && toGeocodedAddress(body.data);
      if (!address) throw new Error("Choose a confirmed address from the suggestions.");
      if (target === "pickup") { setPickup(address); setPickupSuggestions([]); if (address.roomNumber) setPickupRoom(address.roomNumber); }
      else { setDropoff(address); setLegacyDropoffSuggestions([]); if (address.roomNumber) setDropoffRoom(address.roomNumber); }
      markDirty();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not confirm that address."); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || photoUploading) return;
    const fields = new FormData(event.currentTarget);
    const amount = Number(pay);
    if (!inputSchemas.boundedText(title, 80)) { setError("Add a short quest title (up to 80 characters)."); return; }
    if (!inputSchemas.boundedText(description, 1000)) { setError("Add a description (up to 1,000 characters)."); return; }
    if (!Number.isFinite(amount) || amount < 3 || !inputSchemas.rewardCents(Math.round(amount * 100))) { setError(`Reward must be between $3.00 and $${(MAX_REWARD_CENTS / 100).toFixed(2)}.`); return; }
    const start = new Date();
    const end = deadlinePreset === "Custom" ? new Date(`${fields.get("endDate")}T${fields.get("endTime")}`) : endDate;
    if (!Number.isFinite(end.getTime()) || end <= start || end.getTime() <= Date.now()) { setError("Choose a future deadline."); return; }
    const selectedCategory = String(fields.get("category") ?? "");
    if (!categoryOptions.includes(selectedCategory)) { setError("Choose a quest category."); return; }
    const pickupAddress = pickup?.address || String(fields.get("request-pickup") ?? "").trim();
    const wantsSecondLocation = selectedCategory === "Delivery" ? !sameLocation : isLostFound && includeSecondLocation;
    const dropoffAddress = sameLocation && selectedCategory === "Delivery" ? pickupAddress : dropoff?.address || String(fields.get("request-dropoff") ?? "").trim();
    if (!pickupAddress || (wantsSecondLocation && !dropoffAddress)) { setError(wantsSecondLocation ? "Enter both locations or choose the same pickup and return location." : "Enter a quest location."); return; }
    if (!inputSchemas.roomNumber(pickupRoom.trim()) || (wantsSecondLocation && !inputSchemas.roomNumber(dropoffRoom.trim()))) { setError("Enter a valid room number."); return; }
    const pickupLocation = { ...(pickup ?? { typedAddress: pickupAddress }), roomNumber: pickupRoom.trim() || undefined, additionalInstructions: pickupInstructions.trim() || undefined };
    const dropoffLocation = selectedCategory === "Delivery" && sameLocation
      ? { ...pickupLocation }
      : wantsSecondLocation ? { ...(dropoff ?? { typedAddress: dropoffAddress }), roomNumber: dropoffRoom.trim() || undefined, additionalInstructions: dropoffInstructions.trim() || undefined } : null;
    const policyError = addressPolicyError(pickupAddress, pickupInstructions) || (dropoffLocation ? addressPolicyError(dropoffAddress, dropoffInstructions) : "");
    if (policyError) { setError(policyError); return; }

    setBusy(true); setError("");
    try {
      const imageIds = photos.map(photo => photo.id);
      const bodyPayload = {
        title: title.trim(), description: description.trim(), pay: amount, category: selectedCategory, paymentMethod,
        start: start.toISOString(), end: end.toISOString(),
        ...(dropoffLocation ? { pickup: pickupAddress, dropoff: sameLocation ? pickupAddress : dropoffAddress, pickupLocation, dropoffLocation }
          : { location: pickupLocation }),
        ...(imageIds.length ? { imageIds, imageId: imageIds[0] } : {}),
      };
      const response = await apiFetch("/api/post-request", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": submissionKey.current }, body: JSON.stringify(bodyPayload) });
      const result = await response.json().catch(() => null);
      if (!response.ok) { setError(result?.msg ?? "Could not post the quest. Your entries are still here; please try again."); return; }
      const created = result?.data;
      const id = created?.id ?? created?._id;
      const message = result?.msg ?? "Quest posted.";
      resetForm();
      onPosted(message, typeof id === "string" || typeof id === "number" ? id : undefined);
    } catch { setError("Could not reach Busy Beaver. Your entries are still here; please try again."); }
    finally { setBusy(false); }
  }

  const pickupSummary = pickup && (pickup.buildingName || pickup.displayLabel || pickup.address);
  const dropoffSummary = dropoff && (dropoff.buildingName || dropoff.displayLabel || dropoff.address);
  const showDropoff = category === "Delivery" ? !sameLocation : isLostFound && includeSecondLocation;
  const deadlineMessage = deadlinePreset === "Today" && todayUnavailable
    ? "No time remains today. Choose another deadline."
    : Number.isFinite(endDate.getTime()) ? dueLabel(endDate) : "Choose a valid deadline.";
  return <dialog ref={dialog} aria-labelledby="post-request-title"
    onClick={event => { if (event.target === dialog.current) requestClose(); }}
    onCancel={event => { event.preventDefault(); requestClose(); }}
    className="post-request-dialog">
    <div className="post-request-header"><div><h2 id="post-request-title">Post a quest</h2></div><button type="button" onClick={requestClose} disabled={busy || photoUploading} aria-label="Close post a quest" className="post-request-close"><Icon name="x" size={19} /></button></div>
    <form onSubmit={submit} onChange={() => { markDirty(); setError(""); }} aria-busy={busy} className="post-request-form">
      <div className="post-request-scroll">
        <section className="post-request-section" aria-label="Quest details">
          <div className="post-request-group">
            <div className="post-request-label-row"><label className="post-request-label" htmlFor="quest-title">Title</label>{title.length >= 64 && <span id="quest-title-limit" className="post-request-counter">{80 - title.length} left</span>}</div>
            <input id="quest-title" name="title" aria-describedby={title.length >= 64 ? "quest-title-limit" : undefined} value={title} onChange={event => setTitle(event.target.value)} maxLength={80} placeholder="e.g. Move a desk to New House" required className={inputClass} />
          </div>
          <div className="post-request-group">
            <div className="post-request-label-row"><label className="post-request-label" htmlFor="quest-description">What do you need?</label>{description.length >= 900 && <span id="quest-description-limit" className="post-request-counter">{1_000 - description.length} left</span>}</div>
            <textarea id="quest-description" name="description" aria-describedby={description.length >= 900 ? "quest-description-limit" : undefined} value={description} onChange={event => setDescription(event.target.value)} maxLength={1000} rows={2} placeholder="Include anything a helper should know." required className={`${inputClass} post-request-description`} />
          </div>
          <div className="post-request-category-location">
            <label className="post-request-group"><span className="post-request-label">Category</span><select id="quest-category" name="category" value={category} onChange={event => setCategory(event.target.value)} required className={inputClass}><option value="" disabled>Choose a category</option>{categoryOptions.map(option => <option key={option}>{option}</option>)}</select></label>
            <AddressLookup key={`${open ? "open" : "closed"}:${initialPickup ? `${initialPickup.lat},${initialPickup.lng}` : "empty"}`} id="request-pickup" label={locationCaption} placeholder="MIT building or address" initialAddress={initialPickup} initialSuggestions={pickupSuggestions} onSelect={address => { setPickup(address); if (address?.roomNumber) setPickupRoom(address.roomNumber); setPickupInstructions(address?.additionalInstructions ?? ""); }} onUseTypedAddress={value => void resolveTypedAddress(value, "pickup")} />
          </div>
          {pickup && <div className="post-request-location-summary"><Icon name="location" size={17} /><div><strong>{pickupSummary}</strong>{pickupRoom && <span> · Room {pickupRoom}</span>}<p>{pickup.buildingId ? `${pickup.buildingId} · ` : ""}{pickup.streetAddress || pickup.subtitle || pickup.address}</p></div></div>}
          {category === "Delivery" && <label className="post-request-secondary-toggle"><input type="checkbox" checked={sameLocation} onChange={event => setSameLocation(event.target.checked)} />Use the same pickup and drop-off location</label>}
          {category !== "Delivery" && isLostFound && <label className="post-request-secondary-toggle"><input type="checkbox" checked={includeSecondLocation} onChange={event => setIncludeSecondLocation(event.target.checked)} />Add a return or meeting location</label>}
          {showDropoff && <div className="post-request-secondary-location"><AddressLookup id="request-dropoff" label={category === "Delivery" ? "Drop-off" : "Return or meeting location"} placeholder="MIT building or address" initialValue={dropoffPrefill.text} initialAddress={resolvedDropoffPrefill ?? dropoffPrefill.address} initialSuggestions={legacyDropoffSuggestions} onSelect={address => { dropoffEdited.current = true; setDropoff(address); if (address?.roomNumber) setDropoffRoom(address.roomNumber); setDropoffInstructions(address?.additionalInstructions ?? ""); }} onUseTypedAddress={value => void resolveTypedAddress(value, "dropoff")} />{dropoff && <div className="post-request-location-summary"><Icon name="location" size={17} /><div><strong>{dropoffSummary}</strong>{dropoffRoom && <span> · Room {dropoffRoom}</span>}<p>{dropoff.buildingId ? `${dropoff.buildingId} · ` : ""}{dropoff.streetAddress || dropoff.subtitle || dropoff.address}</p></div></div>}</div>}
          <details className="post-request-disclosure"><summary>Room or meeting instructions</summary><div className="post-request-location-detail-grid">
            <label>Room number (optional)<input value={pickupRoom} onChange={event => setPickupRoom(event.target.value)} maxLength={30} placeholder="e.g. 407" className={inputClass} /><span>Room numbers are user-provided. Outdoor routing uses the building coordinates.</span></label>
            <label>{category === "Delivery" ? "Pickup instructions" : "Meeting instructions"}<textarea value={pickupInstructions} onChange={event => setPickupInstructions(event.target.value)} maxLength={300} rows={2} placeholder="Lobby or entrance details" className={inputClass} /></label>
            {showDropoff && <><label>{category === "Delivery" ? "Drop-off room" : "Return or meeting room"} (optional)<input value={dropoffRoom} onChange={event => setDropoffRoom(event.target.value)} maxLength={30} placeholder="e.g. 407" className={inputClass} /></label><label>{category === "Delivery" ? "Drop-off instructions" : "Return or meeting instructions"}<textarea value={dropoffInstructions} onChange={event => setDropoffInstructions(event.target.value)} maxLength={300} rows={2} placeholder="Lobby or entrance details" className={inputClass} /></label></>}
          </div></details>
        </section>

        <section className="post-request-section" aria-label="Reward and deadline">
          <div className="post-request-pair">
            <div className="post-request-group"><label htmlFor="quest-reward" className="post-request-label">Reward</label><div className="post-request-money"><span aria-hidden="true">$</span><input id="quest-reward" name="pay" type="number" inputMode="decimal" min="3" max={(MAX_REWARD_CENTS / 100).toFixed(2)} step="0.01" value={pay} onChange={event => setPay(event.target.value)} required className={inputClass} /></div></div>
            <div className="post-request-group"><label htmlFor="quest-deadline" className="post-request-label">Deadline</label><select id="quest-deadline" aria-describedby="quest-deadline-result" value={deadlinePreset} onChange={event => chooseDeadline(event.target.value as DeadlinePreset)} className={inputClass}>{deadlineOptions.map(option => <option key={option} disabled={option === "Today" && todayUnavailable}>{option}</option>)}</select>{deadlinePreset !== "Custom" && <p id="quest-deadline-result" className="post-request-help">{deadlineMessage}</p>}</div>
          </div>
          {deadlinePreset === "Custom" && <><div className="post-request-pair"><label className="post-request-group"><span className="post-request-label">Date</span><input type="date" name="endDate" min={localDateValue(now)} value={customDate} onChange={event => setCustomDate(event.target.value)} required className={inputClass} /></label><label className="post-request-group"><span className="post-request-label">Time</span><input type="time" name="endTime" value={customTime} onChange={event => setCustomTime(event.target.value)} required className={inputClass} /></label></div><p id="quest-deadline-result" className="post-request-help">{deadlineMessage}</p></>}
          <details className="post-request-disclosure"><summary>Payment method <span>{paymentMethod}</span></summary><div className="post-request-group post-request-payment-details">
            <select aria-label="Payment method" value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)} className={inputClass}>{paymentMethods.map(method => <option key={method}>{method}</option>)}</select>
            <p className="post-request-help">Pay the helper directly using the selected method.</p>
          </div></details>
        </section>

        <section className="post-request-section" aria-label="Quest photos">
          <div className="post-request-photo-block">
            <input ref={photoInput} type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" multiple hidden onChange={handlePhotoChange} />
            {!photos.length ? <button type="button" className="post-request-dropzone" disabled={busy || photoUploading} onClick={() => photoInput.current?.click()} onDragOver={event => event.preventDefault()} onDrop={handlePhotoDrop}>
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6"><path d="M4 5a2 2 0 0 1 2-2h8M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M15 3h6m-3-3v6M8 16l3-3 2 2 2-2 3 3M8 9h.01" /></svg>
              <strong>{photoUploading ? photoProgress : "Add photos"}</strong><span>Optional · up to 4</span>
            </button> : <div className="post-request-photos">{photos.map((photo, index) => <figure key={photo.id} draggable={!photoUploading} onDragStart={event => { event.dataTransfer.setData("text/plain", String(index)); }} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); const from = Number(event.dataTransfer.getData("text/plain")); if (Number.isInteger(from) && from !== index) setPhotos(current => { const next = [...current]; const [item] = next.splice(from, 1); next.splice(index, 0, item); markDirty(); return next; }); }} className="post-request-photo"><button type="button" className="post-request-photo-preview" aria-label={`Preview photo ${index + 1}: ${photo.name}`} onClick={event => { photoPreviewTrigger.current = event.currentTarget; setPhotoPreviewIndex(index); }}><img src={photo.url} alt={photo.name} /><span>View</span></button><figcaption>{index === 0 ? "Primary photo" : photo.name}</figcaption><div className="post-request-photo-actions"><button type="button" aria-label={`Move photo ${index + 1} earlier`} disabled={index === 0 || photoUploading} onClick={() => reorderPhoto(index, -1)}>←</button><button type="button" aria-label={`Move photo ${index + 1} later`} disabled={index === photos.length - 1 || photoUploading} onClick={() => reorderPhoto(index, 1)}>→</button><button type="button" aria-label={`Remove photo ${index + 1}`} disabled={photoUploading} onClick={() => { markDirty(); setPhotos(current => current.filter(item => item.id !== photo.id)); }}>×</button></div></figure>)}
              {photos.length < 4 && <button type="button" className="post-request-add-photo" disabled={busy || photoUploading} onClick={() => photoInput.current?.click()}><span aria-hidden="true">＋</span>Add more</button>}</div>}
            {photoUploading && <p role="status" className="post-request-help">{photoProgress}</p>}{photoError && <p role="alert" className="post-request-error">{photoError}</p>}
          </div>
        </section>
      </div>
      <div className="post-request-submit-bar">{error && <p role="alert" className="post-request-error mb-2">{error}</p>}<button type="submit" disabled={busy || photoUploading} className="post-request-submit">{photoUploading ? photoProgress || "Uploading photos…" : busy ? "Posting…" : "Post quest"}</button></div>
    </form>
    {confirmDiscard && <div className="post-request-confirm"><div role="alertdialog" aria-modal="true" aria-labelledby="discard-title" className="post-request-confirm-card"><h3 id="discard-title">Discard this quest?</h3><p>Your title, details, and photos will be cleared.</p><div><button type="button" onClick={() => setConfirmDiscard(false)}>Keep editing</button><button type="button" onClick={discardAndClose}>Discard quest</button></div></div></div>}
    {photoPreviewIndex !== null && photos[photoPreviewIndex] && <div ref={photoPreviewRef} role="dialog" aria-modal="true" aria-label={`Photo ${photoPreviewIndex + 1} of ${photos.length}`} tabIndex={-1} className="post-request-photo-lightbox" onClick={event => { if (event.target === event.currentTarget) setPhotoPreviewIndex(null); }}><button type="button" className="post-request-photo-lightbox-close" aria-label="Close photo preview" onClick={() => setPhotoPreviewIndex(null)}>×</button><button type="button" className="post-request-photo-lightbox-nav" aria-label="Previous photo" disabled={photos.length < 2} onClick={() => setPhotoPreviewIndex((photoPreviewIndex + photos.length - 1) % photos.length)}>‹</button><img src={photos[photoPreviewIndex].url} alt={photos[photoPreviewIndex].name} /><button type="button" className="post-request-photo-lightbox-nav" aria-label="Next photo" disabled={photos.length < 2} onClick={() => setPhotoPreviewIndex((photoPreviewIndex + 1) % photos.length)}>›</button><p>{photoPreviewIndex + 1} of {photos.length} · {photos[photoPreviewIndex].name}</p></div>}
  </dialog>;
}
