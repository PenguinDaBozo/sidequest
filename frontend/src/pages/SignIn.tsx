import { useEffect, useState } from "react";
import "./SignIn.css";

let authNavigationStarted = false;

function AuthStartLink({ className, children }: { className: string; children: string }) {
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const resetAfterHistoryReturn = () => {
      authNavigationStarted = false;
      setStarting(false);
    };
    window.addEventListener("pageshow", resetAfterHistoryReturn);
    return () => window.removeEventListener("pageshow", resetAfterHistoryReturn);
  }, []);

  return (
    <a
      className={className}
      href="/auth/start"
      aria-disabled={starting || undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (authNavigationStarted) return;
        authNavigationStarted = true;
        setStarting(true);
        window.location.assign("/auth/start");
      }}
    >
      {starting ? "Opening MIT sign-in…" : children}
    </a>
  );
}

export default function SignIn({ authIssue = "" }: { authIssue?: string }) {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <a className="landing-brand" href="/" aria-label="SideQuest home">
          <span className="landing-brand-mark" aria-hidden="true">→</span><span>sidequest</span>
        </a>
        <div className="landing-header-actions">
          <AuthStartLink className="landing-header-login">Sign in</AuthStartLink>
        </div>
      </header>
      <img className="landing-object landing-cyclist-art" src="/images/landing-cyclist-cutout.png" alt="" aria-hidden="true" />
      <img className="landing-object landing-grocery-art" src="/images/landing-groceries.png" alt="" aria-hidden="true" />
      <span className="landing-spark landing-spark-one" aria-hidden="true" />
      <span className="landing-spark landing-spark-two" aria-hidden="true" />

      <section className="landing-content" aria-labelledby="landing-title">
        <h1 id="landing-title">Get paid to<br className="landing-mobile-break" /> side quest.</h1>
        {authIssue && <p role="alert" className="landing-auth-issue">{authIssue}</p>}
        <AuthStartLink className="landing-login">Continue with Touchstone</AuthStartLink>
      </section>
      <div className="landing-ground" aria-hidden="true" />
      <footer className="landing-footer">
        <nav aria-label="Footer" className="landing-footer-links">
          <a href="/terms">Terms and Conditions</a><span aria-hidden="true">·</span>
          <a href="/privacy">Privacy Policy</a><span aria-hidden="true">·</span>
          <a href="/?page=help">Help</a><span aria-hidden="true">·</span>
          <a href="/?page=faq">FAQ</a>
        </nav>
      </footer>
    </main>
  );
}
