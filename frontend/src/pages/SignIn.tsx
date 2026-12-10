import { useState, type MouseEvent } from "react";
import Icon from "../components/Icon";
import Logo from "../components/Logo";
import PreviewMap from "../components/PreviewMap";
import "./SignIn.css";

const authStartUrl = import.meta.env.DEV ? "/api/auth-redirect" : "/auth/start";

export default function SignIn({ authIssue = "" }: { authIssue?: string }) {
  const [starting, setStarting] = useState(false);

  function startSignIn(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (starting) return;
    setStarting(true);
    window.location.assign(authStartUrl);
  }

  return (
    <div className="preview-page preview-page--locked">
      <header className="product-header">
        <div className="product-header-inner">
          <a className="product-wordmark preview-brand" href={authStartUrl} onClick={startSignIn} aria-label="Busy Beaver home"><Logo decorative /></a>
          <nav className="product-desktop-nav" aria-label="Main navigation">
            {["Explore", "Activity", "People"].map(label => (
              <a key={label} href={authStartUrl} onClick={startSignIn} aria-current={label === "Explore" ? "page" : undefined}>{label}</a>
            ))}
          </nav>
          <div className="product-header-actions">
            <a className="product-icon-button" href={authStartUrl} onClick={startSignIn} aria-label="Notifications"><Icon name="bell" size={21} /></a>
            <a className="product-icon-button app-header-messages" href={authStartUrl} onClick={startSignIn} aria-label="Messages"><Icon name="chat" size={21} /></a>
            <a className="preview-primary" href={authStartUrl} onClick={startSignIn}>
              <Icon name="user" size={19} /> {starting ? "Signing in…" : "Log in"}
            </a>
          </div>
        </div>
      </header>
      <main className="preview-width preview-main">
        <h1 className="sr-only">Explore quests on the map</h1>
        {authIssue && <p className="preview-auth-error" role="alert">{authIssue}</p>}
        <div className="preview-workspace">
          <div className="preview-map-area">
            <div className="preview-locked-map" inert>
              <PreviewMap quests={[]} onSelect={() => {}} onViewDetails={() => {}} />
            </div>
            <a className="preview-map-login" href={authStartUrl} onClick={startSignIn} aria-label="Log in to use the campus map" />
            <div className="preview-map-filters">
              <a className="preview-search" href={authStartUrl} onClick={startSignIn}><Icon name="search" size={20} /> Search quests or buildings</a>
              <div className="preview-filters" aria-label="Quest categories">
                {["All quests", "Delivery", "Moving", "Home Help", "Tech", "Academic"].map(label => (
                  <a key={label} href={authStartUrl} onClick={startSignIn}>{label}</a>
                ))}
              </div>
            </div>
          </div>
          <section className="preview-quests preview-locked-quests" aria-labelledby="preview-list-title">
            <div className="preview-list-header">
              <h2 id="preview-list-title">Available quests</h2>
              <a href={authStartUrl} onClick={startSignIn}>Recommended <Icon name="chevron" size={14} /></a>
            </div>
            <p className="preview-example-note">Log in with MIT Touchstone to see open quests.</p>
            <div><a className="preview-primary" href={authStartUrl} onClick={startSignIn}>Post a quest</a></div>
            <section className="preview-locked-helpers">
              <div className="preview-list-header">
                <h2>People ready to help</h2>
                <a className="preview-primary" href={authStartUrl} onClick={startSignIn}>I can help</a>
              </div>
              <p className="preview-example-note">Log in to see who’s available around campus.</p>
            </section>
          </section>
        </div>
      </main>
    </div>
  );
}
