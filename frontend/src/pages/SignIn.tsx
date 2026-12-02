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

function BicycleIllustration() {
  return (
    <svg className="landing-object landing-bike" viewBox="0 0 440 300" aria-hidden="true">
      <ellipse cx="220" cy="255" rx="166" ry="17" fill="#17495a" opacity=".13" />
      <g fill="#f8f5e9" stroke="#102a3a" strokeWidth="9">
        <circle cx="109" cy="203" r="66" /><circle cx="329" cy="203" r="66" />
      </g>
      <g fill="none" stroke="#2081c3" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round">
        <path d="m109 203 82-111 67 111H109l47-68h73m-46-43h-38m135 0h32" />
        <path d="M329 203h-71" />
      </g>
      <path d="m183 89 19 2m109 0 17 4" stroke="#102a3a" strokeWidth="10" strokeLinecap="round" />
      <circle cx="191" cy="203" r="8" fill="#f2bd55" />
      <path d="M214 57c14-18 33-22 51-12m-6-13 9 15-18 2" fill="none" stroke="#fff8e8" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M91 87c-13-13-25-10-35 1m281 20c15-16 29-15 41-4" fill="none" stroke="#174f72" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

function LaundryIllustration() {
  return (
    <svg className="landing-object landing-laundry" viewBox="0 0 360 320" aria-hidden="true">
      <ellipse cx="180" cy="278" rx="123" ry="14" fill="#17495a" opacity=".13" />
      <path d="m91 117 35-24 45 11 41-21 58 36-15 28-37-14-47 24-44-12-28 18-27-26Z" fill="#fff8e8" stroke="#102a3a" strokeWidth="5" strokeLinejoin="round" />
      <path d="M101 139h167l-17 119H117Z" fill="#2081c3" stroke="#102a3a" strokeWidth="6" strokeLinejoin="round" />
      <path d="m111 155 13 89m120-89-12 89M125 169h115" stroke="#fff8e8" strokeWidth="5" opacity=".75" />
      <path d="M128 110c-8-21 15-38 31-16 8-26 43-17 38 7 23-18 44 3 32 23" fill="#f2bd55" stroke="#102a3a" strokeWidth="5" strokeLinejoin="round" />
      <path d="M137 196c12-13 25-13 38 0s26 13 39 0 24-13 36 0" fill="none" stroke="#78d5d7" strokeWidth="7" strokeLinecap="round" />
      <circle cx="126" cy="265" r="8" fill="#102a3a" /><circle cx="244" cy="265" r="8" fill="#102a3a" />
    </svg>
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
      <BicycleIllustration />
      <LaundryIllustration />
      <div className="landing-spark landing-spark-one" aria-hidden="true">✳</div>
      <div className="landing-spark landing-spark-two" aria-hidden="true">✦</div>

      <section className="landing-content" aria-labelledby="landing-title">
        <h1 id="landing-title">Get paid to<br className="landing-mobile-break" /> side quest.</h1>
        <p className="landing-dialog-copy">Sign in with your verified MIT email to find, post, and complete quests.</p>
        {authIssue && <p role="alert" className="landing-auth-issue">{authIssue}</p>}
        <AuthStartLink className="landing-login">Continue with MIT email</AuthStartLink>
      </section>
      <div className="landing-ground" aria-hidden="true" />
      <footer className="landing-footer">
        <nav aria-label="Footer" className="landing-footer-links">
          <a href="#terms">Terms of condition</a><span aria-hidden="true">·</span>
          <a href="/?page=help">Help</a><span aria-hidden="true">·</span>
          <a href="/?page=faq">FAQ</a>
        </nav>
      </footer>
    </main>
  );
}
