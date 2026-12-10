import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import Icon from "../components/Icon";
import Logo from "../components/Logo";
import PreviewMap from "../components/PreviewMap";
import { previewCategories, previewCategoryIcons, previewQuests, type PreviewCategory, type PreviewQuest } from "../data/previewQuests";
import "./SignIn.css";

const authStartUrl = import.meta.env.DEV ? "/api/auth-redirect" : "/auth/start";
type PreviewAction = "activity" | "people" | "accept" | "message";

const signInPrompts: Record<PreviewAction, { title: string; copy: string }> = {
  activity: { title: "Log in to see your activity", copy: "Keep track of the quests you post and accept." },
  people: { title: "Log in to see people", copy: "Meet other MIT community members and see who’s available to help." },
  accept: { title: "Sign in to accept a quest", copy: "Browse real quests on the campus map and choose one you can help with." },
  message: { title: "Sign in to send a message", copy: "Coordinate the details of a real quest with another MIT community member." },
};

export default function SignIn({ authIssue = "" }: { authIssue?: string }) {
  const [category, setCategory] = useState<PreviewCategory | "All">("All");
  const [selectedQuest, setSelectedQuest] = useState(previewQuests[0]);
  const [action, setAction] = useState<PreviewAction>("activity");
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState(false);
  const authNavigationStarted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);

  const visibleQuests = useMemo(
    () => previewQuests.filter(quest =>
      (category === "All" || quest.category === category) &&
      `${quest.title} ${quest.location}`.toLowerCase().includes(query.trim().toLowerCase())
    ),
    [category, query],
  );
  const selected = visibleQuests.find(quest => quest.id === selectedQuest.id) ?? visibleQuests[0];
  const chooseQuest = useCallback((quest: PreviewQuest) => setSelectedQuest(quest), []);

  useEffect(() => {
    const resetAfterHistoryReturn = () => {
      authNavigationStarted.current = false;
      setStarting(false);
    };
    window.addEventListener("pageshow", resetAfterHistoryReturn);
    return () => window.removeEventListener("pageshow", resetAfterHistoryReturn);
  }, []);

  function startSignIn(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (authNavigationStarted.current) return;
    authNavigationStarted.current = true;
    setStarting(true);
    window.location.assign(authStartUrl);
  }

  function promptSignIn(nextAction: PreviewAction) {
    flushSync(() => setAction(nextAction));
    dialog.current?.showModal();
  }

  function viewSelectedQuest() {
    selectedRow.current?.focus({ preventScroll: true });
    selectedRow.current?.scrollIntoView({ block: "center" });
  }

  return (
    <div className="preview-page">
      <header className="product-header">
        <div className="product-header-inner">
          <a className="product-wordmark preview-brand" href="/" aria-label="Busy Beaver home"><Logo decorative /></a>
          <nav className="product-desktop-nav" aria-label="Main navigation">
            <button type="button" aria-current="page" onClick={() => { setCategory("All"); setQuery(""); }}>Explore</button>
            <button type="button" onClick={() => promptSignIn("activity")}>Activity</button>
            <button type="button" onClick={() => promptSignIn("people")}>People</button>
          </nav>
          <div className="product-header-actions">
            <a className="preview-primary" href={authStartUrl} onClick={startSignIn} aria-disabled={starting || undefined}>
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
            <PreviewMap quests={visibleQuests} selected={selected} onSelect={chooseQuest} onViewDetails={viewSelectedQuest} />
            <div className="preview-map-filters">
            <label className="preview-search">
              <Icon name="search" size={20} />
              <input type="search" aria-label="Search example quests or buildings" placeholder="Search quests or buildings" value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <div className="preview-filters" role="group" aria-label="Filter example quests by category">
              <button type="button" aria-pressed={category === "All"} onClick={() => setCategory("All")}>All quests</button>
              {previewCategories.map(item => (
                <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}>
                  <Icon name={previewCategoryIcons[item]} size={15} /> {item}
                </button>
              ))}
            </div>
            </div>
          </div>
            <section className="preview-quests" aria-labelledby="preview-list-title">
              <div className="preview-list-header">
                <h2 id="preview-list-title">Available quests</h2>
                <span aria-live="polite">{visibleQuests.length} {visibleQuests.length === 1 ? "quest" : "quests"}</span>
              </div>
              <p className="preview-example-note">Example quests · Log in to see live posts</p>
              {!visibleQuests.length && <p role="status" className="preview-example-note">No example quests match your search.</p>}
              <ul>
                {visibleQuests.map(quest => {
                  const active = quest.id === selected?.id;
                  return (
                    <li key={quest.id} className={active ? "is-selected" : undefined}>
                      <button
                        className="preview-quest-row"
                        type="button"
                        ref={active ? selectedRow : undefined}
                        aria-expanded={active}
                        aria-controls={`preview-details-${quest.id}`}
                        onClick={() => chooseQuest(quest)}
                      >
                        <span className="preview-quest-icon"><Icon name={previewCategoryIcons[quest.category]} size={19} /></span>
                        <span className="preview-quest-info"><strong>{quest.title}</strong><span>{quest.location}</span></span>
                        <span className="preview-reward">${quest.reward}</span>
                      </button>
                      <div className="preview-quest-details" id={`preview-details-${quest.id}`} hidden={!active}>
                        <p>{quest.description}</p>
                        <div className="preview-quest-actions">
                          <button type="button" className="preview-primary" onClick={() => promptSignIn("accept")}>Accept quest <Icon name="chevron" size={15} /></button>
                          <button type="button" className="preview-message" onClick={() => promptSignIn("message")}><Icon name="chat" size={17} /> Message</button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
        </div>
      </main>
      <footer className="preview-footer">
        <div className="preview-width preview-footer-inner">
          <img className="preview-mit-lockup" src="/mit-lockup.svg" alt="Massachusetts Institute of Technology" width="3330" height="260" />
          <nav aria-label="Footer">
            <a href="/terms">Community Guidelines</a>
            <a href="/privacy">Privacy</a>
            <a href="/?page=help">Help</a>
            <a href="/?page=faq">FAQ</a>
          </nav>
        </div>
      </footer>
      <dialog ref={dialog} className="preview-dialog" aria-labelledby="preview-dialog-title" aria-describedby="preview-dialog-copy">
        <form method="dialog">
          <button className="preview-close" aria-label="Close sign-in prompt" type="submit"><Icon name="x" size={21} /></button>
          <span className="preview-dialog-icon"><Icon name={action === "message" ? "chat" : "user"} size={24} /></span>
          <h2 id="preview-dialog-title">{signInPrompts[action].title}</h2>
          <p id="preview-dialog-copy">{signInPrompts[action].copy}</p>
          <a className="preview-primary preview-continue" href={authStartUrl} onClick={startSignIn} aria-disabled={starting || undefined}>
            {starting ? "Signing in…" : "Continue with MIT Touchstone"} <Icon name="chevron" size={17} />
          </a>
          <button className="preview-keep-exploring" type="submit">Keep exploring</button>
        </form>
      </dialog>
    </div>
  );
}
