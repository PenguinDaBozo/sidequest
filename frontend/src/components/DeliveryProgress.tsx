import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "../api";
import type { DeliveryStage, Request } from "../data/requests";
import Icon from "./Icon";

export const deliveryStages: DeliveryStage[] = ["accepted", "heading_to_pickup", "arrived_at_pickup", "picked_up", "heading_to_dropoff", "delivered"];
const labels = ["Quest accepted", "Heading to pickup", "Arrived at pickup", "Item picked up", "Heading to drop-off", "Item delivered"];
const actions = ["Start heading to pickup", "I've arrived", "Confirm pickup", "Start delivery", "Confirm delivery"];
const reversible: DeliveryStage[] = ["heading_to_pickup", "arrived_at_pickup", "heading_to_dropoff"];
const requesterHeadings = ["Your deliverer accepted the quest", "Your deliverer is on the way to pickup", "Your deliverer arrived at pickup", "Your item has been picked up", "Your deliverer is on the way to drop-off", "Your item has been delivered"];

export function deliveryPreviewText(preview: Request["deliveryPreview"]) {
  if (!preview) return "Drop-off details unlock after pickup.";
  const distance = preview.minMeters === 0 ? "under 500 m" : `${preview.minMeters / 1000}–${preview.maxMeters / 1000} km`;
  return `${preview.area} · ${distance} straight-line distance from pickup`;
}

type Props = {
  quest: Request;
  requester: boolean;
  helper: boolean;
  currentKerb: string;
  route?: { distance: string; duration: string; mode: string };
  getLocation: () => { lat: number; lng: number; accuracy: number } | null;
  onRefresh: () => void;
  onQuestUpdate?: (quest: Partial<Request>) => void;
  now: number;
  contact: ReactNode;
  details: ReactNode;
};

