import { useEffect, useMemo, useState } from "react";
import WalletPage from "./WalletPage";
import { apiFetch } from "../api";
import { categories } from "../data/requests";
import Icon, { type IconName } from "../components/Icon";

type SettingsTab = "account" | "appearance" | "personalization" | "notifications" | "maps" | "privacy" | "support" | "legal" | "payment";
type ThemeMode = "light" | "dark" | "system";
type AccentId = "default" | "crimson" | "ocean" | "purple" | "forest" | "sunset" | "graphite";
const sections: { id: SettingsTab; label: string; description: string; icon: IconName }[] = [
  { id: "account", label: "Account", description: "Your verified account and profile", icon: "user" },
  { id: "appearance", label: "Appearance", description: "Theme, color, and layout", icon: "sun" },
  { id: "personalization", label: "Personalization", description: "Quest and people suggestions", icon: "star" },
  { id: "notifications", label: "Notifications", description: "Choose which in-app alerts appear", icon: "bell" },
  { id: "maps", label: "Maps & Navigation", description: "Route, map, and distance settings", icon: "map" },
  { id: "privacy", label: "Privacy & Safety", description: "Profile discovery and recommendations", icon: "settings" },
  { id: "support", label: "Help & Support", description: "Get help with SideQuest", icon: "chat" },
  { id: "legal", label: "Legal", description: "Terms and privacy information", icon: "book" },
  { id: "payment", label: "Payment", description: "Payment method and instructions", icon: "wallet" },
];
const accentOptions: { id: AccentId; label: string; color: string; hover: string; link: string; focus: string }[] = [
  { id: "default", label: "SideQuest default", color: "#08679e", hover: "#075785", link: "#08679e", focus: "#2081c3" },
  { id: "crimson", label: "MIT crimson", color: "#a31f34", hover: "#85192a", link: "#921b2f", focus: "#c64f62" },
  { id: "ocean", label: "Ocean blue", color: "#087da6", hover: "#066686", link: "#087da6", focus: "#39a3c5" },
  { id: "purple", label: "Purple", color: "#7046a5", hover: "#5a3789", link: "#654091", focus: "#9d7ad1" },
  { id: "forest", label: "Forest green", color: "#39734c", hover: "#2d5c3c", link: "#316641", focus: "#70ad7f" },
  { id: "sunset", label: "Sunset orange", color: "#bd5b31", hover: "#994522", link: "#a34b29", focus: "#dd8158" },
  { id: "graphite", label: "Graphite", color: "#48545e", hover: "#37414a", link: "#3d4852", focus: "#7a8792" },
];
const defaultDiscovery = {
  interests: [] as string[], campusRegion: null as string | null, personalizedRecommendationsEnabled: true, publicDiscoveryEnabled: true,
  preferredQuestCategories: [] as string[], preferredQuestDistanceKm: null as number | null, preferredMinimumRewardCents: 0,
  preferredQuestCampusArea: null as string | null, questRecommendationsEnabled: true, preferredQuestSort: "recommended",
  preferredTravelMode: "foot", distanceUnit: "miles", mapAppearance: "match-theme", followLocation: true, showGpsAccuracy: true,
  showRouteOverview: true, notificationsQuestEnabled: true, notificationsMessagesEnabled: true, notificationsPaymentsEnabled: true, notificationsReviewsEnabled: true,
};
type DiscoveryPreferences = typeof defaultDiscovery;
const interests = ["Programming", "Electronics", "Engineering", "Design", "Fitness", "Gaming", "Photography", "Music", "Food", "Tutoring", "Delivery and errands"];
const campusAreas = ["MIT campus", "Kendall Square", "Central Square", "Harvard Square"];
const distanceChoices: { value: number | null; label: string }[] = [
  { value: null, label: "Any distance" },
  { value: 0.804672, label: "Within 0.5 miles" }, { value: 1.609344, label: "Within 1 mile" },
  { value: 3.218688, label: "Within 2 miles" }, { value: 8.04672, label: "Within 5 miles" }, { value: 16.09344, label: "Within 10 miles" },
  { value: 0.5, label: "Within 0.3 miles (saved)" }, { value: 1, label: "Within 0.6 miles (saved)" },
  { value: 2, label: "Within 1.2 miles (saved)" }, { value: 5, label: "Within 3.1 miles (saved)" },
  { value: 10, label: "Within 6.2 miles (saved)" }, { value: 25, label: "Within 15.5 miles (saved)" },
];
const sortChoices = [["recommended", "Recommended"], ["newest", "Newest first"], ["oldest", "Oldest first"], ["highest-reward", "Highest reward"], ["closest", "Nearest first"], ["ending-soon", "Ending soon"]];

