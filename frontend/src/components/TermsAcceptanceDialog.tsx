import { useEffect, useRef, useState, type UIEvent } from "react";
import { apiFetch } from "../api";
import { CURRENT_TERMS_VERSION } from "../data/legal";
import { legalDraftReviewNotice, TermsContent } from "../pages/LegalPage";

type Props = {
  onAccepted: () => void;
  onSignOut: () => void;
};

export default function TermsAcceptanceDialog({ onAccepted, onSignOut }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const termsBody = useRef<HTMLDivElement>(null);
  const [hasReadTerms, setHasReadTerms] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;

    // Keep the first-login gate modal. Native <dialog> emits a cancel event
    // for Escape; prevent it at the DOM level so it cannot be dismissed by
    // keyboard or browser-specific dialog behavior.
    const preventDismiss = (event: Event) => event.preventDefault();
    element.addEventListener("cancel", preventDismiss);
    if (!element.open) element.showModal();

    return () => {
      element.removeEventListener("cancel", preventDismiss);
      if (element.open) element.close();
    };
  }, []);

  useEffect(() => {
    const element = termsBody.current;
    if (!element) return;
    const checkForShortContent = () => {
      if (element.scrollHeight <= element.clientHeight + 2) setHasReadTerms(true);
    };
    const frame = window.requestAnimationFrame(checkForShortContent);
    window.addEventListener("resize", checkForShortContent);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", checkForShortContent);
    };
  }, []);

  function trackReading(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 16) setHasReadTerms(true);
  }

  async function acceptTerms() {
    if (!hasReadTerms || !accepted || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await apiFetch("/api/terms/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accepted: true, version: CURRENT_TERMS_VERSION }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not save your acceptance. Please try again.");
      onAccepted();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save your acceptance. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return <dialog
    ref={dialog}
    aria-labelledby="terms-acceptance-title"
    aria-describedby="terms-acceptance-description"
    className="border-t-4 border-t-[var(--sq-brand)] m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-1rem)] max-w-3xl overflow-hidden rounded-2xl border border-[var(--sq-border)] bg-[var(--sq-surface-raised)] p-0 text-[var(--sq-text)] shadow-2xl backdrop:bg-[#102A3A]/60 sm:w-[calc(100%-2rem)]"
  >
    <section className="grid h-[min(46rem,calc(100dvh-2.5rem))] grid-rows-[auto_minmax(5rem,1fr)_auto] gap-4 overflow-y-auto p-4 sm:gap-5 sm:p-7">
      <header className="rounded-xl bg-[var(--sq-surface-soft)] px-4 py-3 sm:px-5 sm:py-4">
        <h1 id="terms-acceptance-title" className="text-xl font-extrabold sm:text-3xl">Read and accept SideQuest’s Terms</h1>
        <p id="terms-acceptance-description" className="mt-2 text-sm leading-relaxed text-[var(--sq-text-muted)]">Read the current Terms and Conditions below. Scroll to the end to enable the acceptance checkbox.</p>
      </header>
      <div ref={termsBody} onScroll={trackReading} tabIndex={0} aria-label="SideQuest Terms and Conditions" className="legal-content min-h-0 overflow-y-auto overscroll-contain rounded-xl border border-[var(--sq-border)] bg-[var(--sq-surface)] p-4 text-sm leading-relaxed sm:p-5">
        <p role="note" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 font-semibold text-amber-950">{legalDraftReviewNotice}</p>
        <TermsContent />
      </div>
      <footer className="grid gap-3 border-t border-[var(--sq-border)] pt-3">
        <label className={`flex items-start gap-3 text-sm font-semibold ${hasReadTerms ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}>
          <input type="checkbox" checked={accepted} disabled={!hasReadTerms || saving} onChange={event => setAccepted(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#08679e]" />
          <span>I have read the Terms and agree to follow these rules while using SideQuest.</span>
        </label>
        <p role="status" className="text-xs text-[var(--sq-text-muted)]">{hasReadTerms ? "Check the box to enable Accept and continue." : "Scroll to the end to unlock the checkbox."}</p>
        {error && <p role="alert" className="text-sm font-semibold text-red-700">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <button type="button" onClick={onSignOut} disabled={saving} className="rounded-lg px-3 py-2 text-sm font-semibold text-[var(--sq-text-muted)] underline underline-offset-4 hover:text-[#08679e] disabled:opacity-50">Sign out instead</button>
          <button type="button" onClick={() => void acceptTerms()} disabled={!hasReadTerms || !accepted || saving} className="rounded-lg bg-[#08679e] min-h-11 px-5 py-2.5 text-sm font-bold text-white hover:bg-[var(--sq-brand-hover)] disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Saving…" : "Accept and continue"}</button>
        </div>
      </footer>
    </section>
  </dialog>;
}
