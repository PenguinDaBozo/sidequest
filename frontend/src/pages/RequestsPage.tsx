import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { apiFetch } from "../api";
import Icon, { type IconName } from "../components/Icon";
import Avatar from "../components/Avatar";
import { categories as availableCategories, type Request } from "../data/requests";
import { isWithinMITCampus } from "../data/addressPolicy";
import useMobileViewport from "../hooks/useMobileViewport";
import type { MapSelection } from "./ExploreTasks";

export type QuestSort = "recommended" | "newest" | "oldest" | "highest-reward" | "highest-rating" | "closest" | "ending-soon";
type Coordinates = { lat: number; lng: number };
type HelperAvailability = { active: boolean; categories: string[]; region: string | null; note: string; expiresAt: string | null };
type AvailableHelper = { kerb: string; name: string; pfp: string | null; categories: string[]; region: string; note: string; expiresAt: string };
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
  onViewPerson: (kerb: string) => void;
  renderMap: (quests: Request[], selection: MapSelection) => ReactNode;
};

const defaultPreferences: QuestPreferences = { preferredQuestCategories: [], preferredQuestDistanceKm: null, preferredQuestCampusArea: null, questRecommendationsEnabled: true, preferredQuestSort: "recommended", distanceUnit: "miles" };
const helperCategories = ["Delivery", "Moving", "Home Help", "Tech", "Academic"];
const helperRegions = ["MIT campus", "Kendall Square", "Central Square", "Harvard Square"];
const emptyAvailability: HelperAvailability = { active: false, categories: ["Delivery"], region: "MIT campus", note: "", expiresAt: null };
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

