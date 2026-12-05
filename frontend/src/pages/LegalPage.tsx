import { useEffect, useRef } from "react";

type Props = { page: "terms" | "privacy"; onNavigate?: (page: "help" | "faq") => void };

export const legalDraftReviewNotice = "Draft for review. The SideQuest owner and appropriate legal reviewer must review this content before it is treated as final or published as binding terms.";

export function TermsContent() {
  return <>
    <p>These draft Terms describe how the current SideQuest app works. They are a starting point for review, not final legal terms.</p>
    <section><h2>1. Eligibility and sign-in</h2><p>SideQuest sign-in uses MIT Touchstone through the configured identity provider. An authenticated MIT identity is required by the current app. Sign-in does not mean MIT sponsors, approves, or endorses SideQuest.</p></section>
    <section><h2>2. User responsibilities</h2><p>Provide accurate quest details, locations, timing, and reward information. Review the agreement shown when accepting a quest, communicate respectfully, and use only locations you are allowed to access. Keep passwords, bank details, and other sensitive information out of quest descriptions, messages, and payment instructions.</p></section>
    <section><h2>3. Prohibited quests and activities</h2><p>Do not post or accept quests that involve restricted or locked areas, steam tunnels, rooftops or domes, construction sites, unauthorized entry, unsafe conduct, or other activity disallowed by the app’s safety rules. Do not ask someone to enter a residence hall beyond a lobby or front desk unless they are authorized to do so.</p></section>
    <section><h2>4. Acceptance, progress, and cancellation</h2><p>When a helper accepts an open quest, SideQuest records the agreed task, reward, location, and deadline. Delivery quests reveal the drop-off location only after the helper confirms pickup. Progress actions follow the stages shown in the quest. Cancellation depends on the current stage; after pickup, participants should use Report problem and coordinate a return or resolution. A requester may extend an eligible expired quest during the displayed grace period.</p></section>
    <section><h2>5. Rewards and payment</h2><p>Participants agree on and arrange the reward directly. SideQuest does not process participant payments, collect or hold funds, verify transfers, or issue refunds. The requester reports that payment was sent, and the helper should confirm receipt only after checking that it arrived. A payment status in SideQuest is a participant report, not independent verification.</p></section>
    <section><h2>6. Problems and reports</h2><p>Use Report problem from an active quest to raise an issue. SideQuest may review submitted reports through its moderation workflow. The app does not guarantee a particular outcome or resolve external payment disputes.</p></section>
    <section><h2>7. User content</h2><p>Quest descriptions, instructions, messages, images, and reviews are provided by users. Do not submit content you are not authorized to share or content that violates the app’s safety rules. The app may moderate or remove content using its existing moderation process. The final content and licensing terms need owner and legal review.</p></section>
    <section><h2>8. Account access</h2><p>SideQuest may restrict access using its existing suspension, reporting, and moderation features. The final grounds, notice, appeal, and account-termination process have not been established in this draft and require review.</p></section>
    <section><h2>9. Privacy and location sharing</h2><p>Use only the location information needed for a quest. A delivery drop-off remains hidden from the helper until pickup is confirmed. During an active quest, the helper can choose whether to share live location with the requester; sharing is limited by the quest status. Review the Privacy Policy draft for the app’s current data flows.</p></section>
    <section><h2>10. Platform limitations</h2><p>SideQuest provides tools to post quests, communicate, record progress, and report participant-stated payment status. It does not independently verify user-provided room numbers, quest completion, or external payment. Location suggestions, maps, network availability, and other external services may be incomplete or unavailable.</p></section>
  </>;
}

