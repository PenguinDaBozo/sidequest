import { useEffect, useState } from "react";
import { accentOptions, applyAccent, type AccentId, type ThemeMode } from "../data/appearance";
import "./SignIn.css";

let authNavigationStarted = false;

function AppearanceControl() {
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const value = localStorage.getItem("sidequest-theme-mode") ?? localStorage.getItem("sidequest-theme");
      return value === "dark" || value === "system" ? value : "light";
    } catch { return "light"; }
  });
  const [accent, setAccent] = useState<AccentId>(() => {
    try {
      const value = localStorage.getItem("sidequest-accent");
      return accentOptions.some(option => option.id === value) ? value as AccentId : "default";
    } catch { return "default"; }
  });

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const updateTheme = () => {
      document.documentElement.dataset.theme = themeMode === "system" ? media.matches ? "dark" : "light" : themeMode;
      try { localStorage.setItem("sidequest-theme-mode", themeMode); } catch { /* The selected mode still applies for this visit. */ }
    };
    updateTheme();
    if (themeMode !== "system") return;
    media.addEventListener("change", updateTheme);
    return () => media.removeEventListener("change", updateTheme);
  }, [themeMode]);

  useEffect(() => {
    applyAccent(document.documentElement, accent);
    try { localStorage.setItem("sidequest-accent", accent); } catch { /* The selected accent still applies for this visit. */ }
  }, [accent]);

  return (
    <details className="landing-appearance">
      <summary>Appearance</summary>
      <div className="landing-appearance-panel">
        <fieldset>
          <legend>Theme</legend>
          <div className="landing-theme-options">
            {(["light", "dark", "system"] as const).map(mode => <button key={mode} type="button" aria-pressed={themeMode === mode} onClick={() => setThemeMode(mode)}>{mode === "system" ? "System" : mode === "light" ? "Light" : "Dark"}</button>)}
          </div>
        </fieldset>
        <fieldset>
          <legend>Accent color</legend>
          <div className="landing-accent-options">
            {accentOptions.map(option => <button key={option.id} type="button" aria-label={option.label} aria-pressed={accent === option.id} title={option.label} onClick={() => setAccent(option.id)} style={{ backgroundColor: option.color }}>{accent === option.id ? "✓" : ""}</button>)}
          </div>
          <p className="landing-accent-label">{accentOptions.find(option => option.id === accent)?.label}</p>
        </fieldset>
      </div>
    </details>
  );
}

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
      <ellipse className="landing-bike-shadow" cx="220" cy="267" rx="176" ry="12" />
      <g className="landing-bike-wheels" strokeWidth="10">
        <circle cx="105" cy="204" r="65" /><circle cx="335" cy="204" r="65" />
      </g>
      <g className="landing-bike-frame" fill="none" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round">
        <path d="M105 204h108l-42-80h108l56 80" />
        <path d="M105 204 171 124m42 80 66-80" />
        <path d="M171 124 160 91m119 33 12-33m0 0h31" />
      </g>
      <path className="landing-bike-grips" d="M139 91h40m105 0h30" strokeWidth="10" strokeLinecap="round" />
      <g className="landing-bike-hubs" strokeWidth="4">
        <circle cx="105" cy="204" r="7" /><circle cx="335" cy="204" r="7" /><circle cx="213" cy="204" r="10" />
      </g>
      <path className="landing-bike-chain" d="m213 204 18 17m-18-17-16-18" fill="none" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

function LaundryIllustration() {
  return (
    <svg className="landing-object landing-laundry" viewBox="0 0 360 320" aria-hidden="true">
      <ellipse className="landing-laundry-shadow" cx="180" cy="286" rx="115" ry="12" />
      <path className="landing-laundry-body" d="M91 148 269 148 246 274Q180 293 114 274Z" strokeWidth="7" strokeLinejoin="round" />
      <path className="landing-laundry-ribs" d="M119 184h22m17 0h22m17 0h22m17 0h16M116 211h22m17 0h22m17 0h22m17 0h15M113 238h22m17 0h22m17 0h22m17 0h12M117 261h21m17 0h21m17 0h21m17 0h10" fill="none" strokeWidth="7" strokeLinecap="round" />
      <path className="landing-laundry-clothes landing-laundry-clothes-cream" d="m103 143 20-38 16-9 26 10 19 36-16 13-52-3Z" strokeWidth="5" strokeLinejoin="round" />
      <path className="landing-laundry-clothes landing-laundry-clothes-gold" d="m156 143 22-52 18-10 39 22 17 38-19 17-48-3Z" strokeWidth="5" strokeLinejoin="round" />
      <path className="landing-laundry-clothes landing-laundry-clothes-accent" d="m208 145 21-39 20-10 31 22 7 26-21 15-42-5Z" strokeWidth="5" strokeLinejoin="round" />
      <path className="landing-laundry-clothing-detail" d="m122 106 23 8 12 25m22-41 25 15 17 26m20-23 17 16" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path className="landing-laundry-rim" d="M83 147Q180 112 277 147L267 166Q180 139 93 166Z" strokeWidth="6" strokeLinejoin="round" />
      <path className="landing-laundry-inner-rim" d="M107 170Q180 188 253 170" fill="none" strokeWidth="4" />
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
          <AppearanceControl />
          <AuthStartLink className="landing-header-login">Sign in</AuthStartLink>
        </div>
      </header>
      <BicycleIllustration />
      <LaundryIllustration />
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
