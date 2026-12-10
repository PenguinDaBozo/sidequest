import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import Icon from "../components/Icon";
import Logo from "../components/Logo";
import PreviewMap from "../components/PreviewMap";
import { previewCategories, previewCategoryIcons, previewQuests, type PreviewCategory, type PreviewQuest } from "../data/previewQuests";
import "./SignIn.css";

const authStartUrl = import.meta.env.DEV ? "/api/auth-redirect" : "/auth/start";
type PreviewAction = "post" | "accept" | "message";

const signInPrompts: Record<PreviewAction, { title: string; copy: string }> = {
  post: { title: "Sign in to post a quest", copy: "Tell the MIT community what you need help with, where, and when." },
  accept: { title: "Sign in to accept a quest", copy: "Browse real quests on the campus map and choose one you can help with." },
  message: { title: "Sign in to send a message", copy: "Coordinate the details of a real quest with another MIT community member." },
};

export default function SignIn({ authIssue = "" }: { authIssue?: string }) {
  const [category, setCategory] = useState<PreviewCategory | "All">("All");
  const [selectedQuest, setSelectedQuest] = useState(previewQuests[0]);
  const [action, setAction] = useState<PreviewAction>("post");
  const [starting, setStarting] = useState(false);
  const authNavigationStarted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);

  const visibleQuests = useMemo(
    () => category === "All" ? previewQuests : previewQuests.filter(quest => quest.category === category),
    [category],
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
      <header className="preview-header">
        <div className="preview-width preview-header-inner">
          <a className="preview-brand" href="/" aria-label="Busy Beaver home"><Logo decorative /></a>
          <a className="preview-sign-in" href={authStartUrl} onClick={startSignIn} aria-disabled={starting || undefined}>
            {starting ? "Signing in…" : "Sign in with MIT"} <Icon name="chevron" size={16} />
          </a>
        </div>
      </header>
      <main className="preview-width preview-main">
        <section className="preview-intro" aria-labelledby="preview-title">
          <div>
            <h1 id="preview-title">A hand around <em>campus.</em></h1>
            <p>Get help from someone at MIT, or earn a little by helping out.</p>
          </div>
          <button className="preview-primary preview-post" type="button" onClick={() => promptSignIn("post")}>
            <Icon name="plus" size={20} /> Post a quest
          </button>
        </section>
        {authIssue && <p className="preview-auth-error" role="alert">{authIssue}</p>}
        <section className="preview-explorer" aria-labelledby="preview-examples">
          <div className="preview-toolbar">
            <div className="preview-heading">
              <h2 id="preview-examples">Explore quests</h2>
              <p>Example quests · Sign in to see live posts</p>
            </div>
            <div className="preview-filters" role="group" aria-label="Filter example quests by category">
              <button type="button" aria-pressed={category === "All"} onClick={() => setCategory("All")}>All quests</button>
              {previewCategories.map(item => (
                <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}>
                  <Icon name={previewCategoryIcons[item]} size={15} /> {item}
                </button>
              ))}
            </div>
          </div>
          <div className="preview-workspace">
            <PreviewMap quests={visibleQuests} selected={selected} onSelect={chooseQuest} onViewDetails={viewSelectedQuest} />
            <section className="preview-quests" aria-labelledby="preview-list-title">
              <div className="preview-list-header">
                <h3 id="preview-list-title">Nearby examples</h3>
                <span aria-live="polite">{visibleQuests.length} {visibleQuests.length === 1 ? "quest" : "quests"}</span>
              </div>
              <ul>
                {visibleQuests.map(quest => {
                  const active = quest.id === selected.id;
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
        </section>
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
          <span className="preview-dialog-icon"><Icon name={action === "post" ? "plus" : action === "message" ? "chat" : "check"} size={24} /></span>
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
