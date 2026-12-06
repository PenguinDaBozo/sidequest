import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "../api";
import Icon from "../components/Icon";
import QuestCountdown from "../components/QuestCountdown";
import { categories as availableCategories } from "../data/requests";
import type { Request } from "../data/requests";
import { isWithinMITCampus } from "../data/addressPolicy";

type Props = { requests: Request[]; query: string; currentLocation: { lat: number; lng: number } | null; onViewQuest: (id: string | number) => void };
type SortBy = "recommended" | "newest" | "oldest" | "highest-reward" | "highest-rating" | "closest" | "ending-soon";
type QuestPreferences = { preferredQuestCategories: string[]; preferredQuestDistanceKm: number | null; preferredMinimumRewardCents: number; preferredQuestCampusArea: string | null; questRecommendationsEnabled: boolean; preferredQuestSort: SortBy; distanceUnit: "miles" | "kilometers" };
const defaultQuestPreferences: QuestPreferences = { preferredQuestCategories: [], preferredQuestDistanceKm: null, preferredMinimumRewardCents: 0, preferredQuestCampusArea: null, questRecommendationsEnabled: true, preferredQuestSort: "recommended", distanceUnit: "miles" };

function distanceKm(from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function distanceMiles(from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  return distanceKm(from, to) * 0.621371;
}

function rewardCents(request: Request) {
  if (Number.isFinite(request.rewardCents)) return request.rewardCents as number;
  const reward = Number.parseFloat(request.reward);
  return Number.isFinite(reward) ? Math.round(reward * 100) : 0;
}

function countdownExpiration(request: Request): string | null {
  const expiryValue = request.expiresAt ?? request.end;
  const expiryMs = expiryValue ? Date.parse(expiryValue) : NaN;
  if (Number.isFinite(expiryMs)) return new Date(expiryMs).toISOString();
  const createdMs = request.createdAt ? Date.parse(request.createdAt) : NaN;
  return Number.isFinite(createdMs) ? new Date(createdMs + 24 * 60 * 60 * 1000).toISOString() : null;
}

export default function RequestsPage({ requests, query, currentLocation, onViewQuest }: Props) {
  const [category, setCategory] = useState("All");
  const [sortBy, setSortBy] = useState<SortBy>("recommended");
  const [mobileSearch, setMobileSearch] = useState("");
  const [sortSheetOpen, setSortSheetOpen] = useState(false);
  const [preferences, setPreferences] = useState<QuestPreferences>(defaultQuestPreferences);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [preferencesLoadError, setPreferencesLoadError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/profile/discovery", { signal: controller.signal })
      .then(async response => response.ok ? response.json() : null)
      .then(result => {
        if (controller.signal.aborted) return;
        const data = result?.data;
        if (data) {
          const next = { ...defaultQuestPreferences, ...data };
          setPreferences(next);
          setSortBy(next.preferredQuestSort);
          setPreferencesLoaded(true);
        }
        else setPreferencesLoadError(true);
      })
      .catch(() => { if (!controller.signal.aborted) setPreferencesLoadError(true); });
    return () => controller.abort();
  }, []);
  const items = useMemo(() => {
    const normalized = (query || mobileSearch).trim().toLowerCase();
    const matching = requests.filter(request => (request.status ?? "open") === "open" && !request.expired && (category === "All" || request.category === category)
      && (!normalized || (request.title + " " + request.description + " " + request.location + " " + request.category).toLowerCase().includes(normalized)));
    const timestamp = (value?: string | null) => { const parsed = value ? Date.parse(value) : NaN; return Number.isFinite(parsed) ? parsed : null; };
    const distance = (request: Request) => currentLocation && request.lat != null && request.lng != null
      ? distanceKm(currentLocation, { lat: request.lat, lng: request.lng })
      : Infinity;
    const recommendationScore = (request: Request) => {
      if (!preferences.questRecommendationsEnabled) return 0;
      let score = 0;
      if (preferences.preferredQuestCategories.includes(request.category)) score += 3;
      if (preferences.preferredQuestDistanceKm && Number.isFinite(distance(request))) {
        score += 0.8 * Math.max(0, 1 - distance(request) / preferences.preferredQuestDistanceKm);
      }
      if (preferences.preferredQuestCampusArea) {
        const address = request.location + " " + (request.pickup ?? "");
        const matchesArea = preferences.preferredQuestCampusArea === "MIT campus"
          ? request.lat != null && request.lng != null && isWithinMITCampus(request.lat, request.lng)
          : address.toLocaleLowerCase("en-US").includes(preferences.preferredQuestCampusArea.toLocaleLowerCase("en-US"));
        if (matchesArea) score += 0.8;
      }
      if (preferences.preferredMinimumRewardCents > 0 && rewardCents(request) >= preferences.preferredMinimumRewardCents) score += 0.5;
      return score;
    };
    const stableTie = (a: Request, b: Request) => String(a.id).localeCompare(String(b.id));
    return matching.sort((a, b) => {
      const createdA = timestamp(a.createdAt);
      const createdB = timestamp(b.createdAt);
      if (sortBy === "highest-reward") return rewardCents(b) - rewardCents(a) || stableTie(a, b);
      if (sortBy === "highest-rating") return (b.rating ?? -1) - (a.rating ?? -1) || stableTie(a, b);
      if (sortBy === "closest" && currentLocation) return distance(a) - distance(b) || (createdB ?? -Infinity) - (createdA ?? -Infinity) || stableTie(a, b);
      if (sortBy === "oldest") return createdA == null ? (createdB == null ? stableTie(a, b) : 1) : createdB == null ? -1 : createdA - createdB || stableTie(a, b);
      if (sortBy === "ending-soon") {
        const deadlineA = timestamp(a.expiresAt ?? a.end) ?? Infinity;
        const deadlineB = timestamp(b.expiresAt ?? b.end) ?? Infinity;
        return deadlineA - deadlineB || (createdB ?? -Infinity) - (createdA ?? -Infinity) || stableTie(a, b);
      }
      if (sortBy === "recommended" && preferencesLoaded && preferences.questRecommendationsEnabled) {
        return recommendationScore(b) - recommendationScore(a) || (createdB ?? -Infinity) - (createdA ?? -Infinity) || stableTie(a, b);
      }
      return (createdB ?? -Infinity) - (createdA ?? -Infinity) || stableTie(a, b);
    });
  }, [requests, query, mobileSearch, category, sortBy, currentLocation, preferences, preferencesLoaded]);

  useEffect(() => {
    if (!sortSheetOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setSortSheetOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", closeOnEscape); };
  }, [sortSheetOpen]);

  const sortOptions: { id: SortBy; label: string }[] = [
    { id: "recommended", label: "Recommended" },
    { id: "newest", label: "Newest first" },
    { id: "oldest", label: "Oldest first" },
    { id: "highest-reward", label: "Highest reward" },
    { id: "highest-rating", label: "Highest rating" },
    { id: "closest", label: "Nearest to me" },
    { id: "ending-soon", label: "Ending soon" },
  ];

  const categoryIcons: Record<string, "grid" | "truck" | "bolt" | "home" | "wrench" | "book" | "arrow"> = {
    All: "grid", Delivery: "truck", Moving: "arrow", "Home Help": "home", Tech: "wrench", Academic: "book",
  };
  const selectedSort = sortOptions.find(option => option.id === sortBy)?.label ?? "Recommended";

  return <main className="requests-page min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-5 pb-7 pt-1 sm:px-8">
    <div className="mx-auto max-w-5xl">
      <div className="border-b border-[#BED8D4] pb-5">
        <h1 className="mobile-explore-heading">Explore quests</h1>
        <label className="mobile-quest-search">
          <Icon name="search" size={20} />
          <span className="sr-only">Find a quest</span>
          <input value={mobileSearch} onChange={event => setMobileSearch(event.target.value)} type="search" placeholder="Find a quest…" />
          {mobileSearch && <button type="button" onClick={() => setMobileSearch("")} aria-label="Clear quest search"><Icon name="x" size={18} /></button>}
          <button type="button" onClick={() => setSortSheetOpen(true)} aria-label={`Sort quests, currently ${selectedSort}`} aria-haspopup="dialog"><Icon name="settings" size={19} /></button>
        </label>
        <div className="quest-category-scroll min-w-0 overflow-x-auto overscroll-x-contain" role="group" aria-label="Quest categories" tabIndex={0}>
          <div className="flex w-max min-w-full flex-nowrap justify-between gap-3">
          {availableCategories.map(value => <button key={value} type="button" onClick={() => setCategory(value)} aria-pressed={category === value} className={`flex min-w-[82px] shrink-0 flex-col items-center gap-2 px-4 py-3 text-xs font-semibold transition ${category === value ? "text-[#08679e]" : "text-slate-600 hover:text-[#2081C3]"}`}><Icon name={categoryIcons[value]} size={22} /><span>{value === "All" ? "All quests" : value}</span></button>)}
          </div>
        </div>
        <div className="mobile-sort-summary"><span>Sort by</span><button type="button" onClick={() => setSortSheetOpen(true)} aria-haspopup="dialog">{selectedSort}<Icon name="chevron" size={16} /></button></div>
        <div className="mt-4">
          <div className="desktop-sort-options quest-category-scroll min-w-0 overflow-x-auto overscroll-x-contain" role="group" aria-label="Quest sorting options" tabIndex={0}>
            <div className="flex w-max min-w-full flex-nowrap gap-2">
              {sortOptions.map(option => <button key={option.id} type="button" onClick={() => setSortBy(option.id)} aria-pressed={sortBy === option.id} className={`shrink-0 whitespace-nowrap rounded-md border px-3 py-2 text-sm font-semibold transition ${sortBy === option.id ? "border-[#2081C3] bg-[#E5F1F3] text-[#08679e]" : "border-[#BED8D4] bg-white text-slate-600 hover:bg-[#E5F1F3]"}`}>{option.label}</button>)}
            </div>
          </div>
          {sortBy === "recommended" && !preferencesLoaded && !preferencesLoadError && <p role="status" className="mt-2 text-xs text-slate-500">Loading your saved quest preferences…</p>}
          {sortBy === "recommended" && preferencesLoadError && <p role="status" className="mt-2 text-xs text-slate-500">Could not load saved preferences; showing newest quests.</p>}
          {sortBy === "recommended" && preferencesLoaded && !preferences.questRecommendationsEnabled && <p className="mt-2 text-xs text-slate-500">Personalized recommendations are off; showing newest quests first.</p>}
          {sortBy === "recommended" && preferencesLoaded && preferences.questRecommendationsEnabled && <p className="mt-2 text-xs text-slate-500">Saved preferences rank matching quests first. All active quests remain available.</p>}
          {sortBy === "closest" && !currentLocation && <p className="mt-2 text-xs text-slate-500">Set a location in the top bar to sort by distance.</p>}
        </div>
      </div>
      {!items.length ? <p className="py-14 text-center text-sm text-slate-500">No quests match your search.</p> : <>
      <div className="mobile-quest-list">{items.map(request => <button key={request.id} type="button" onClick={() => onViewQuest(request.id)} className="mobile-quest-card">
        {request.imageUrl ? <img src={request.imageUrl} alt="" loading="lazy" /> : <span className="mobile-quest-category-icon"><Icon name={categoryIcons[request.category] ?? "bolt"} size={23} /></span>}
        <span className="mobile-quest-copy"><strong>{request.title}</strong><span>{request.location || request.pickup || request.category}</span></span>
        <strong className="mobile-quest-reward">${request.reward}</strong>
        <span className="mobile-quest-meta"><span><QuestCountdown expiresAt={countdownExpiration(request)} /></span><Icon name="chevron" size={18} /></span>
      </button>)}</div>
      <div className="grid grid-cols-1 gap-5 py-6 sm:grid-cols-2 lg:grid-cols-3 desktop-quest-list">{items.map(request => <button key={request.id} onClick={() => onViewQuest(request.id)} className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-[#BED8D4] bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
        {request.imageUrl ? <img src={request.imageUrl} alt="" className="aspect-[16/9] w-full border-[6px] border-white object-cover" /> : <div className="quest-preview-art aspect-[16/9] w-full rounded-none border-[6px] border-white" aria-hidden="true"><span className="text-4xl">↗</span></div>}
        <div className="flex flex-1 flex-col p-4"><div className="flex items-center justify-between gap-3"><h2 className="min-w-0 truncate font-extrabold">{request.title}</h2><span className="shrink-0 text-xs font-semibold text-slate-500">{currentLocation && request.lat != null && request.lng != null ? preferences.distanceUnit === "kilometers" ? `${distanceKm(currentLocation, { lat: request.lat, lng: request.lng }).toFixed(1)} km away` : `${distanceMiles(currentLocation, { lat: request.lat, lng: request.lng }).toFixed(1)} mi away` : "Distance unavailable"}</span></div><span className="mt-1 text-xs text-slate-500">Posted by {request.poster}{request.requesterReviewCount ? <span className="ml-1 font-semibold text-slate-600"><span className="text-[#2081C3]">★</span> {request.requesterRating?.toFixed(1)} ({request.requesterReviewCount})</span> : <span className="ml-1">· No reviews yet</span>}</span><QuestCountdown expiresAt={countdownExpiration(request)} /><div className="mt-auto flex items-end justify-between border-t border-[#BED8D4] pt-3"><span className="text-lg font-extrabold text-[#2081C3]">${request.reward}</span><span className="text-xs font-semibold text-slate-500">View quest details →</span></div></div>
      </button>)}</div></>}
    </div>
    {sortSheetOpen && <div className="mobile-sort-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setSortSheetOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="mobile-sort-title" className="mobile-sort-sheet">
        <div className="mobile-sort-handle" aria-hidden="true" />
        <div className="mb-3 flex items-center justify-between"><h2 id="mobile-sort-title">Sort quests</h2><button type="button" onClick={() => setSortSheetOpen(false)} aria-label="Close sort options"><Icon name="x" size={20} /></button></div>
        <div role="radiogroup" aria-label="Sort quests" className="grid gap-1">{sortOptions.map(option => <button type="button" key={option.id} role="radio" aria-checked={sortBy === option.id} onClick={() => { setSortBy(option.id); setSortSheetOpen(false); }} className="mobile-sort-option"><span>{option.label}</span>{sortBy === option.id && <Icon name="check" size={19} />}</button>)}</div>
      </section>
    </div>}
  </main>;
}
