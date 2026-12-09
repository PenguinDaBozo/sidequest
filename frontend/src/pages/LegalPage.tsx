import { useEffect, useRef } from "react";

type Props = { page: "terms" | "privacy"; onNavigate?: (page: "help" | "faq") => void };


export function CommunityGuidelinesContent() {
  return <>
    <section><h2>1. Be honest</h2><p>Post accurate quest descriptions, locations, deadlines, and rewards. Don’t misrepresent tasks, progress, or completion.</p></section>
    <section><h2>2. Keep quests safe</h2><p>Only post and accept safe, permitted activities. No dangerous or illegal tasks, restricted areas, or hacking allowed.</p></section>
    <section><h2>3. Respect the community</h2><p>Treat others respectfully, honor accepted agreements, and communicate promptly when plans change. Harassment, scams, and retaliation are not welcome.</p></section>
    <section><h2>4. Protect privacy</h2><p>Only share information necessary for a quest. Never post passwords, banking details, or other sensitive information.</p></section>
    <section><h2>5. Handle rewards and problems responsibly</h2><p>You must handle your rewards directly with another student. Busy Beaver does not process or verify payments. Make sure you confirm receipt only after payment, and use the Report Problem if something goes wrong.</p></section>
    <aside className="guidelines-restriction-note" aria-label="Community enforcement">
      <img src="/busy-beaver-caged.png" alt="" aria-hidden="true" />
      <p>Busy Beaver may remove content or suspend accounts to protect the community.</p>
    </aside>
  </>;
}

function PrivacyContent() {
  return <>
    <p>This draft describes data used by the current app. Data retention, deletion, and contact practices need owner and appropriate legal review before publication.</p>
    <section><h2>Information the app uses</h2><ul><li>Identity returned through MIT Touchstone and Cloudflare Access, including an account identifier and email used to associate the session with a Busy Beaver profile.</li><li>Profile details such as username, display name, bio, and profile image.</li><li>Quest details, participant roles, progress history, cancellation reasons, reviews, messages, notifications, reports, and feedback.</li><li>Location labels, coordinates, room numbers, and instructions that participants enter for a quest. Delivery destinations are restricted by quest stage.</li><li>Preferences such as quest categories, distance, reward, and campus area.</li></ul></section>
    <section><h2>Location choices</h2><p>Browser location is requested only when you choose the current-location feature. Entered address searches and current-location lookups may be sent to Photon by Komoot. Taps on the MIT campus map are matched on your device against a bundled MIT Facilities location dataset; map tiles are provided by Esri. If you post a quest, the selected location is stored with that quest. The app’s delivery flow hides the drop-off from the helper until pickup is confirmed. A helper can enable live location sharing during an active quest; it is visible to the requester while sharing is active.</p></section>
    <section><h2>How information is used</h2><p>Busy Beaver uses account and quest information to authenticate you, display profiles and active quests, coordinate messages and notifications, save progress, support recommendations, and operate safety reports and moderation. Saved preferences rank recommended quests as soft signals; they do not remove quests from the marketplace.</p></section>
    <section><h2>Service providers</h2><p>The current app uses Cloudflare Workers and D1 for backend and account data, Cloudflare Access with MIT Touchstone for sign-in, Photon by Komoot for address lookup, and Esri map tiles. Those providers process information needed for their service and may have separate terms and privacy notices.</p></section>
    <section><h2>Storage, access, and retention</h2><p>Account and app data are stored in the Busy Beaver Cloudflare D1-backed database. The current app also stores display preferences and saved drop-off locations in browser storage on the device. This draft does not establish retention periods, a formal deletion process, or a data-request contact; those details must be confirmed by the owner and legal reviewer.</p></section>
    <section><h2>Choices and visibility</h2><p>You can edit optional profile and recommendation preferences in Settings. You may choose not to use browser location and can instead search for an address. Profile discovery can be controlled in the existing discovery settings. Quest locations and live location are shown according to the quest’s role and lifecycle stage.</p></section>
    <section><h2>Questions and changes</h2><p>The app does not yet publish a dedicated privacy contact or a final policy-update process. The Busy Beaver owner should add verified contact and retention information before publication.</p></section>
  </>;
}

export default function LegalPage({ page, onNavigate }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const isTerms = page === "terms";
  const legalDraftReviewNotice = "This draft needs owner and appropriate legal review before publication.";

  useEffect(() => { heading.current?.focus(); }, [page]);

  return <main className="min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-4 py-8 text-[#102A3A] sm:px-6 sm:py-12">
    <article className="mx-auto grid max-w-4xl gap-6">
      <nav aria-label="Legal pages" className="flex flex-wrap items-center gap-4 text-sm font-semibold text-[#08679e]">
        <a href="/" className="underline underline-offset-4">Back to Busy Beaver</a>
        <a href="/terms" aria-current={isTerms ? "page" : undefined} className="underline underline-offset-4">Community Guidelines</a>
        <a href="/privacy" aria-current={!isTerms ? "page" : undefined} className="underline underline-offset-4">Privacy Policy</a>
        {onNavigate && <><button type="button" onClick={() => onNavigate("help")} className="underline underline-offset-4">Help</button><button type="button" onClick={() => onNavigate("faq")} className="underline underline-offset-4">FAQ</button></>}
      </nav>
      <header className="rounded-2xl border border-[#BED8D4] bg-[#EAF3F2] p-5 sm:p-8">
        <h1 ref={heading} tabIndex={-1} className="product-page-title support-heading">{isTerms ? "Community Guidelines" : "Privacy Policy"}</h1>
        {!isTerms && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-950">{legalDraftReviewNotice}</p>}
      </header>
      <div className="legal-content grid gap-4 rounded-2xl border border-[#BED8D4] bg-white p-5 leading-relaxed sm:p-8">
        {isTerms ? <CommunityGuidelinesContent /> : <PrivacyContent />}
      </div>
    </article>
  </main>;
}
