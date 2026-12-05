import { useEffect, useState } from "react";
import WalletPage from "./WalletPage";
import { apiFetch } from "../api";
import { categories } from "../data/requests";

type SettingsTab = "personalization" | "customization" | "payment";
const colorThemes = [
  { id: "ocean", label: "Ocean", page: "#f7f9f9", surface: "#ffffff", accent: "#08679e" },
  { id: "lavender", label: "Lavender", page: "#faf8ff", surface: "#ffffff", accent: "#7046a5" },
  { id: "forest", label: "Forest", page: "#f5f8f4", surface: "#ffffff", accent: "#39734c" },
  { id: "sunset", label: "Sunset", page: "#fff8f3", surface: "#ffffff", accent: "#bd5b31" },
] as const;
type ColorTheme = typeof colorThemes[number]["id"];

function readColorTheme(): ColorTheme {
  try {
    const saved = localStorage.getItem("sidequest-color-theme");
    return colorThemes.some(theme => theme.id === saved) ? saved as ColorTheme : "ocean";
  } catch { return "ocean"; }
}

type DiscoverySettings = {
  interests: string[];
  campusRegion: string | null;
  personalizedRecommendationsEnabled: boolean;
  publicDiscoveryEnabled: boolean;
  preferredQuestCategories: string[];
  preferredQuestDistanceKm: number | null;
  preferredMinimumRewardCents: number;
  preferredQuestCampusArea: string | null;
  questRecommendationsEnabled: boolean;
};

const tabs: { id: SettingsTab; label: string }[] = [
  { id: "personalization", label: "Personalization" },
  { id: "customization", label: "Customization" },
  { id: "payment", label: "Payment" },
];
const defaultSettings: DiscoverySettings = {
  interests: [],
  campusRegion: null,
  personalizedRecommendationsEnabled: true,
  publicDiscoveryEnabled: true,
  preferredQuestCategories: [],
  preferredQuestDistanceKm: null,
  preferredMinimumRewardCents: 0,
  preferredQuestCampusArea: null,
  questRecommendationsEnabled: true,
};
const campusAreas = ["MIT campus", "Kendall Square", "Central Square", "Harvard Square"];
const distanceChoices: { value: number | null; label: string }[] = [
  { value: null, label: "Any distance" },
  { value: 0.5, label: "0.5 km" },
  { value: 1, label: "1 km" },
  { value: 2, label: "2 km" },
  { value: 5, label: "5 km" },
  { value: 10, label: "10 km" },
  { value: 25, label: "25 km" },
];