export default function RequestsPage({ requests, query, category, sort, currentKerb, currentLocation, loading, error, onSearch, onCategory, onSort, onChooseLocation, onRetry, onPost, onViewQuest, onViewPerson, renderMap }: Props) {
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [preferencesUnavailable, setPreferencesUnavailable] = useState(false);
  const [myAvailability, setMyAvailability] = useState<HelperAvailability>(emptyAvailability);
  const [availableHelpers, setAvailableHelpers] = useState<AvailableHelper[]>([]);
  const [availabilityOpen, setAvailabilityOpen] = useState(false);
  const [availabilitySaving, setAvailabilitySaving] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [availabilityLoaded, setAvailabilityLoaded] = useState(false);
  const [availabilityCategories, setAvailabilityCategories] = useState<string[]>(["Delivery"]);
  const [availabilityRegion, setAvailabilityRegion] = useState("MIT campus");
  const [availabilityNote, setAvailabilityNote] = useState("");
  const [areaIds, setAreaIds] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const resultsScroll = useRef<HTMLDivElement>(null);
  const marketplaceElement = useRef<HTMLElement>(null);
  const resultsPanel = useRef<HTMLElement>(null);
  const sheetPointer = useRef<{ pointerId: number; startY: number; startHeight: number; minHeight: number; maxHeight: number; moved: boolean } | null>(null);
  const ignoreSheetClick = useRef(false);
  const sortBy = sort ?? preferences.preferredQuestSort;
  const mobile = useMobileViewport();
  const mobileMap = mobile;
  const hasFilters = query.trim() || category !== "All";
  const selectArea = useCallback((ids: string[] | null) => {
    setAreaIds(ids);
    if (resultsScroll.current) resultsScroll.current.scrollTop = 0;
  }, []);
  const startSheetDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const rootHeight = marketplaceElement.current?.getBoundingClientRect().height ?? 0;
    const panelHeight = resultsPanel.current?.getBoundingClientRect().height ?? 0;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const minHeight = Math.max(10.5 * rem, Math.min(rootHeight * .36, 19 * rem));
    const minMapHeight = Math.max(11 * rem, Math.min(rootHeight * .34, 16 * rem));
    sheetPointer.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: panelHeight,
      minHeight,
      maxHeight: Math.max(minHeight, rootHeight - minMapHeight),
      moved: false,
    };
    if (resultsPanel.current) resultsPanel.current.style.transition = "none";
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveSheetDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = sheetPointer.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.moved ||= Math.abs(event.clientY - drag.startY) > 8;
    if (drag.moved) {
      event.preventDefault();
      const height = Math.max(drag.minHeight, Math.min(drag.maxHeight, drag.startHeight - (event.clientY - drag.startY)));
      if (resultsPanel.current) resultsPanel.current.style.height = `${height}px`;
    }
  };
  const finishSheetDrag = (event: ReactPointerEvent<HTMLButtonElement>, canceled = false) => {
    const drag = sheetPointer.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    sheetPointer.current = null;
    if (!canceled && drag.moved) {
      const deltaY = event.clientY - drag.startY;
      ignoreSheetClick.current = true;
      window.setTimeout(() => { ignoreSheetClick.current = false; }, 0);
      if (Math.abs(deltaY) >= 36) setExpanded(deltaY < 0);
    }
    if (resultsPanel.current) {
      resultsPanel.current.style.transition = "";
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => { if (resultsPanel.current) resultsPanel.current.style.height = ""; });
      });
    }
  };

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

  const loadAvailability = useCallback(async (signal?: AbortSignal) => {
    try {
      const [mineResponse, helpersResponse] = await Promise.all([
        apiFetch("/api/profile/availability", { signal }),
        apiFetch("/api/helpers/available", { signal }),
      ]);
      if (!mineResponse.ok || !helpersResponse.ok) throw new Error("Couldn’t load helper availability.");
      const [mine, helpers] = await Promise.all([mineResponse.json(), helpersResponse.json()]);
      if (signal?.aborted) return;
      const data = mine.data as HelperAvailability;
      setMyAvailability({ ...emptyAvailability, ...data });
      setAvailabilityCategories(data.categories?.length ? data.categories : ["Delivery"]);
      setAvailabilityRegion(data.region ?? "MIT campus");
      setAvailabilityNote(data.note ?? "");
      setAvailableHelpers(Array.isArray(helpers.data) ? helpers.data : []);
      setAvailabilityError("");
      setAvailabilityLoaded(true);
    } catch (reason) {
      if (!signal?.aborted) {
        setAvailabilityError(reason instanceof Error ? reason.message : "Couldn’t load helper availability.");
        setAvailabilityLoaded(true);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAvailability(controller.signal);
    return () => controller.abort();
  }, [loadAvailability]);

  useEffect(() => {
    if (!myAvailability.active || !myAvailability.expiresAt) return;
    const remaining = new Date(myAvailability.expiresAt).getTime() - Date.now();
    if (remaining <= 0) { void loadAvailability(); return; }
    const timer = window.setTimeout(() => void loadAvailability(), remaining + 50);
    return () => window.clearTimeout(timer);
  }, [myAvailability.active, myAvailability.expiresAt, loadAvailability]);

  async function saveAvailability(active: boolean) {
    setAvailabilitySaving(true);
    setAvailabilityError("");
    try {
      const response = await apiFetch("/api/profile/availability", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(active ? { active, categories: availabilityCategories, region: availabilityRegion, note: availabilityNote } : { active }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Couldn’t update your availability.");
      setMyAvailability({ ...emptyAvailability, ...result.data });
      setAvailabilityOpen(false);
      await loadAvailability();
    } catch (reason) {
      setAvailabilityError(reason instanceof Error ? reason.message : "Couldn’t update your availability.");
    } finally { setAvailabilitySaving(false); }
  }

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

  const areaSelected = areaIds !== null;
  const shownItems = areaSelected
    ? [...items, ...requests.filter(request => request.status === "in_progress" && request.helper === currentKerb)]
      .filter(request => areaIds.includes(String(request.id)))
    : items;
  const map = renderMap(items, { ids: areaIds, onChange: selectArea });
  const search = (value: string) => { selectArea(null); onSearch(value); };
  const chooseCategory = (value: string) => { selectArea(null); onCategory(value); };

  return <><main ref={marketplaceElement} className={`marketplace marketplace--map${mobileMap ? " marketplace--mobile-map" : ""}`} data-sheet-expanded={mobileMap && expanded || undefined}>
    <div className="marketplace-discovery">
      <div className="marketplace-controls">
    <header className="marketplace-intro">
      <div className="marketplace-heading">
        <div>
          <h1>Explore quests on the map</h1>
          <p>Find tasks around MIT.</p>
        </div>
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

    <section ref={resultsPanel} className="marketplace-results" aria-labelledby="marketplace-results-title" aria-busy={loading}>
      <div className="marketplace-results-header">
      {mobileMap && <button type="button" className="marketplace-sheet-toggle" aria-controls="marketplace-results-content" aria-expanded={expanded}
        onClick={() => { if (ignoreSheetClick.current) { ignoreSheetClick.current = false; return; } setExpanded(value => !value); }}
        onPointerDown={startSheetDrag} onPointerMove={moveSheetDrag} onPointerUp={finishSheetDrag} onPointerCancel={event => finishSheetDrag(event, true)}>
        <span className="marketplace-sheet-grip" aria-hidden="true" />
        <span className="marketplace-sheet-toggle-label"><Icon name="chevron" size={16} /><span>{expanded ? "Pull down for map" : "Pull up to expand quests"}</span></span>
      </button>}
      <div className="marketplace-results-bar">
        <h2 id="marketplace-results-title" aria-live="polite"><span className="marketplace-results-label">{areaSelected ? "Quests at this pin" : hasFilters ? "Search results" : "Available quests"}</span>{!loading && !error && <span>{shownItems.length}</span>}</h2>
        {areaSelected ? <button type="button" className="marketplace-area-reset" aria-label="Clear pin selection" onClick={() => selectArea(null)}><Icon name="x" size={16} /> Show all</button> : <div className="marketplace-sort">
          <label htmlFor="quest-sort" className="sr-only">Sort quests</label>
          <select id="quest-sort" value={sortBy} onChange={event => onSort(event.target.value as QuestSort)}>
            {sortOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <Icon name="chevron" size={13} />
        </div>}
      </div>
      </div>
      <div id="marketplace-results-content" ref={resultsScroll} className="marketplace-results-content" tabIndex={0} role="region" aria-label="Quest list">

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
      <section className="helpers-available" aria-labelledby="helpers-available-title">
        <div className="helpers-available-heading">
          <div>
            <h3 id="helpers-available-title">People ready to help</h3>
            <p>{availabilityLoaded ? `${availableHelpers.length} ${availableHelpers.length === 1 ? "student" : "students"} available now` : "Checking who’s available…"}</p>
          </div>
          {!myAvailability.active && !availabilityOpen && <button type="button" className="helpers-availability-action" onClick={() => setAvailabilityOpen(true)}>I can help</button>}
          {myAvailability.active && !availabilityOpen && <span className="helpers-online-badge"><span aria-hidden="true" />You’re available</span>}
        </div>

        {availabilityError && <p className="helpers-availability-error" role="alert">{availabilityError}</p>}

        {availabilityOpen && <div className="helpers-availability-form">
          <div className="helpers-form-topline"><strong>Set your availability</strong><span>Visible to MIT students · turns off after 2 hours</span></div>
          <fieldset>
            <legend>What can you help with?</legend>
            <div className="helpers-category-options">{helperCategories.map(value => <button key={value} type="button" aria-pressed={availabilityCategories.includes(value)} onClick={() => setAvailabilityCategories(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value])}>{value}</button>)}</div>
          </fieldset>
          <label className="helpers-area-select">Campus area<select value={availabilityRegion} onChange={event => setAvailabilityRegion(event.target.value)}>{helperRegions.map(area => <option key={area}>{area}</option>)}</select></label>
          <label className="helpers-note-label">A quick note <span>Optional</span><input maxLength={140} value={availabilityNote} onChange={event => setAvailabilityNote(event.target.value)} placeholder="e.g. Heading toward Kendall, can pick something up" /></label>
          <div className="helpers-form-footer"><span>Your exact location stays private.</span><div className="helpers-form-actions">{myAvailability.active && <button type="button" className="helpers-cancel-action" onClick={() => setAvailabilityOpen(false)}>Cancel</button>}<button type="button" className="helpers-availability-action" disabled={availabilitySaving || !availabilityCategories.length} onClick={() => void saveAvailability(true)}>{availabilitySaving ? "Saving…" : myAvailability.active ? "Save changes" : "Go available"}</button></div></div>
        </div>}

        {myAvailability.active && !availabilityOpen && <div className="helpers-active-summary">
          <span><Icon name="location" size={16} />{myAvailability.region} · {myAvailability.categories.join(", ")}</span>
          {myAvailability.note && <p>{myAvailability.note}</p>}
          <div><button type="button" onClick={() => setAvailabilityOpen(true)}>Edit availability</button><button type="button" disabled={availabilitySaving} onClick={() => void saveAvailability(false)}>{availabilitySaving ? "Updating…" : "Go offline"}</button></div>
        </div>}

        {!availabilityOpen && availableHelpers.length > 0 && <ul className="helpers-available-list">
          {availableHelpers.map(helper => <li key={helper.kerb}><button type="button" className="helpers-person" onClick={() => onViewPerson(helper.kerb)}>
            <Avatar initials={helper.name.split(/\s+/).map(part => part[0]).join("").slice(0, 2).toUpperCase()} imageUrl={helper.pfp} />
            <span className="helpers-person-copy"><strong>{helper.name}</strong><span>{helper.region} · {helper.categories.slice(0, 2).join(", ")}</span>{helper.note && <span className="helpers-person-note">{helper.note}</span>}</span>
            <Icon name="chevron" size={17} />
          </button></li>)}
        </ul>}
        {!availabilityOpen && availabilityLoaded && availableHelpers.length === 0 && <p className="helpers-first-online">Be the first to let campus know you’re ready to help.</p>}
      </section>
      </div>
    </section>
  </main>
  <footer className="marketplace-credit">Made by AppDev@MIT</footer></>;
}