function readLocal<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try { const saved = localStorage.getItem(key); return allowed.includes(saved as T) ? saved as T : fallback; } catch { return fallback; }
}
function setAccentTokens(id: AccentId) {
  const option = accentOptions.find(item => item.id === id) ?? accentOptions[0];
  const style = document.documentElement.style;
  style.setProperty("--sq-brand", option.color);
  style.setProperty("--sq-brand-hover", option.hover);
  style.setProperty("--sq-link", option.link);
  style.setProperty("--sq-focus", option.focus);
  style.setProperty("--sq-surface-selected", option.color + "1A");
}

type Props = { initialTab?: SettingsTab; onSignOut?: () => void };
export default function SettingsPage({ initialTab, onSignOut }: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "account");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(() => !initialTab && window.matchMedia("(max-width: 767px)").matches);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readLocal("sidequest-theme-mode", ["light", "dark", "system"], readLocal("sidequest-theme", ["light", "dark"], "light")));
  const [accent, setAccent] = useState<AccentId>(() => readLocal("sidequest-accent", accentOptions.map(item => item.id), "default"));
  const [density, setDensity] = useState<"comfortable" | "compact">(() => readLocal("sidequest-density", ["comfortable", "compact"], "comfortable"));
  const [animationsEnabled, setAnimationsEnabled] = useState(() => { try { return localStorage.getItem("sidequest-animations") !== "off"; } catch { return true; } });
  const [preferences, setPreferences] = useState<DiscoveryPreferences>(defaultDiscovery);
  const [loadingPreferences, setLoadingPreferences] = useState(true);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [preferenceMessage, setPreferenceMessage] = useState("");
  const [preferenceError, setPreferenceError] = useState("");
  const [customReward, setCustomReward] = useState(false);
  const activeSection = useMemo(() => sections.find(section => section.id === tab) ?? sections[0], [tab]);

  useEffect(() => {
    const root = document.documentElement;
    const applyTheme = () => {
      const effective = themeMode === "system" ? window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" : themeMode;
      root.dataset.theme = effective;
      try { localStorage.setItem("sidequest-theme-mode", themeMode); localStorage.setItem("sidequest-theme", effective); } catch { /* Theme still applies in this session. */ }
    };
    applyTheme();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [themeMode]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.colorTheme = accent === "purple" ? "lavender" : accent === "forest" ? "forest" : accent === "sunset" ? "sunset" : "ocean";
    root.dataset.accent = accent;
    setAccentTokens(accent);
    try { localStorage.setItem("sidequest-accent", accent); } catch { /* Color applies in this session. */ }
  }, [accent]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.density = density;
    root.dataset.animations = animationsEnabled && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "on" : "off";
    try { localStorage.setItem("sidequest-density", density); localStorage.setItem("sidequest-animations", animationsEnabled ? "on" : "off"); } catch { /* Settings apply in this session. */ }
  }, [density, animationsEnabled]);
  useEffect(() => {
    document.documentElement.dataset.mapAppearance = preferences.mapAppearance;
    try { localStorage.setItem("sidequest-map-appearance", preferences.mapAppearance); } catch { /* Map appearance still applies in this session. */ }
  }, [preferences.mapAppearance]);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/profile/discovery", { signal: controller.signal })
      .then(async response => {
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.data) throw new Error(result?.msg ?? "Could not load your settings.");
        return result.data as Partial<DiscoveryPreferences>;
      })
      .then(data => {
        if (controller.signal.aborted) return;
        setPreferences({ ...defaultDiscovery, ...data });
        setCustomReward(![0, 500, 1000, 1500, 2000].includes(data.preferredMinimumRewardCents ?? 0));
        setPreferencesLoaded(true);
        setPreferenceError("");
      })
      .catch(error => { if (!controller.signal.aborted) setPreferenceError(error instanceof Error ? error.message : "Could not load your settings."); })
      .finally(() => { if (!controller.signal.aborted) setLoadingPreferences(false); });
    return () => controller.abort();
  }, []);

  async function savePreferences(next = preferences) {
    setSavingPreferences(true); setPreferenceError(""); setPreferenceMessage("");
    try {
      const response = await apiFetch("/api/profile/discovery", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not save your settings.");
      setPreferences(next);
      window.dispatchEvent(new CustomEvent("sq-notification-preferences", { detail: next }));
      setPreferenceMessage("Settings saved.");
    } catch (error) { setPreferenceError(error instanceof Error ? error.message : "Could not save your settings."); }
    finally { setSavingPreferences(false); }
  }
  function updatePreference<K extends keyof DiscoveryPreferences>(key: K, value: DiscoveryPreferences[K]) {
    setPreferences(current => ({ ...current, [key]: value }));
    setPreferenceMessage("");
  }
  function resetQuestPreferences() {
    const next = { ...preferences, preferredQuestCategories: [], preferredQuestDistanceKm: null, preferredMinimumRewardCents: 0, preferredQuestCampusArea: null, preferredQuestSort: "recommended", questRecommendationsEnabled: true };
    setPreferences(next); setCustomReward(false); void savePreferences(next);
  }
  function resetAppearance() {
    setThemeMode("light"); setAccent("default"); setDensity("comfortable"); setAnimationsEnabled(true);
  }
  const desktop = window.matchMedia("(min-width: 768px)").matches;

  return <main className="settings-page min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-4 py-5 sm:px-8 sm:py-8">
    <section className="mx-auto max-w-6xl">
      <div className="mb-5 flex items-center gap-3">
        {!mobileMenuOpen && <button type="button" onClick={() => setMobileMenuOpen(true)} className="grid h-10 w-10 place-items-center rounded-lg border border-[#BED8D4] md:hidden" aria-label="Back to settings menu"><Icon name="arrow" /></button>}
        <div><h1 className="text-2xl font-extrabold">Settings</h1><p className="mt-1 text-sm text-slate-600 md:hidden">{mobileMenuOpen ? "Choose a setting" : activeSection.description}</p></div>
      </div>
      <div className="grid items-start gap-7 md:grid-cols-[230px_minmax(0,1fr)] md:gap-10">
        {(!mobileMenuOpen || desktop) && <nav aria-label="Settings sections" className="grid content-start gap-1 border-b border-[#BED8D4] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-5">
          {sections.map(section => <button key={section.id} type="button" aria-current={tab === section.id ? "page" : undefined} onClick={() => { setTab(section.id); setMobileMenuOpen(false); }} className={["flex min-h-12 items-center gap-3 rounded-lg border-l-4 px-3 text-left transition", tab === section.id && !mobileMenuOpen ? "border-[#08679e] bg-[#E5F1F3] text-[#08679e]" : "border-transparent text-slate-600 hover:bg-[#EAF3F2]"].join(" ")}>
            <Icon name={section.icon} size={19} /><span className="min-w-0"><span className="block text-sm font-bold">{section.label}</span><span className="hidden text-xs text-slate-500 lg:block">{section.description}</span></span>
          </button>)}
          {mobileMenuOpen && <button type="button" onClick={() => onSignOut?.()} className="mt-4 min-h-12 rounded-lg px-3 text-left font-bold text-slate-600 hover:bg-[#EAF3F2] md:hidden">Sign out</button>}
        </nav>}
        {(!mobileMenuOpen || desktop) && <div className="min-w-0">
          {tab === "account" && <section><h2 className="text-xl font-bold">Account</h2><p className="mt-2 text-sm text-slate-600">Your SideQuest account is linked to your verified MIT Touchstone sign-in.</p><div className="mt-6 grid gap-3 sm:grid-cols-2">
            <a href="/app?page=profile" className="flex min-h-24 items-center justify-between rounded-lg border border-[#BED8D4] px-4 py-3 font-semibold hover:bg-[#EAF3F2]"><span><span className="block">Edit profile</span><span className="mt-1 block text-sm font-normal text-slate-600">Photo, display name, and bio</span></span><Icon name="chevron" /></a>
            <button type="button" onClick={() => setTab("payment")} className="flex min-h-24 items-center justify-between rounded-lg border border-[#BED8D4] px-4 py-3 text-left font-semibold hover:bg-[#EAF3F2]"><span><span className="block">Payment preferences</span><span className="mt-1 block text-sm font-normal text-slate-600">Manage your payment method</span></span><Icon name="chevron" /></button>
          </div></section>}

          {tab === "appearance" && <section>
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-bold">Appearance</h2><p className="mt-1 text-sm text-slate-600">Changes preview immediately and stay on this device.</p></div><button type="button" onClick={resetAppearance} className="rounded-lg border border-[#BED8D4] px-3 py-2 text-sm font-semibold hover:bg-[#EAF3F2]">Reset to defaults</button></div>
            <fieldset className="mt-6"><legend className="text-sm font-bold">Theme</legend><div className="mt-3 grid grid-cols-3 gap-2">{(["light", "dark", "system"] as ThemeMode[]).map(option => <button key={option} type="button" aria-pressed={themeMode === option} onClick={() => setThemeMode(option)} className={["min-h-11 rounded-lg border px-3 text-sm font-semibold", themeMode === option ? "border-[#08679e] bg-[#08679e] text-white" : "border-[#BED8D4] hover:bg-[#EAF3F2]"].join(" ")}>{option === "system" ? "System default" : option + " mode"}</button>)}</div></fieldset>
            <fieldset className="mt-6"><legend className="text-sm font-bold">Accent color</legend><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">{accentOptions.map(option => <button key={option.id} type="button" aria-pressed={accent === option.id} onClick={() => setAccent(option.id)} className={["flex min-h-12 items-center gap-2 rounded-lg border px-3 text-left text-sm font-semibold", accent === option.id ? "border-[#08679e] ring-2 ring-[#2081C3]" : "border-[#BED8D4] hover:bg-[#EAF3F2]"].join(" ")}><span aria-hidden="true" className="h-5 w-5 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: option.color }} />{option.label}</button>)}</div></fieldset>
            <fieldset className="mt-6"><legend className="text-sm font-bold">Interface density</legend><div className="mt-3 grid grid-cols-2 gap-2">{(["comfortable", "compact"] as const).map(option => <button key={option} type="button" aria-pressed={density === option} onClick={() => setDensity(option)} className={["min-h-11 rounded-lg border px-3 text-sm font-semibold capitalize", density === option ? "border-[#08679e] bg-[#08679e] text-white" : "border-[#BED8D4] hover:bg-[#EAF3F2]"].join(" ")}>{option}</button>)}</div></fieldset>
            <label className="mt-5 flex min-h-12 items-center justify-between gap-4 text-sm font-semibold">Enable interface animations<input type="checkbox" checked={animationsEnabled} onChange={event => setAnimationsEnabled(event.target.checked)} className="h-5 w-5 accent-[#08679e]" /></label>
            <div className="mt-6 max-w-lg rounded-xl border border-[#BED8D4] p-4" aria-label="Appearance preview"><p className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-500">Preview</p><div className="flex items-center justify-between gap-3 rounded-lg border border-[#BED8D4] bg-white p-3" style={{ padding: density === "compact" ? 10 : 16 }}><div className="min-w-0"><p className="truncate font-bold">Pick up my lunch</p><p className="text-sm text-slate-600">Student Center · 30 min left</p></div><span className="shrink-0 rounded-md px-3 py-2 text-sm font-bold text-white" style={{ backgroundColor: accentOptions.find(option => option.id === accent)?.color }}>$8</span></div></div>
          </section>}

          {tab === "personalization" && <section>
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-bold">Personalization</h2><p className="mt-1 text-sm text-slate-600">Preferences rank matching quests first. They never hide a quest.</p></div><button type="button" disabled={loadingPreferences || savingPreferences || !preferencesLoaded} onClick={resetQuestPreferences} className="rounded-lg border border-[#BED8D4] px-3 py-2 text-sm font-semibold hover:bg-[#EAF3F2] disabled:opacity-50">Reset quest preferences</button></div>
            {loadingPreferences ? <p role="status" className="mt-5 text-sm text-slate-600">Loading your preferences…</p> : <div className="mt-6 grid gap-7">
              <fieldset><legend className="text-sm font-bold">Preferred quest categories</legend><div className="mt-3 flex flex-wrap gap-2">{categories.filter(category => category !== "All").map(category => { const selected = preferences.preferredQuestCategories.includes(category); return <button key={category} type="button" aria-pressed={selected} onClick={() => updatePreference("preferredQuestCategories", selected ? preferences.preferredQuestCategories.filter(item => item !== category) : [...preferences.preferredQuestCategories, category])} className={["min-h-11 rounded-full border px-4 text-sm font-semibold", selected ? "border-[#08679e] bg-[#08679e] text-white" : "border-[#BED8D4] hover:bg-[#EAF3F2]"].join(" ")}>{category}</button>; })}</div></fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-bold">Preferred distance<select value={preferences.preferredQuestDistanceKm ?? ""} onChange={event => updatePreference("preferredQuestDistanceKm", event.target.value === "" ? null : Number(event.target.value))} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal">{distanceChoices.map(option => <option key={String(option.value)} value={option.value ?? ""}>{option.label}</option>)}</select></label>
                <label className="grid gap-1.5 text-sm font-bold">Default quest sorting<select value={preferences.preferredQuestSort} onChange={event => updatePreference("preferredQuestSort", event.target.value)} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal">{sortChoices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                <label className="grid gap-1.5 text-sm font-bold">Preferred minimum reward<select value={customReward ? "custom" : String(preferences.preferredMinimumRewardCents)} onChange={event => { setCustomReward(event.target.value === "custom"); if (event.target.value !== "custom") updatePreference("preferredMinimumRewardCents", Number(event.target.value)); }} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal"><option value="0">Any reward</option><option value="500">$5 or more</option><option value="1000">$10 or more</option><option value="1500">$15 or more</option><option value="2000">$20 or more</option><option value="custom">Custom amount</option></select></label>
                {customReward && <label className="grid gap-1.5 text-sm font-bold">Custom minimum reward ($)<input type="number" min="0" max="1000" step="0.01" value={(preferences.preferredMinimumRewardCents / 100).toFixed(2)} onChange={event => updatePreference("preferredMinimumRewardCents", Math.round(Math.max(0, Math.min(1000, Number(event.target.value) || 0)) * 100))} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal" /></label>}
                <label className="grid gap-1.5 text-sm font-bold sm:col-span-2">Preferred campus area (optional)<select value={preferences.preferredQuestCampusArea ?? ""} onChange={event => updatePreference("preferredQuestCampusArea", event.target.value || null)} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal"><option value="">Not set</option>{campusAreas.map(area => <option key={area} value={area}>{area}</option>)}</select></label>
              </div>
              <fieldset className="border-t border-[#BED8D4] pt-5"><legend className="text-sm font-bold">People suggestions</legend><div className="mt-3 flex flex-wrap gap-2">{interests.map(interest => { const selected = preferences.interests.includes(interest); return <button key={interest} type="button" aria-pressed={selected} onClick={() => updatePreference("interests", selected ? preferences.interests.filter(item => item !== interest) : preferences.interests.length < 10 ? [...preferences.interests, interest] : preferences.interests)} className={["min-h-11 rounded-full border px-4 text-sm font-semibold", selected ? "border-[#08679e] bg-[#08679e] text-white" : "border-[#BED8D4] hover:bg-[#EAF3F2]"].join(" ")}>{interest}</button>; })}</div><label className="mt-4 grid gap-1.5 text-sm font-bold">Suggestion area<select value={preferences.campusRegion ?? ""} onChange={event => updatePreference("campusRegion", event.target.value || null)} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal"><option value="">Not set</option>{campusAreas.map(area => <option key={area} value={area}>{area}</option>)}</select></label></fieldset>
              <label className="flex min-h-12 items-center gap-3 text-sm font-semibold"><input type="checkbox" checked={preferences.questRecommendationsEnabled} onChange={event => updatePreference("questRecommendationsEnabled", event.target.checked)} className="h-5 w-5 accent-[#08679e]" />Personalize quest recommendations</label>
              <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={savingPreferences || !preferencesLoaded} onClick={() => void savePreferences()} className="min-h-12 rounded-lg bg-[#08679e] px-5 text-sm font-bold text-white hover:bg-[#075785] disabled:opacity-50">{savingPreferences ? "Saving…" : "Save preferences"}</button>{preferenceMessage && <span role="status" className="text-sm font-semibold text-emerald-700">{preferenceMessage}</span>}{preferenceError && <span role="alert" className="text-sm text-red-700">{preferenceError}</span>}</div>
            </div>}
          </section>}

          {tab === "notifications" && <section><h2 className="text-xl font-bold">Notifications</h2><p className="mt-1 text-sm text-slate-600">Choose which optional alerts appear in the in-app notifications list. Quest status and messages remain available in their pages.</p>{loadingPreferences ? <p role="status" className="mt-5 text-sm text-slate-600">Loading your preferences…</p> : <div className="mt-5 grid gap-4">
            {([["notificationsQuestEnabled", "Quest and delivery updates"], ["notificationsMessagesEnabled", "New message alerts"], ["notificationsPaymentsEnabled", "Payment updates"], ["notificationsReviewsEnabled", "Reviews and ratings"]] as const).map(([key, label]) => <label key={key} className="flex min-h-14 items-center justify-between gap-4 border-b border-[#BED8D4] py-3 text-sm font-semibold">{label}<input type="checkbox" checked={preferences[key]} onChange={event => updatePreference(key, event.target.checked)} className="h-5 w-5 accent-[#08679e]" /></label>)}
            <p className="text-xs text-slate-500">Only in-app notifications are supported. Email and browser push controls are not shown because those channels are not enabled.</p><button type="button" disabled={savingPreferences || !preferencesLoaded} onClick={() => void savePreferences()} className="min-h-12 w-fit rounded-lg bg-[#08679e] px-5 text-sm font-bold text-white hover:bg-[#075785] disabled:opacity-50">{savingPreferences ? "Saving…" : "Save notification settings"}</button>
          </div>}</section>}

          {tab === "maps" && <section><h2 className="text-xl font-bold">Maps & Navigation</h2><p className="mt-1 text-sm text-slate-600">Change route defaults. You can still change travel mode and move the map during a quest.</p>{loadingPreferences ? <p role="status" className="mt-5 text-sm text-slate-600">Loading your preferences…</p> : <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-bold">Default travel mode<select value={preferences.preferredTravelMode} onChange={event => updatePreference("preferredTravelMode", event.target.value)} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal"><option value="foot">Walking</option><option value="cycling">Cycling</option><option value="driving">Driving</option></select></label>
            <label className="grid gap-1.5 text-sm font-bold">Distance units<select value={preferences.distanceUnit} onChange={event => updatePreference("distanceUnit", event.target.value)} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal"><option value="miles">Miles and feet</option><option value="kilometers">Kilometers and meters</option></select></label>
            <label className="grid gap-1.5 text-sm font-bold sm:col-span-2">Map appearance<select value={preferences.mapAppearance} onChange={event => updatePreference("mapAppearance", event.target.value)} className="min-h-12 rounded-lg border border-[#BED8D4] bg-white px-3 font-normal"><option value="match-theme">Match app theme</option><option value="standard">Standard</option><option value="dark">Dark map</option><option value="satellite">Satellite</option></select></label>
            {([["followLocation", "Follow my location while navigating"], ["showGpsAccuracy", "Show GPS accuracy"], ["showRouteOverview", "Show route overview when navigation starts"]] as const).map(([key, label]) => <label key={key} className="flex min-h-12 items-center justify-between gap-3 border-b border-[#BED8D4] py-2 text-sm font-semibold sm:col-span-2">{label}<input type="checkbox" checked={preferences[key]} onChange={event => updatePreference(key, event.target.checked)} className="h-5 w-5 accent-[#08679e]" /></label>)}
            <p className="text-xs text-slate-500 sm:col-span-2">Routing uses the existing walking, cycling, and driving service and its current 50-mile eligibility limit.</p><button type="button" disabled={savingPreferences || !preferencesLoaded} onClick={() => void savePreferences()} className="min-h-12 w-fit rounded-lg bg-[#08679e] px-5 text-sm font-bold text-white hover:bg-[#075785] disabled:opacity-50">{savingPreferences ? "Saving…" : "Save map settings"}</button>
          </div>}</section>}

          {tab === "privacy" && <section><h2 className="text-xl font-bold">Privacy & Safety</h2><p className="mt-1 text-sm text-slate-600">Control how profile discovery works. Verified identity and details shared with quest participants remain available as needed for safety.</p>{loadingPreferences ? <p role="status" className="mt-5 text-sm text-slate-600">Loading your preferences…</p> : <div className="mt-5 grid gap-4">
            <label className="flex min-h-16 items-center justify-between gap-4 border-b border-[#BED8D4] py-3 text-sm font-semibold"><span>Personalize people suggestions using my interests and area</span><input type="checkbox" checked={preferences.personalizedRecommendationsEnabled} onChange={event => updatePreference("personalizedRecommendationsEnabled", event.target.checked)} className="h-5 w-5 accent-[#08679e]" /></label>
            <label className="flex min-h-16 items-center justify-between gap-4 border-b border-[#BED8D4] py-3 text-sm font-semibold"><span>Allow my profile to appear in search and suggestions</span><input type="checkbox" checked={preferences.publicDiscoveryEnabled} onChange={event => updatePreference("publicDiscoveryEnabled", event.target.checked)} className="h-5 w-5 accent-[#08679e]" /></label>
            <p className="text-xs text-slate-500">When profile discovery is off, other users cannot find your profile through search or suggestions. Block and report controls remain available on profiles.</p><button type="button" disabled={savingPreferences || !preferencesLoaded} onClick={() => void savePreferences()} className="min-h-12 w-fit rounded-lg bg-[#08679e] px-5 text-sm font-bold text-white hover:bg-[#075785] disabled:opacity-50">{savingPreferences ? "Saving…" : "Save privacy settings"}</button>
          </div>}</section>}

          {tab === "support" && <section><h2 className="text-xl font-bold">Help & Support</h2><div className="mt-5 grid gap-3 sm:grid-cols-2"><a href="/app?page=help" className="flex min-h-14 items-center justify-between rounded-lg border border-[#BED8D4] px-4 font-semibold hover:bg-[#EAF3F2]">Help center<Icon name="chevron" /></a><a href="/app?page=faq" className="flex min-h-14 items-center justify-between rounded-lg border border-[#BED8D4] px-4 font-semibold hover:bg-[#EAF3F2]">Frequently asked questions<Icon name="chevron" /></a></div></section>}
          {tab === "legal" && <section><h2 className="text-xl font-bold">Legal</h2><div className="mt-5 grid gap-3 sm:grid-cols-2"><a href="/terms" className="flex min-h-14 items-center justify-between rounded-lg border border-[#BED8D4] px-4 font-semibold hover:bg-[#EAF3F2]">Terms and Conditions<Icon name="chevron" /></a><a href="/privacy" className="flex min-h-14 items-center justify-between rounded-lg border border-[#BED8D4] px-4 font-semibold hover:bg-[#EAF3F2]">Privacy Policy<Icon name="chevron" /></a></div></section>}
          {tab === "payment" && <WalletPage />}

          <div className="mt-8 hidden border-t border-[#BED8D4] pt-5 md:block"><button type="button" onClick={() => onSignOut?.()} className="rounded-lg px-3 py-2 text-sm font-bold text-slate-600 hover:bg-[#EAF3F2]">Sign out</button></div>
        </div>}
      </div>
      <div className="mt-8 border-t border-[#BED8D4] pt-4 text-xs text-slate-500"><p>Legal information</p><div className="mt-2 flex flex-wrap gap-4 font-semibold"><a href="/terms" className="hover:underline">Terms and Conditions</a><a href="/privacy" className="hover:underline">Privacy Policy</a></div></div>
    </section>
  </main>;
}