function PrivacyContent() {
  return <>
    <p>This draft describes data used by the current app. Data retention, deletion, and contact practices need owner and appropriate legal review before publication.</p>
    <section><h2>Information the app uses</h2><ul><li>Identity returned through MIT Touchstone and Cloudflare Access, including an account identifier and email used to associate the session with a SideQuest profile.</li><li>Profile details such as username, display name, bio, and profile image.</li><li>Quest details, participant roles, progress history, cancellation reasons, reviews, messages, notifications, reports, and feedback.</li><li>Location labels, coordinates, room numbers, and instructions that participants enter for a quest. Delivery destinations are restricted by quest stage.</li><li>Preferences such as quest categories, distance, reward, and campus area.</li></ul></section>
    <section><h2>Location choices</h2><p>Browser location is requested only when you choose the current-location feature. The app may send entered address searches or chosen coordinates to Photon by Komoot for location lookup, and map tiles are provided by Esri. If you post a quest, the selected location is stored with that quest. The app’s delivery flow hides the drop-off from the helper until pickup is confirmed. A helper can enable live location sharing during an active quest; it is visible to the requester while sharing is active.</p></section>
    <section><h2>How information is used</h2><p>SideQuest uses account and quest information to authenticate you, display profiles and active quests, coordinate messages and notifications, save progress, support recommendations, and operate safety reports and moderation. Saved preferences rank recommended quests as soft signals; they do not remove quests from the marketplace.</p></section>
    <section><h2>Service providers</h2><p>The current app uses Cloudflare Workers and D1 for backend and account data, Cloudflare Access with MIT Touchstone for sign-in, Photon by Komoot for address lookup, and Esri map tiles. Those providers process information needed for their service and may have separate terms and privacy notices.</p></section>
    <section><h2>Storage, access, and retention</h2><p>Account and app data are stored in the SideQuest Cloudflare D1-backed database. The current app also stores display preferences and saved drop-off locations in browser storage on the device. This draft does not establish retention periods, a formal deletion process, or a data-request contact; those details must be confirmed by the owner and legal reviewer.</p></section>
    <section><h2>Choices and visibility</h2><p>You can edit optional profile and recommendation preferences in Settings. You may choose not to use browser location and can instead search for an address. Profile discovery can be controlled in the existing discovery settings. Quest locations and live location are shown according to the quest’s role and lifecycle stage.</p></section>
    <section><h2>Questions and changes</h2><p>The app does not yet publish a dedicated privacy contact or a final policy-update process. The SideQuest owner should add verified contact and retention information before publication.</p></section>
  </>;
}

export default function LegalPage({ page, onNavigate }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const isTerms = page === "terms";

  useEffect(() => { heading.current?.focus(); }, [page]);

  return <main className="min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-4 py-8 text-[#102A3A] sm:px-6 sm:py-12">
    <article className="mx-auto grid max-w-4xl gap-6">
      <nav aria-label="Legal pages" className="flex flex-wrap items-center gap-4 text-sm font-semibold text-[#08679e]">
        <a href="/" className="underline underline-offset-4">Back to SideQuest</a>
        <a href="/terms" aria-current={isTerms ? "page" : undefined} className="underline underline-offset-4">Terms and Conditions</a>
        <a href="/privacy" aria-current={!isTerms ? "page" : undefined} className="underline underline-offset-4">Privacy Policy</a>
        {onNavigate && <><button type="button" onClick={() => onNavigate("help")} className="underline underline-offset-4">Help</button><button type="button" onClick={() => onNavigate("faq")} className="underline underline-offset-4">FAQ</button></>}
      </nav>
      <header className="rounded-2xl border border-[#BED8D4] bg-[#EAF3F2] p-5 sm:p-8">
        <p className="text-sm font-bold uppercase tracking-wide text-[#08679e]">SideQuest legal draft</p>
        <h1 ref={heading} tabIndex={-1} className="mt-2 text-3xl font-extrabold sm:text-4xl">{isTerms ? "Terms and Conditions" : "Privacy Policy"}</h1>
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-950">{legalDraftReviewNotice}</p>
      </header>
      <div className="legal-content grid gap-4 rounded-2xl border border-[#BED8D4] bg-white p-5 leading-relaxed sm:p-8">
        {isTerms ? <TermsContent /> : <PrivacyContent />}
      </div>
    </article>
  </main>;
}
