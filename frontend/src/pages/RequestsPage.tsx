import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "../api";
import Icon, { type IconName } from "../components/Icon";
import { categories as availableCategories, type Request } from "../data/requests";
import { isWithinMITCampus } from "../data/addressPolicy";
import useMobileViewport from "../hooks/useMobileViewport";
import type { MapSelection } from "./ExploreTasks";

export type QuestSort = "recommended" | "newest" | "oldest" | "highest-reward" | "highest-rating" | "closest" | "ending-soon";
type Coordinates = { lat: number; lng: number };
type QuestPreferences = { preferredQuestCategories: string[]; preferredQuestDistanceKm: number | null; preferredQuestCampusArea: string | null; questRecommendationsEnabled: boolean; preferredQuestSort: QuestSort; distanceUnit: "miles" | "kilometers" };
type Props = {
  requests: Request[];
  query: string;
  category: string;
  sort: QuestSort | null;
  currentKerb: string;
  currentLocation: Coordinates | null;
  loading: boolean;
  error: string;
  onSearch: (query: string) => void;
  onCategory: (category: string) => void;
  onSort: (sort: QuestSort) => void;
  onChooseLocation: () => void;
  onRetry: () => void;
  onPost: () => void;
  onViewQuest: (id: string | number) => void;
  onToggleMap: () => void;
  renderMap?: (quests: Request[], selection: MapSelection) => ReactNode;
};

const defaultPreferences: QuestPreferences = { preferredQuestCategories: [], preferredQuestDistanceKm: null, preferredQuestCampusArea: null, questRecommendationsEnabled: true, preferredQuestSort: "recommended", distanceUnit: "miles" };
const sortOptions: [QuestSort, string][] = [
  ["recommended", "Recommended"], ["newest", "Newest first"], ["oldest", "Oldest first"],
  ["highest-reward", "Highest reward"], ["highest-rating", "Highest rating"], ["closest", "Nearest to me"], ["ending-soon", "Ending soon"],
];
const categoryIcons: Record<string, IconName> = { All: "grid", Delivery: "truck", Moving: "box", "Home Help": "home", Tech: "wrench", Academic: "book", "Lost & Found": "search" };
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });

function distanceKm(from: Coordinates, to: Coordinates) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function rewardCents(request: Request) {
  return request.rewardCents ?? Math.round(Number(request.reward) * 100);
}

function dueText(value: string) {
  const due = new Date(value);
  if (!Number.isFinite(due.getTime())) return null;
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const day = due.toDateString() === today.toDateString() ? "Today" : due.toDateString() === tomorrow.toDateString() ? "Tomorrow" : dateFormat.format(due);
  return day + ", " + timeFormat.format(due);
}