export default function SettingsPage({ initialTab = "personalization" }: { initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [darkMode, setDarkMode] = useState(() => document.documentElement.dataset.theme === "dark");
  const [colorTheme, setColorTheme] = useState<ColorTheme>(readColorTheme);
  const [preferences, setPreferences] = useState<DiscoverySettings>(defaultSettings);
  const [loadingPreferences, setLoadingPreferences] = useState(true);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [preferenceMessage, setPreferenceMessage] = useState("");
  const [preferenceError, setPreferenceError] = useState("");

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    try { localStorage.setItem("sidequest-theme", darkMode ? "dark" : "light"); } catch { /* Theme still applies for this session. */ }
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.dataset.colorTheme = colorTheme;
    try { localStorage.setItem("sidequest-color-theme", colorTheme); } catch { /* Theme still applies for this session. */ }
  }, [colorTheme]);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/profile/discovery", { signal: controller.signal })
      .then(async response => {
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.msg ?? "Could not load personalization settings.");
        if (!result?.data) throw new Error("Your preferences could not be loaded. Refresh this page before saving changes.");
        return result.data as Partial<DiscoverySettings>;
      })
      .then(data => { if (data) { setPreferences({ ...defaultSettings, ...data }); setPreferencesLoaded(true); setPreferenceError(""); } })
      .catch(reason => { if (!controller.signal.aborted) setPreferenceError(reason instanceof Error ? reason.message : "Could not load personalization settings."); })
      .finally(() => { if (!controller.signal.aborted) setLoadingPreferences(false); });
    return () => controller.abort();
  }, []);

  async function savePreferences(next = preferences) {
    setSavingPreferences(true);
    setPreferenceError("");
    setPreferenceMessage("");
    try {
      const response = await apiFetch("/api/profile/discovery", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not save your preferences.");
      setPreferences(next);
      setPreferenceMessage("Preferences saved to your account.");
    } catch (reason) {
      setPreferenceError(reason instanceof Error ? reason.message : "Could not save your preferences.");
    } finally {
      setSavingPreferences(false);
    }
  }

  const toggleCategory = (category: string) => {
    setPreferences(current => ({
      ...current,
      preferredQuestCategories: current.preferredQuestCategories.includes(category)
        ? current.preferredQuestCategories.filter(item => item !== category)
        : [...current.preferredQuestCategories, category],
    }));
    setPreferenceMessage("");
  };
  const toggleInterest = (interest: string) => {
    const selected = preferences.interests.includes(interest);
    if (!selected && preferences.interests.length >= 10) { setPreferenceError("Choose up to 10 interests."); return; }
    setPreferenceError("");
    setPreferences(current => ({ ...current, interests: selected ? current.interests.filter(item => item !== interest) : [...current.interests, interest] }));
    setPreferenceMessage("");
  };

  return <main className="min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-5 py-8 sm:px-8">
    <section className="mx-auto max-w-5xl">
      <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)] md:gap-8">
        <nav aria-label="Settings sections" className="grid content-start gap-1 border-b border-[#BED8D4] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-4">
          {tabs.map(item => <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} onClick={() => setTab(item.id)} className={["w-full rounded-md border-l-4 px-4 py-3 text-left text-sm font-bold transition sm:text-base", tab === item.id ? "border-[#2081C3] bg-[#E5F1F3] text-[#08679e]" : "border-transparent text-slate-600 hover:bg-[#EAF3F2] hover:text-[#102A3A]"].join(" ")}>{item.label}</button>)}
        </nav>
        <div className="min-w-0">
          {tab === "payment" ? <WalletPage /> : tab === "customization" ? <section>
            <h2 className="text-xl font-bold">Customization</h2>
            <p className="mt-2 text-sm text-slate-600">Choose how SideQuest looks on this device.</p>
            <div className="mt-6 flex items-center justify-between gap-4 rounded-lg border border-[#BED8D4] bg-[#F7F9F9] p-4">
              <div>
                <h3 className="font-semibold">Dark mode</h3>
                <p className="mt-1 text-sm text-slate-600">Use a darker color theme across SideQuest. This preference stays on this device.</p>
              </div>
              <button type="button" role="switch" aria-label="Dark mode" aria-checked={darkMode} onClick={() => setDarkMode(enabled => !enabled)} className={["relative h-7 w-12 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2081C3]", darkMode ? "bg-[#08679e]" : "bg-slate-300"].join(" ")}>
                <span className="absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-[left]" style={{ left: darkMode ? 4 : 28 }} />
              </button>
            </div>
            <fieldset className="mt-6">
              <legend className="text-sm font-bold">Color theme</legend>
              <p className="mt-1 text-sm text-slate-600">Pick a palette for buttons, links, highlights, and surfaces.</p>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {colorThemes.map(theme => <label key={theme.id} className="cursor-pointer">
                  <input type="radio" name="sidequest-color-theme" value={theme.id} checked={colorTheme === theme.id} onChange={() => setColorTheme(theme.id)} className="peer sr-only" />
                  <span className="block rounded-lg border border-[#BED8D4] p-2 transition peer-checked:border-[#08679e] peer-checked:ring-2 peer-checked:ring-[#2081C3] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-[#2081C3]">
                    <span aria-hidden="true" className="flex h-8 overflow-hidden rounded-md border border-black/10">
                      <span className="flex-1" style={{ backgroundColor: theme.page }} />
                      <span className="w-1/3" style={{ backgroundColor: theme.accent }} />
                    </span>
                    <span className="mt-2 block text-center text-sm font-semibold">{theme.label}</span>
                  </span>
                </label>)}
              </div>
            </fieldset>
          </section> : <section>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold">Personalization</h2>
                <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">These preferences influence the Recommended order as soft signals. They never hide a quest; category filters you select in Quests still apply.</p>
              </div>
              <button type="button" disabled={loadingPreferences || savingPreferences || !preferencesLoaded} onClick={() => {
                const reset = { ...preferences, preferredQuestCategories: [], preferredQuestDistanceKm: null, preferredMinimumRewardCents: 0, preferredQuestCampusArea: null, questRecommendationsEnabled: true };
                setPreferences(reset);
                setPreferenceMessage("");
                void savePreferences(reset);
              }} className="rounded-lg border border-[#BED8D4] px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-[#EAF3F2] disabled:opacity-50">Reset quest preferences</button>
            </div>

            {loadingPreferences ? <p role="status" className="mt-5 text-sm text-slate-600">Loading your preferences…</p> : <>
              <fieldset className="mt-6">
                <legend className="text-sm font-bold">Preferred quest categories</legend>
                <div className="mt-3 flex flex-wrap gap-2">
                  {categories.filter(category => category !== "All").map(category => {
                    const selected = preferences.preferredQuestCategories.includes(category);
                    return <button key={category} type="button" aria-pressed={selected} onClick={() => toggleCategory(category)} className={["rounded-full border px-3 py-2 text-sm font-semibold transition", selected ? "border-[#08679e] bg-[#E5F1F3] text-[#08679e]" : "border-[#BED8D4] text-slate-600 hover:bg-[#EAF3F2]"].join(" ")}>{category}</button>;
                  })}
                </div>
                <p className="mt-2 text-xs text-slate-500">Leave all unselected to avoid a category preference.</p>
              </fieldset>

              <fieldset className="mt-6 border-t border-[#BED8D4] pt-5">
                <legend className="text-sm font-bold">People suggestions</legend>
                <p className="mt-1 text-xs text-slate-600">These are separate from your quest preferences.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {["Programming", "Electronics", "Engineering", "Design", "Fitness", "Gaming", "Photography", "Music", "Food", "Tutoring", "Delivery and errands"].map(interest => {
                    const selected = preferences.interests.includes(interest);
                    return <button key={interest} type="button" aria-pressed={selected} onClick={() => toggleInterest(interest)} className={["rounded-full border px-3 py-2 text-sm font-semibold transition", selected ? "border-[#08679e] bg-[#E5F1F3] text-[#08679e]" : "border-[#BED8D4] text-slate-600 hover:bg-[#EAF3F2]"].join(" ")}>{interest}</button>;
                  })}
                </div>
                <label className="mt-4 grid gap-1.5 text-sm font-bold">People suggestion area (optional)
                  <select value={preferences.campusRegion ?? ""} onChange={event => { setPreferences(current => ({ ...current, campusRegion: event.target.value || null })); setPreferenceMessage(""); }} className="rounded-lg border border-[#BED8D4] bg-white px-3 py-2.5 font-normal">
                    <option value="">Not set</option>
                    {campusAreas.map(area => <option key={area} value={area}>{area}</option>)}
                  </select>
                </label>
                <label className="mt-3 flex items-start gap-3 rounded-lg border border-[#BED8D4] p-4 text-sm">
                  <input type="checkbox" checked={preferences.personalizedRecommendationsEnabled} onChange={event => { setPreferences(current => ({ ...current, personalizedRecommendationsEnabled: event.target.checked })); setPreferenceMessage(""); }} className="mt-0.5 h-4 w-4 accent-[#08679e]" />
                  <span><span className="font-bold">Personalize people suggestions</span><span className="mt-1 block text-slate-600">Use selected interests and area to rank people suggestions.</span></span>
                </label>
                <label className="mt-3 flex items-start gap-3 rounded-lg border border-[#BED8D4] p-4 text-sm">
                  <input type="checkbox" checked={preferences.publicDiscoveryEnabled} onChange={event => { setPreferences(current => ({ ...current, publicDiscoveryEnabled: event.target.checked })); setPreferenceMessage(""); }} className="mt-0.5 h-4 w-4 accent-[#08679e]" />
                  <span><span className="font-bold">Allow my profile to appear in search and suggestions</span><span className="mt-1 block text-slate-600">When off, other people cannot find your profile in these discovery features.</span></span>
                </label>
              </fieldset>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-bold">Preferred quest distance
                  <select value={preferences.preferredQuestDistanceKm ?? ""} onChange={event => { setPreferences(current => ({ ...current, preferredQuestDistanceKm: event.target.value ? Number(event.target.value) : null })); setPreferenceMessage(""); }} className="rounded-lg border border-[#BED8D4] bg-white px-3 py-2.5 font-normal">
                    {distanceChoices.map(option => <option key={option.label} value={option.value ?? ""}>{option.label}</option>)}
                  </select>
                </label>
                <label className="grid gap-1.5 text-sm font-bold">Preferred minimum reward
                  <span className="flex items-center rounded-lg border border-[#BED8D4] bg-white px-3"><span aria-hidden="true">$</span><input type="number" min="0" max="1000" step="0.5" value={(preferences.preferredMinimumRewardCents / 100).toFixed(2)} onChange={event => { const dollars = Number.parseFloat(event.target.value); setPreferences(current => ({ ...current, preferredMinimumRewardCents: Number.isFinite(dollars) ? Math.max(0, Math.min(100000, Math.round(dollars * 100))) : 0 })); setPreferenceMessage(""); }} className="min-w-0 flex-1 border-0 bg-transparent px-2 py-2.5 outline-none" /></span>
                  <span className="font-normal text-slate-500">A soft preference, not a minimum quest filter.</span>
                </label>
                <label className="grid gap-1.5 text-sm font-bold sm:col-span-2">Quest campus area (optional)
                  <select value={preferences.preferredQuestCampusArea ?? ""} onChange={event => { setPreferences(current => ({ ...current, preferredQuestCampusArea: event.target.value || null })); setPreferenceMessage(""); }} className="rounded-lg border border-[#BED8D4] bg-white px-3 py-2.5 font-normal">
                    <option value="">Not set</option>
                    {campusAreas.map(area => <option key={area} value={area}>{area}</option>)}
                  </select>
                </label>
              </div>

              <label className="mt-5 flex items-start gap-3 rounded-lg border border-[#BED8D4] bg-[#F7F9F9] p-4 text-sm">
                <input type="checkbox" checked={preferences.questRecommendationsEnabled} onChange={event => { setPreferences(current => ({ ...current, questRecommendationsEnabled: event.target.checked })); setPreferenceMessage(""); }} className="mt-0.5 h-4 w-4 accent-[#08679e]" />
                <span><span className="font-bold">Personalize quest recommendations</span><span className="mt-1 block text-slate-600">When off, Recommended uses newest-first ordering. Your saved preferences remain available if you turn it back on.</span></span>
              </label>

              {preferenceError && <p role="alert" className="mt-4 text-sm text-red-700">{preferenceError}</p>}
              {preferenceMessage && <p role="status" className="mt-4 text-sm font-semibold text-emerald-700">{preferenceMessage}</p>}
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button type="button" disabled={savingPreferences || !preferencesLoaded} onClick={() => void savePreferences()} className="rounded-lg bg-[#08679e] px-5 py-3 text-sm font-bold text-white hover:bg-[#075785] disabled:cursor-wait disabled:opacity-60">{savingPreferences ? "Saving…" : "Save preferences"}</button>
                <span className="text-xs text-slate-500">Preferences are stored with your account and sync when you sign in elsewhere.</span>
              </div>
            </>}
          </section>}
          <footer className="mt-8 border-t border-[#BED8D4] pt-5 text-sm text-slate-600">
            <p>Legal information</p>
            <div className="mt-2 flex flex-wrap gap-4 font-semibold text-[#08679e]">
              <a href="/terms" className="underline underline-offset-4">Terms and Conditions (draft)</a>
              <a href="/privacy" className="underline underline-offset-4">Privacy Policy (draft)</a>
            </div>
          </footer>
        </div>
      </div>
    </section>
  </main>;
}