export default function DeliveryProgress({ quest: incomingQuest, requester, helper, currentKerb, route, getLocation, onRefresh, onQuestUpdate, now, contact, details }: Props) {
  const [latestQuest, setLatestQuest] = useState<Partial<Request> | null>(null);
  const quest = latestQuest ? { ...incomingQuest, ...latestQuest } : incomingQuest;
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogVersion = useRef<number | undefined>(undefined);
  const [dialogMode, setDialogMode] = useState<"milestone" | "correction">("milestone");
  useEffect(() => {
    if (!latestQuest) return;
    if (incomingQuest.status === latestQuest.status
      && incomingQuest.deliveryStage === latestQuest.deliveryStage
      && incomingQuest.deliveryVersion === latestQuest.deliveryVersion) {
      setLatestQuest(null);
      setError("");
    }
  }, [incomingQuest.status, incomingQuest.deliveryStage, incomingQuest.deliveryVersion, latestQuest]);
  const stage = quest.deliveryStage;
  if (!stage) return null;
  const index = deliveryStages.indexOf(stage);
  const pickingUp = stage === "arrived_at_pickup";
  const active = quest.status === "in_progress";
  const reviewing = quest.status === "pending_review";
  const awaitingPayment = quest.status === "awaiting_payment" || quest.status === "payment_sent";
  const finished = quest.status === "completed";
  const pending = quest.deliveryCorrection?.state === "pending";
  const isRequester = quest.requester ? quest.requester === currentKerb : requester;
  const isHelper = quest.helper ? quest.helper === currentKerb : helper;
  const canAdvance = isHelper && active && !pending && index < 5;
  const canReturn = canAdvance && reversible.includes(stage);
  const canCorrect = isHelper && !pending && ((active && stage === "picked_up") || (reviewing && stage === "delivered"));
  const current = finished ? 9 : awaitingPayment ? 7 : reviewing ? 6 : index;
  const compactPhase = finished || awaitingPayment ? 3 : reviewing ? 2 : index > 0 ? 1 : 0;
  const statusHeading = quest.status === "disputed" ? "Delivery disputed" : quest.status === "cancelled" ? "Delivery cancelled" : finished ? "Quest completed" : awaitingPayment ? "Awaiting external payment" : reviewing ? "Awaiting requester confirmation" : isRequester ? requesterHeadings[index] : labels[index];
  const timeline = [
    ...deliveryStages.map((key, i) => ({ label: labels[i], at: quest.deliveryMilestones?.[key] ?? (i === 0 ? quest.acceptedAt : null) })),
    { label: "Awaiting completion confirmation", at: quest.deliveryMilestones?.delivered ?? quest.completionSubmission?.submittedAt },
    { label: "Awaiting external payment", at: quest.requesterApprovedAt },
    { label: "Quest completed", at: quest.paymentConfirmedAt },
  ];
  const destination = index >= 3 ? quest.dropoffLocation : quest.pickupLocation;
  const address = index >= 3 ? quest.dropoff || "Drop-off address unavailable" : quest.pickup || quest.location;
  const buildingName = destination?.buildingName;
  const stageLabel = stage === "accepted" ? "Accepted" : labels[index];
  const statusLabel = active ? stageLabel : statusHeading;

  async function update(action: string, fields: object = {}) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setWarning("");
    try {
      const response = await apiFetch(`/api/requests/${quest.id}/delivery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: quest.deliveryVersion ?? 0, operationId: crypto.randomUUID(), ...fields }),
      });
      const result = await response.json().catch(() => null);
      if (result?.proximityWarning) { setWarning(result.msg); return; }
      if (!response.ok) {
        if (response.status === 409) {
          if (result?.data) {
            const updatedQuest = result.data as Partial<Request>;
            setLatestQuest(updatedQuest);
            onQuestUpdate?.(updatedQuest);
          }
          onRefresh();
        }
        throw new Error(result?.msg ?? "Could not update delivery progress.");
      }
      if (result?.data) {
        const updatedQuest = result.data as Partial<Request>;
        setLatestQuest(updatedQuest);
        onQuestUpdate?.(updatedQuest);
      }
      dialog.current?.close();
      onRefresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update delivery progress.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function openDialog(mode: "milestone" | "correction") {
    setWarning("");
    setError("");
    setDialogMode(mode);
    dialogVersion.current = quest.deliveryVersion;
    dialog.current?.showModal();
  }

  const primaryClass = "min-h-11 w-full rounded-full bg-neutral-950 px-4 py-2 text-sm font-bold text-white hover:bg-neutral-800 disabled:opacity-60 lg:rounded-lg lg:bg-[#465f86] lg:hover:bg-[#354b6d]";
  return <section className="active-delivery-progress flex min-h-0 flex-1 flex-col gap-4 text-neutral-950" aria-label="Delivery progress">
    {isRequester ? <div className="active-delivery-heading active-delivery-requester-heading grid gap-2">
      <p className="text-xs uppercase tracking-wide text-neutral-500">{quest.category}</p>
      <div className="flex items-start justify-between gap-4">
        <h1 className="min-w-0 text-xl font-semibold leading-tight [overflow-wrap:anywhere]">{quest.title}</h1>
        <span className="shrink-0 text-xl font-semibold text-[#5688c2]">${quest.reward}</span>
      </div>
      <span className="w-fit rounded-full bg-[#e9efff] px-2.5 py-1 text-xs font-semibold text-[#365d9a]" aria-live="polite">{statusHeading}</span>
      {quest.end && <p className="text-sm text-neutral-600">Due {new Date(quest.end).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
      {active && route && <p className="text-sm text-neutral-600">Estimated arrival at {index >= 3 ? "drop-off" : "pickup"} in about {route.duration}</p>}
    </div> : <div className="active-delivery-heading active-delivery-helper-heading grid gap-3">
      <div className="flex items-center justify-between gap-3 lg:justify-start">
        <span className="rounded-full bg-[#e9efff] px-2 py-0.5 text-xs font-semibold text-[#365d9a] lg:hidden">{statusLabel}</span>
        <p className="text-xs text-neutral-600">Step {index + 1} of {deliveryStages.length}</p>
      </div>
      <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{quest.category}</p>
      <div className="flex items-start justify-between gap-4">
        <h1 className="min-w-0 text-xl font-semibold leading-tight [overflow-wrap:anywhere]">{quest.title}</h1>
        <span className="shrink-0 text-xl font-semibold">${quest.reward}</span>
      </div>
      <p className="text-sm font-medium text-neutral-600" aria-live="polite">{active && stage === "accepted" ? "Head to pickup" : statusHeading}</p>
      {quest.end && <p className="text-sm text-neutral-600">Due {new Date(quest.end).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
      <div className="active-delivery-compact-progress md:hidden" aria-label={`Quest progress: ${["Accepted", "Working", "Review", "Payment"][compactPhase]}`}>
        <div aria-hidden="true" className="grid grid-cols-4 gap-1">{[0, 1, 2, 3].map(phase => <span key={phase} className={`h-1 rounded-full ${phase <= compactPhase ? "bg-[#5688c2]" : "bg-[#e2e4e7]"}`} />)}</div>
        <div className="mt-1 grid grid-cols-4 text-[11px] text-neutral-500"><span className={compactPhase === 0 ? "font-semibold text-neutral-900" : ""}>Accepted</span><span className={compactPhase === 1 ? "font-semibold text-neutral-900" : ""}>Working</span><span className={compactPhase === 2 ? "font-semibold text-neutral-900" : ""}>Review</span><span className={compactPhase === 3 ? "font-semibold text-neutral-900" : ""}>Payment</span></div>
      </div>
      <div aria-label={`Delivery step ${index + 1} of ${deliveryStages.length}: ${labels[index]}`} className="active-delivery-stepbar hidden grid-cols-6 gap-1 lg:gap-0">{deliveryStages.map((key, i) => <span key={key} className={`h-1 rounded-full lg:rounded-none lg:first:rounded-l-full lg:last:rounded-r-full ${i <= index ? "bg-[#5688c2]" : "bg-[#e2e4e7]"}`} />)}</div>
      {active && <div className="grid gap-3 rounded-xl border border-neutral-200 bg-white p-3.5 lg:rounded-lg lg:p-3">
        <p className="text-xs uppercase tracking-wide text-neutral-500 lg:normal-case lg:tracking-normal">{index >= 3 ? "Drop-off location" : "Pickup location"}</p>
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 shrink-0 lg:hidden"><Icon name="location" size={17} /></span>
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold">{buildingName || address}</p>
            {buildingName && buildingName !== address && <p className="mt-1 break-words text-sm text-neutral-600">{address}</p>}
          </div>
        </div>
        {route && <div className="flex items-center justify-between gap-3 border-t border-neutral-200 pt-3 text-sm lg:border-0 lg:pt-0">
          <span className="flex items-center gap-2 font-semibold lg:font-normal lg:text-neutral-600"><span className="lg:hidden"><Icon name={route.mode === "Walking" ? "walk" : route.mode === "Cycling" ? "bike" : "car"} size={15} /></span>{route.distance} · {route.duration}</span>
          <span className="text-xs text-neutral-500 lg:hidden">{route.mode}</span>
        </div>}
      </div>}
    </div>}
    {contact}
    {!isRequester && details}
    {(() => {
      const milestones = <ol className="active-delivery-milestones grid gap-3 pb-1 text-sm">
        {timeline.map(({ label, at }, i) => <li key={label} aria-current={i === current ? "step" : undefined} className={`flex items-center gap-2 ${i === current ? "font-bold text-[#08679e]" : i < current ? "text-slate-700" : "text-slate-500"}`}>
          <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border text-[10px] ${i < current ? "border-emerald-700 text-emerald-700" : i === current ? "border-[#4b68a0] bg-[#4b68a0] text-white" : "border-neutral-300 bg-neutral-100"}`} aria-label={i < current ? "Finished" : i === current ? "Current" : "Upcoming"}>{i < current ? "✓" : i === current ? "•" : ""}</span>
          <span>{label}</span>
          {at && i <= current && <time dateTime={at} className="ml-auto shrink-0 text-xs font-normal text-slate-500">{new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>}
        </li>)}
      </ol>;
      return isRequester ? <section className="active-quest-timeline border-t border-neutral-200 pt-4" aria-label="Quest progress">
        <h2 className="mb-3 text-sm font-semibold">Quest progress</h2>{milestones}
      </section> : <details className="active-quest-timeline group border-t border-neutral-200">
        <summary className="flex cursor-pointer list-none items-center justify-between py-3 text-sm font-semibold">Delivery progress <span className="rotate-90 group-open:-rotate-90"><Icon name="chevron" size={15} /></span></summary>
        {milestones}
      </details>;
    })()}
    {isRequester && details}
    {pending && <div className="rounded-lg bg-[#EAF3F2] p-3 text-sm">
      <p className="font-bold">Delivery correction requested</p>
      <p className="mt-1 break-words">{quest.deliveryCorrection?.reason}</p>
      {isRequester && (active || reviewing) && <div className="mt-3 flex flex-wrap gap-3 font-bold text-[#08679e]">
        <button type="button" disabled={busy} onClick={() => void update("approve_correction")}>Approve correction</button>
        <button type="button" disabled={busy} onClick={() => void update("decline_correction")}>Decline correction</button>
      </div>}
    </div>}
    {quest.deliveryCorrection?.state === "declined" && <p className="text-sm text-slate-600">The correction was declined. Use Report problem if it still needs resolution.</p>}
    {(canAdvance || canReturn || canCorrect) && <div className="delivery-primary-actions sticky bottom-0 z-10 mt-auto grid gap-2 bg-white pb-2 pt-2">
      {canAdvance && <button type="button" disabled={busy} className={primaryClass} onClick={() => pickingUp || index === 4 ? openDialog("milestone") : void update("advance")}>{actions[index]}</button>}
      {(canReturn || canCorrect) && <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-semibold text-[#465f86]">
        {canReturn && <button type="button" disabled={busy} onClick={() => void update("back")}>Return to previous stage</button>}
        {canReturn && quest.deliveryUndoUntil && Date.parse(quest.deliveryUndoUntil) > now && <button type="button" disabled={busy} onClick={() => void update("undo")}>Undo</button>}
        {canCorrect && <button type="button" disabled={busy} onClick={() => openDialog("correction")}>Report incorrect status</button>}
      </div>}
    </div>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <dialog ref={dialog} onClick={event => { if (event.target === event.currentTarget && !busy) dialog.current?.close(); }} className="fixed inset-0 m-auto w-[min(92vw,28rem)] rounded-xl bg-white p-5 text-[#102A3A] shadow-xl backdrop:bg-[#102A3A]/55" aria-labelledby="delivery-confirm-title">
      <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        if (dialogVersion.current !== quest.deliveryVersion || (dialogMode === "correction" ? !canCorrect : !canAdvance || (!pickingUp && index !== 4))) {
          dialog.current?.close();
          setError("The delivery status changed. Check the latest stage before continuing.");
          return;
        }
        if (dialogMode === "correction") {
          const values = new FormData(event.currentTarget);
          void update("request_correction", { reason: String(values.get("reason") ?? "").trim() });
        } else void update("advance", { confirmed: true, proximityAcknowledged: Boolean(warning), location: pickingUp ? getLocation() : null });
      }}>
        <h3 id="delivery-confirm-title" className="text-lg font-bold">{dialogMode === "correction" ? "Request a delivery correction" : pickingUp ? "Confirm pickup" : "Confirm delivery"}</h3>
        {dialogMode === "correction" ? <>
          <p className="text-sm text-slate-700">The requester will review this correction. If the drop-off address was already revealed, the correction cannot undo that disclosure.</p>
          <label className="grid gap-1 text-sm font-semibold">What happened?<textarea key={String(quest.deliveryVersion)} name="reason" required maxLength={500} className="rounded-md border p-2 font-normal" /></label>
        </> : <p className="text-sm text-slate-700">{pickingUp ? "Have you physically collected the requested item? Confirming will notify the requester and unlock the drop-off location." : "Have you successfully delivered the requested item? The requester will be notified to confirm completion."}</p>}
        {warning && <p role="alert" className="rounded bg-amber-50 p-2 text-sm text-amber-900">{warning}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex items-center justify-end gap-3">
          <button type="button" disabled={busy} className="px-3 py-2 text-sm font-bold" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryClass + " max-w-fit"}>{dialogMode === "correction" ? "Send correction request" : warning ? "Confirm pickup anyway" : pickingUp ? "Confirm pickup" : "Confirm delivery"}</button>
        </div>
      </form>
    </dialog>
  </section>;
}
