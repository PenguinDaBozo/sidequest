import { useState } from "react";
import FeedbackDialog from "../components/FeedbackDialog";

type Props = { onSignOut: () => void; signingOut?: boolean };

export default function AccountSuspensionPage({ onSignOut, signingOut = false }: Props) {
  const [contactOpen, setContactOpen] = useState(false);

  return <main className="account-suspension-page">
    <section className="account-suspension-card" aria-labelledby="account-suspension-title">
      <img className="account-suspension-illustration" src="/busy-beaver-caged.png" alt="Busy Beaver behind bars" />
      <h1 id="account-suspension-title">Your account is suspended</h1>
      <p>Unfortunately, your account has been suspended for violating community guidelines. Please contact us if you believe this is a mistake.</p>
      <div className="account-suspension-actions">
        <button type="button" className="account-suspension-signout" onClick={onSignOut} disabled={signingOut}>
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
        <a className="account-suspension-guidelines" href="/terms">Community Guidelines</a>
        <button type="button" className="account-suspension-contact" onClick={() => setContactOpen(true)}>Contact us</button>
      </div>
    </section>
    {contactOpen && <FeedbackDialog
      onClose={() => setContactOpen(false)}
      title="Contact Busy Beaver"
      initialKind="other"
      showKind={false}
      messageLabel="Your message"
      messagePlaceholder="Tell us why you believe this suspension is a mistake…"
      sendLabel="Send message"
      sentMessage="Thanks for contacting Busy Beaver. Your message has been sent."
    />}
  </main>;
}
