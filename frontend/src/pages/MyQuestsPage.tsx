import { apiFetch } from "../api";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Icon from "../components/Icon";
import { useAuth } from "../AuthContext";
import type { DeliveryFields } from "../data/requests";

type Quest = DeliveryFields & {
  _id: string;
  requester?: string | null;
  helper?: string | null;
  status?: string;
  moderationStatus?: "approved" | "pending_review" | "rejected";
  moderationMessage?: string | null;
  expired?: boolean;
  expirationGraceUntil?: string | null;
  lastCancellation?: { role?: string; reason?: string; previousAcceptor?: string | null; at?: string | null } | null;
  title?: string;
  description: string;
  category?: string;
  pay: number;
  start: string | null;
  end: string | null;
  createdAt?: string;
  acceptedAt?: string | null;
  completionSubmission?: { submittedAt?: string | null } | null;
  requesterApprovedAt?: string | null;
  paymentSentAt?: string | null;
  paymentConfirmedAt?: string | null;
  reviewSubmitted?: boolean;
};
type Tab = "current" | "posted" | "accepted" | "past";
const activeStatuses = new Set(["open", "in_progress", "pending_review", "awaiting_payment", "payment_sent", "disputed", "expired"]);
const inputClass = "mt-1 w-full rounded-lg border border-[#BED8D4] bg-white p-3";
const tabs: { id: Tab; label: string }[] = [
  { id: "current", label: "Current" }, { id: "posted", label: "Posted" }, { id: "accepted", label: "Accepted" }, { id: "past", label: "History" },
];

function nextAction(quest: Quest, user: string) {
  const requester = quest.requester === user;
  if (requester && quest.status === "pending_review") return "Review completion";
  if (requester && quest.status === "awaiting_payment") return "Send reward";
  if (!requester && quest.status === "payment_sent") return "Confirm receipt";
  if (requester && quest.moderationStatus === "rejected") return "View changes needed";
  if (requester && (quest.expired || quest.status === "expired")) return "Review expired quest";
  if (!requester && quest.status === "in_progress") return "Continue quest";
  return "";
}

function statusText(quest: Quest, expired: boolean, requester: boolean) {
  if (quest.moderationStatus === "pending_review") return "Awaiting publication";
  if (quest.moderationStatus === "rejected") return "Changes needed";
  if (expired) return "Expired";
  if (quest.status === "pending_review") return requester ? "Your review needed" : "Waiting for review";
  if (quest.status === "awaiting_payment") return requester ? "Reward due" : "Waiting for reward";
  if (quest.status === "payment_sent") return requester ? "Waiting for receipt confirmation" : "Reward reported sent";
  if (quest.status === "in_progress") return "In progress";
  return (quest.status ?? "Open").replaceAll("_", " ");
}

function localDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export default function MyQuestsPage({ refreshKey, editQuestId, onEditOpened, onPostQuest, onChanged, onViewQuest }: {
  refreshKey: number; editQuestId: string; onEditOpened: () => void; onPostQuest: () => void; onChanged: () => void; onViewQuest: (id: string) => void;
}) {
  const { userKerb } = useAuth();
  const [quests, setQuests] = useState<Quest[]>([]);
  const [tab, setTab] = useState<Tab>("current");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Quest | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [extending, setExtending] = useState<Quest | null>(null);
  const [cancellingId, setCancellingId] = useState("");
  const [clockNow, setClockNow] = useState(0);

  useEffect(() => {
    const initialTick = window.setTimeout(() => setClockNow(Date.now()), 0);
    const timer = window.setInterval(() => setClockNow(Date.now()), 30_000);
    return () => { window.clearTimeout(initialTick); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    apiFetch("/api/my-quests", { signal: controller.signal })
      .then(async response => {
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.msg ?? "Could not load your quests.");
        return result?.data as Quest[];
      })
      .then(data => setQuests(data ?? []))
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load your quests."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refreshKey]);

  useEffect(() => {
    if (!editQuestId) return;
    const quest = quests.find(item => item._id === editQuestId);
    if (quest) { setTab("posted"); setEditing(quest); setActionError(""); onEditOpened(); }
  }, [editQuestId, quests, onEditOpened]);

  const visibleQuests = useMemo(() => {
    const filtered = quests.filter(quest => {
      const terminal = !activeStatuses.has(quest.status ?? "open");
      if (tab === "past") return terminal;
      if (terminal) return false;
      if (tab === "current") return true;
      return tab === "posted" ? quest.requester === userKerb : quest.helper === userKerb;
    });
    return tab === "current" ? filtered.sort((a, b) => Number(Boolean(nextAction(b, userKerb))) - Number(Boolean(nextAction(a, userKerb)))) : filtered;
  }, [quests, tab, userKerb]);
  const attentionCount = tab === "current" ? visibleQuests.filter(quest => nextAction(quest, userKerb)).length : 0;

  async function removeQuest(quest: Quest) {
    if (!window.confirm(quest.status === "expired" || quest.expired ? "Delete this expired quest?" : "Delete this open quest?")) return;
    setActionError("");
    try {
      const response = await apiFetch(`/api/requests/${quest._id}`, { method: "DELETE" });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not delete the quest.");
      setQuests(current => current.filter(item => item._id !== quest._id));
      onChanged();
    } catch (reason) { setActionError(reason instanceof Error ? reason.message : "Could not reach Busy Beaver."); }
  }

  async function cancelAcceptedQuest(quest: Quest) {
    if (cancellingId || !window.confirm("Cancel your participation in this quest?")) return;
    setCancellingId(quest._id); setActionError("");
    try {
      const response = await apiFetch(`/api/requests/${quest._id}/cancel`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "The acceptor cancelled from My quests." }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not cancel participation in this quest.");
      onChanged();
    } catch (reason) { setActionError(reason instanceof Error ? reason.message : "Could not reach Busy Beaver."); }
    finally { setCancellingId(""); }
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || saving) return;
    const values = new FormData(event.currentTarget);
    setActionError("");
    if (!Number.isFinite(Number(values.get("pay"))) || Number(values.get("pay")) < 3) { setActionError("The reward must be at least $3."); return; }
    setSaving(true);
    try {
      const response = await apiFetch(`/api/requests/${editing._id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: String(values.get("description")).trim(), category: String(values.get("category")),
          pay: Number(values.get("pay")), start: new Date(String(values.get("start"))).toISOString(), end: new Date(String(values.get("end"))).toISOString(),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not update the quest.");
      setEditing(null); onChanged();
    } catch (reason) { setActionError(reason instanceof Error ? reason.message : "Could not update the quest."); }
    finally { setSaving(false); }
  }

  async function extendDeadline(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!extending || saving) return;
    const values = new FormData(event.currentTarget);
    const endValue = String(values.get("end") ?? "");
    const end = new Date(endValue);
    if (!endValue || !Number.isFinite(end.getTime()) || end.getTime() <= Date.now()) { setActionError("Choose a future deadline."); return; }
    setSaving(true); setActionError("");
    try {
      const response = await apiFetch(`/api/requests/${extending._id}/extend`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ end: end.toISOString() }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not extend the deadline.");
      setExtending(null); onChanged();
    } catch (reason) { setActionError(reason instanceof Error ? reason.message : "Could not extend the deadline."); }
    finally { setSaving(false); }
  }

  return <main className="min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-5 py-8 sm:px-8">
    <section className="mx-auto max-w-5xl">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div><h1 className="product-page-title">Activity</h1><p className="mt-1.5 text-sm text-[var(--sq-text-muted)]">Track the quests you’ve posted or accepted.</p></div>
      </header>
      <nav aria-label="Quest sections" className="workspace-tabs grid grid-cols-4">
        {tabs.map(item => <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} onClick={() => { setTab(item.id); setActionError(""); }} className="px-1 py-3 text-sm font-bold">{item.label}</button>)}
      </nav>
      {actionError && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{actionError}</p>}
      {loading ? <p role="status" className="py-8 text-center text-sm text-slate-500">Loading your quests…</p> : error ? <p role="alert" className="rounded-xl border border-red-200 bg-white p-5 text-sm text-red-700">{error}</p> : visibleQuests.length === 0 ? <div className="py-16 text-center"><p className="font-normal text-slate-600">{tab === "posted" ? "You haven’t posted a quest yet." : tab === "accepted" ? "Accept a quest to view accepted quests." : tab === "current" ? "You have no active quests." : "No past quests"}</p>{(tab === "posted" || tab === "current") && <button type="button" onClick={onPostQuest} className="sq-button mt-4">Post a quest</button>}</div> : <div className="grid gap-3">{visibleQuests.map((quest, index) => {
        const action = nextAction(quest, userKerb);
        const isOwnPost = quest.requester === userKerb;
        const isExpired = quest.status === "expired" || ((quest.status ?? "open") === "open" && Boolean(quest.expired));
        const isOpen = (quest.status ?? "open") === "open" && !isExpired;
        const graceUntil = quest.expirationGraceUntil ? new Date(quest.expirationGraceUntil).getTime() : quest.end ? new Date(quest.end).getTime() + 24 * 60 * 60 * 1000 : 0;
        const remainingMs = Math.max(0, graceUntil - clockNow);
        const remainingText = `${Math.floor(remainingMs / 3_600_000)}h ${Math.floor((remainingMs % 3_600_000) / 60_000)}m`;
        const reopenedMessage = quest.lastCancellation?.role === "acceptor" && quest.status === "open" ? "The acceptor cancelled. Your quest has been reopened." : "";
        const expiredMessage = isExpired ? quest.lastCancellation?.role === "acceptor"
          ? "The acceptor cancelled. Your quest has expired."
          : "Your quest has expired." : "";
        return <Fragment key={quest._id}>
          {tab === "current" && (index === 0 || index === attentionCount) && <h2 className="mt-2 text-lg font-extrabold tracking-tight">{index < attentionCount ? "Needs your attention" : "Other active quests"}</h2>}
          <article className="activity-row min-w-0 rounded-xl border border-[var(--sq-border)] bg-[var(--sq-surface)] p-4 sm:p-5">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-4"><div className="min-w-0 flex-1"><span className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${isExpired || quest.status === "completed" ? "bg-slate-100 text-slate-600" : quest.moderationStatus === "pending_review" ? "bg-amber-50 text-amber-800" : quest.moderationStatus === "rejected" ? "bg-red-50 text-red-700" : quest.status === "open" ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-sky-700"}`}>{statusText(quest, isExpired, isOwnPost)}</span><h3 className="mt-2 max-w-full text-lg font-extrabold [overflow-wrap:anywhere]"><a href={"/quests/" + quest._id} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onViewQuest(quest._id); } }} className="hover:underline underline-offset-3">{quest.title ?? quest.description}</a></h3>{quest.title && quest.description !== quest.title && tab !== "current" && <p className="mt-1 line-clamp-2 max-w-full text-sm text-[var(--sq-text-muted)] [overflow-wrap:anywhere]">{quest.description}</p>}<p className="mt-2 text-xs text-slate-500">{isOwnPost ? "Posted by you" : "Accepted by you"}{quest.end ? ` · Due ${new Date(quest.end).toLocaleString()}` : ""}{quest.category ? ` · ${quest.category}` : ""}</p>
            {isOwnPost && quest.moderationStatus && quest.moderationStatus !== "approved" && <p className={`mt-2 text-sm ${quest.moderationStatus === "rejected" ? "text-red-700" : "text-amber-800"}`}>{quest.moderationMessage}</p>}
            {reopenedMessage && <p className="mt-2 text-sm text-[#08679e]">{reopenedMessage}</p>}
            {expiredMessage && <p className="mt-2 text-sm text-slate-600">{expiredMessage} {remainingMs > 0 ? `This quest will be automatically removed in ${remainingText}. Extend your deadline to make it available again.` : "This quest is being archived."}</p>}
          </div><div className="shrink-0 text-right"><span className="block text-xs text-slate-500">Reward</span><span className="text-xl font-extrabold tabular-nums text-[var(--sq-link)]">${Number(quest.pay).toFixed(2)}</span></div></div>
          {(tab !== "current" && (isOwnPost || quest.helper === userKerb)) && <details onClick={event => event.stopPropagation()} className="mt-4 border-t border-[#BED8D4] pt-3"><summary className="cursor-pointer text-sm font-bold">Quest history</summary><ol aria-label="Quest progress timeline" className="mt-3 grid gap-3 border-l-2 border-[#BED8D4] pl-4 text-sm">{[
            { label: "Quest posted", at: quest.createdAt },
            { label: "Quest accepted", at: quest.acceptedAt },
            { label: "Completion submitted", at: quest.completionSubmission?.submittedAt },
            { label: "Completion approved", at: quest.requesterApprovedAt },
            { label: "Reward sent", at: quest.paymentSentAt },
            { label: "Payment confirmed", at: quest.paymentConfirmedAt },
          ].map(item => <li key={item.label} className="relative"><span className={`absolute -left-[1.35rem] top-1 h-3 w-3 rounded-full border-2 ${item.at ? "border-[#2081C3] bg-[#2081C3]" : "border-slate-300 bg-white"}`} /><span className={item.at ? "font-semibold" : "text-slate-400"}>{item.label}</span>{item.at && <time className="ml-2 text-xs text-slate-500">{new Date(item.at).toLocaleString()}</time>}</li>)}</ol></details>}
          <div className="mt-3 flex flex-wrap gap-2 empty:hidden">{tab === "current" && action && <button type="button" onClick={() => onViewQuest(quest._id)} className="sq-button">{action}</button>}{tab === "posted" && isOpen && <>{quest.moderationStatus !== "pending_review" && <button type="button" onClick={event => { event.stopPropagation(); setEditing(quest); setActionError(""); }} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold hover:bg-[#EAF3F2]">Edit quest</button>}<button type="button" onClick={event => { event.stopPropagation(); void removeQuest(quest); }} className="rounded-lg border border-red-200 px-4 py-2 text-sm font-bold text-red-700 hover:bg-red-50">Delete quest</button></>}{tab === "posted" && isOwnPost && isExpired && remainingMs > 0 && <><button type="button" onClick={event => { event.stopPropagation(); setExtending(quest); setActionError(""); }} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold hover:bg-[#EAF3F2]">Extend deadline</button><button type="button" onClick={event => { event.stopPropagation(); setEditing(quest); setActionError(""); }} className="rounded-lg bg-[#08679e] px-4 py-2 text-sm font-bold text-white hover:bg-[#075785]">Repost quest</button><button type="button" onClick={event => { event.stopPropagation(); void removeQuest(quest); }} className="rounded-lg border border-red-200 px-4 py-2 text-sm font-bold text-red-700 hover:bg-red-50">Delete quest</button></>}{tab === "accepted" && <><button type="button" onClick={event => { event.stopPropagation(); onViewQuest(quest._id); }} className="rounded-lg bg-[#08679e] px-4 py-2 text-sm font-bold text-white">View progress</button>{(quest.category === "Delivery" ? quest.status === "in_progress" && ["accepted", "heading_to_pickup", "arrived_at_pickup"].includes(quest.deliveryStage ?? "") : ["in_progress", "pending_review", "awaiting_payment"].includes(quest.status ?? "open")) && <button type="button" disabled={Boolean(cancellingId)} onClick={event => { event.stopPropagation(); void cancelAcceptedQuest(quest); }} className="rounded-lg border border-red-200 px-4 py-2 text-sm font-bold text-red-700 hover:bg-red-50 disabled:opacity-60">{cancellingId === quest._id ? "Cancelling…" : "Cancel"}</button>}</>}{tab === "past" && <><span className="self-center text-sm text-slate-500">{isOwnPost ? "Posted by you" : "Accepted by you"}</span>{quest.status === "completed" && !quest.reviewSubmitted && <button type="button" onClick={event => { event.stopPropagation(); onViewQuest(quest._id); }} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold text-[#08679e]">Leave a review</button>}{quest.status === "completed" && quest.reviewSubmitted && <span className="self-center text-sm text-slate-500">Review submitted</span>}</>}</div>
          </article>
        </Fragment>;
      })}</div>}
    </section>
    {editing && <div className="fixed inset-0 z-[100] grid place-items-center bg-[#102A3A]/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !saving) setEditing(null); }}><section role="dialog" aria-modal="true" aria-labelledby="edit-quest-title" className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl bg-[#F7F9F9] p-6 shadow-xl"><div className="mb-5 flex items-center justify-between"><h2 id="edit-quest-title" className="text-xl font-extrabold">{editing.status === "expired" || editing.expired ? "Repost quest" : "Edit quest"}</h2><button type="button" onClick={() => setEditing(null)} aria-label="Close edit quest" className="rounded-md p-2 hover:bg-[#BED8D4]/40"><Icon name="x" size={20} /></button></div><form className="grid gap-4" onSubmit={event => void saveEdit(event)}><label className="text-sm font-semibold">Description<textarea name="description" className={inputClass} rows={3} maxLength={150} defaultValue={editing.description} required /></label><label className="text-sm font-semibold">Category<select name="category" className={inputClass} defaultValue={editing.category ?? "Delivery"} required>{["Delivery", "Moving", "Home Help", "Tech", "Academic"].map(category => <option key={category}>{category}</option>)}</select></label><label className="text-sm font-semibold">Reward<input name="pay" type="number" min="3" step="0.01" className={inputClass} defaultValue={editing.pay} required /></label><label className="text-sm font-semibold">Starts at<input name="start" type="datetime-local" className={inputClass} defaultValue={localDateTime(editing.start)} required /></label><label className="text-sm font-semibold">Deadline<input name="end" type="datetime-local" className={inputClass} defaultValue={localDateTime(editing.end)} required /></label><p className="text-xs text-slate-500">Pickup and drop-off locations remain as currently posted.</p>{actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}<div className="flex justify-end gap-2"><button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold">Cancel</button><button type="submit" disabled={saving} className="rounded-lg bg-[#08679e] px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{saving ? "Saving…" : editing.status === "expired" || editing.expired ? "Repost quest" : "Save changes"}</button></div></form></section></div>}
    {extending && <div className="fixed inset-0 z-[100] grid place-items-center bg-[#102A3A]/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !saving) setExtending(null); }}><section role="dialog" aria-modal="true" aria-labelledby="extend-quest-title" className="w-full max-w-lg rounded-2xl bg-[#F7F9F9] p-6 shadow-xl"><div className="mb-5 flex items-center justify-between"><h2 id="extend-quest-title" className="text-xl font-extrabold">Extend deadline</h2><button type="button" onClick={() => setExtending(null)} aria-label="Close extend deadline" className="rounded-md p-2 hover:bg-[#BED8D4]/40"><Icon name="x" size={20} /></button></div><form className="grid gap-4" onSubmit={event => void extendDeadline(event)}><label className="text-sm font-semibold">New deadline<input name="end" type="datetime-local" min={localDateTime(new Date(clockNow + 60_000).toISOString())} className={inputClass} required /></label>{actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}<div className="flex justify-end gap-2"><button type="button" onClick={() => setExtending(null)} className="rounded-lg border border-[#BED8D4] px-4 py-2 text-sm font-bold">Cancel</button><button type="submit" disabled={saving} className="rounded-lg bg-[#08679e] px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{saving ? "Saving…" : "Extend deadline"}</button></div></form></section></div>}
  </main>;
}