export default function RequestsPage({ requests, query, category, sort, currentKerb, currentLocation, loading, error, onSearch, onCategory, onSort, onChooseLocation, onRetry, onPost, onViewQuest, onToggleMap, renderMap }: Props) {
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [preferencesUnavailable, setPreferencesUnavailable] = useState(false);
  const [areaIds, setAreaIds] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const resultsScroll = useRef<HTMLDivElement>(null);
  const sortBy = sort ?? preferences.preferredQuestSort;
  const mapOpen = Boolean(renderMap);
  const mobile = useMobileViewport();
  const mobileMap = mapOpen && mobile;
  const hasFilters = query.trim() || category !== "All";
  const selectArea = useCallback((ids: string[] | null) => {
    setAreaIds(ids);
    if (resultsScroll.current) resultsScroll.current.scrollTop = 0;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/profile/discovery", { signal: controller.signal })
      .then(async response => response.ok ? (await response.json()).data : null)
      .then(data => {
        if (controller.signal.aborted) return;
        if (data) setPreferences({ ...defaultPreferences, ...data });
        else setPreferencesUnavailable(true);
      })
      .catch(() => { if (!controller.signal.aborted) setPreferencesUnavailable(true); });
    return () => controller.abort();
  }, []);

  const items = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const matching = requests.filter(request => (request.status ?? "open") === "open" && !request.expired
      && (category === "All" || request.category === category)
      && (!normalized || [request.title, request.description, request.location, request.pickupLocation?.buildingName, request.category].join(" ").toLowerCase().includes(normalized)));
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
          : address.toLowerCase().includes(preferences.preferredQuestCampusArea.toLowerCase());
        if (matchesArea) score += 0.8;
      }
      return score;
    };
    const stableTie = (a: Request, b: Request) => String(a.id).localeCompare(String(b.id));
    return matching.sort((a, b) => {
      const createdA = timestamp(a.createdAt);
      const createdB = timestamp(b.createdAt);
      const newest = (createdB ?? -Infinity) - (createdA ?? -Infinity);
      if (sortBy === "highest-reward") return rewardCents(b) - rewardCents(a) || stableTie(a, b);
      if (sortBy === "highest-rating") return (b.requesterRating ?? b.rating ?? -1) - (a.requesterRating ?? a.rating ?? -1) || newest || stableTie(a, b);
      if (sortBy === "closest" && currentLocation) return distance(a) - distance(b) || newest || stableTie(a, b);
      if (sortBy === "oldest") return createdA == null ? (createdB == null ? stableTie(a, b) : 1) : createdB == null ? -1 : createdA - createdB || stableTie(a, b);
      if (sortBy === "ending-soon") return (timestamp(a.expiresAt ?? a.end) ?? Infinity) - (timestamp(b.expiresAt ?? b.end) ?? Infinity) || newest || stableTie(a, b);
      if (sortBy === "recommended") return recommendationScore(b) - recommendationScore(a) || newest || stableTie(a, b);
      return newest || stableTie(a, b);
    });
  }, [requests, query, category, sortBy, currentLocation, preferences]);

  const areaSelected = mapOpen && areaIds !== null;
  const shownItems = areaSelected
    ? [...items, ...requests.filter(request => request.status === "in_progress" && request.helper === currentKerb)]
      .filter(request => areaIds.includes(String(request.id)))
    : items;
  const map = renderMap?.(items, { ids: areaIds, onChange: selectArea });
  const search = (value: string) => { selectArea(null); onSearch(value); };
  const chooseCategory = (value: string) => { selectArea(null); onCategory(value); };
  const toggleMap = () => { selectArea(null); setExpanded(false); onToggleMap(); };

  return <main className={`marketplace${mapOpen ? " marketplace--map" : ""}${mobileMap ? " marketplace--mobile-map" : ""}`} data-sheet-expanded={mobileMap && expanded || undefined}>
    <div className="marketplace-discovery">
      <div className="marketplace-controls">
    <header className="marketplace-intro">
      <div className="marketplace-heading">
        <div>
          <h1>Explore quests</h1>
          <p>Find tasks around MIT.</p>
        </div>
        <button type="button" onClick={toggleMap} className="marketplace-view">
          <Icon name={mapOpen ? "list" : "map"} size={19} />{mapOpen ? "List view" : "Map view"}
        </button>
      </div>
      <div className="marketplace-search">
        <Icon name="search" size={21} />
        <label htmlFor="quest-search" className="sr-only">Find a quest</label>
        <input id="quest-search" value={query} onChange={event => search(event.target.value)} type="search" placeholder={mobileMap ? "Search quests" : "Search quests or buildings"} />
        {query && <button type="button" onClick={() => search("")} aria-label="Clear quest search"><Icon name="x" size={19} /></button>}
      </div>
    </header>

    <div className="marketplace-categories" role="group" aria-label="Quest categories">
      {availableCategories.map(value => <button type="button" key={value} onClick={() => chooseCategory(value)} aria-pressed={category === value}>
        <Icon name={categoryIcons[value] ?? "grid"} size={18} />{value === "All" ? "All quests" : value}
      </button>)}
    </div>
      </div>
      {map}
    </div>

    <section className="marketplace-results" aria-labelledby="marketplace-results-title" aria-busy={loading}>
      <div className="marketplace-results-header">
      {mobileMap && <button type="button" className="marketplace-sheet-toggle" aria-controls="marketplace-results-content" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <Icon name="chevron" size={16} /><span>{expanded ? "Show more map" : "Expand quest list"}</span>
      </button>}
      <div className="marketplace-results-bar">
        <h2 id="marketplace-results-title" aria-live={mapOpen ? "polite" : undefined}><span className="marketplace-results-label">{areaSelected ? "Quests at this pin" : hasFilters ? "Search results" : "Available quests"}</span>{!loading && !error && <span>{shownItems.length}</span>}</h2>
        {areaSelected ? <button type="button" className="marketplace-area-reset" aria-label="Clear pin selection" onClick={() => selectArea(null)}><Icon name="x" size={16} /> Show all</button> : <div className="marketplace-sort">
          <Icon name="settings" size={17} />
          <label htmlFor="quest-sort" className="sr-only">Sort quests</label>
          <select id="quest-sort" value={sortBy} onChange={event => onSort(event.target.value as QuestSort)}>
            {sortOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <Icon name="chevron" size={13} />
        </div>}
      </div>
      </div>
      <div id="marketplace-results-content" ref={resultsScroll} className="marketplace-results-content" tabIndex={mapOpen ? 0 : undefined} role={mapOpen ? "region" : undefined} aria-label={mapOpen ? "Quest list" : undefined}>
      {sortBy === "closest" && !currentLocation && <p className="marketplace-location-note">Showing newest until you <button type="button" onClick={onChooseLocation}>choose a location</button>.</p>}
      {sortBy === "recommended" && (preferencesUnavailable || !preferences.questRecommendationsEnabled) && <p className="marketplace-location-note">Showing newest quests first.</p>}

      {error ? <div className="marketplace-state" role="alert">
        <Icon name="history" size={26} />
        <h3>We couldn’t load quests</h3>
        <p>Check your connection and try again.</p>
        <button type="button" className="sq-button" onClick={onRetry}>Try again</button>
      </div> : loading && !requests.length ? <div className="marketplace-grid" role="status" aria-label="Loading quests">
        {Array.from({ length: 4 }, (_, index) => <div className="marketplace-skeleton" key={index} aria-hidden="true"><span /><span /><span /></div>)}
      </div> : !shownItems.length ? <div className="marketplace-state">
        <Icon name={hasFilters ? "search" : "grid"} size={27} />
        <h3>{areaSelected ? "No quests at this pin" : hasFilters ? "No matching quests" : "No open quests yet"}</h3>
        <p>{areaSelected ? "This quest may have just changed." : hasFilters ? "Try a different search or look across every category." : "Need a hand on campus? Start by posting a quest."}</p>
        <button type="button" className="sq-button" onClick={areaSelected ? () => selectArea(null) : hasFilters ? () => { search(""); chooseCategory("All"); } : onPost}>{areaSelected ? "See all quests" : hasFilters ? "Clear filters" : "Post a quest"}</button>
      </div> : <ul className="marketplace-grid">
        {shownItems.map(request => {
          const location = request.pickupLocation?.buildingName || request.location || request.pickup || "Location on request";
          const deadline = request.end ?? request.expiresAt;
          const due = deadline ? dueText(deadline) : null;
          const distance = currentLocation && request.lat != null && request.lng != null
            ? distanceKm(currentLocation, { lat: request.lat, lng: request.lng }) : null;
          const money = rewardCents(request);
          return <li key={request.id}>
            <button type="button" className="marketplace-card" onClick={() => onViewQuest(request.id)}>
              <span className="marketplace-card-icon" data-category={request.category}>
                {request.imageUrl ? <img src={request.imageUrl} alt="" loading="lazy" /> : <Icon name={categoryIcons[request.category] ?? "bolt"} size={23} />}
              </span>
              <span className="marketplace-card-main">
                <span className="marketplace-card-category">{request.category}{request.status === "in_progress" ? " · In progress" : ""}</span>
                <strong>{request.title}</strong>
              </span>
              <span className="marketplace-card-price">{Number.isFinite(money) ? currency.format(money / 100) : "Reward TBD"}</span>
              <span className="marketplace-card-facts">
                <span><Icon name="location" size={16} />{location}{distance != null && <span className="marketplace-distance"> · {preferences.distanceUnit === "kilometers" ? distance.toFixed(1) + " km" : (distance * 0.621371).toFixed(1) + " mi"}</span>}</span>
                {due && <span><Icon name="history" size={16} /><time dateTime={deadline ?? undefined}>{due}</time></span>}
              </span>
              <Icon name="chevron" size={18} className="marketplace-card-arrow" />
            </button>
          </li>;
        })}
      </ul>}
      </div>
    </section>
  </main>;
}
