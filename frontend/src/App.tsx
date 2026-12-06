import { apiFetch } from "./api";
import { useEffect, useRef, useState } from "react";
import useDismissible from "./hooks/useDismissible";
import DropoffPicker, { type SavedAddress } from "./components/DropoffPicker";
import ExploreTasks from "./pages/ExploreTasks";
import ActiveQuest from "./pages/ActiveQuest";
import ProfilePage from "./pages/ProfilePage";
import MyQuestsPage from "./pages/MyQuestsPage";
import SignIn from "./pages/SignIn";
import PostRequestDialog from "./components/PostRequestDialog";
import AdminPage from "./pages/AdminPage";
import UserLookupPage from "./pages/UserLookupPage";
import RequestsPage from "./pages/RequestsPage";
import SettingsPage from "./pages/SettingsPage";
import SupportPage from "./pages/SupportPage";
import LegalPage from "./pages/LegalPage";
import Icon from "./components/Icon";
import Logo from "./components/Logo";
import Avatar from "./components/Avatar";
import ChatPopup from "./components/ChatPopup";
import FeedbackDialog from "./components/FeedbackDialog";
import TermsAcceptanceDialog from "./components/TermsAcceptanceDialog";
// import { mapRequests } from "./data/requests";
import type { Request } from "./data/requests";
import { deliveryFields, type DeliveryFields } from "./data/requests";
import { useAuth } from "./AuthContext";
import { broadcastAuthLogout } from "./authSession";
import { applyStoredAppearance } from "./data/appearance";

type Page = "map" | "requests" | "active" | "profile" | "my-quests" | "admin" | "users" | "wallet" | "settings" | "help" | "faq" | "terms" | "privacy";
type UserSuggestion = { kerb: string; name: string; pfp?: string | null; rating: number | null };
type Coordinates = { lat: number; lng: number } | null;
type NotificationPreferences = { notificationsQuestEnabled: boolean; notificationsMessagesEnabled: boolean; notificationsPaymentsEnabled: boolean; notificationsReviewsEnabled: boolean };
const defaultNotificationPreferences: NotificationPreferences = { notificationsQuestEnabled: true, notificationsMessagesEnabled: true, notificationsPaymentsEnabled: true, notificationsReviewsEnabled: true };
function notificationEnabled(type: string | undefined, preferences: NotificationPreferences) {
  if (type === "message") return preferences.notificationsMessagesEnabled;
  if (type?.startsWith("review_") || type === "review_eligible") return preferences.notificationsReviewsEnabled;
  if (type?.includes("payment") || type === "awaiting_payment" || type === "completed") return preferences.notificationsPaymentsEnabled;
  if (type === "quest_moderation" || type === "delivery" || type?.includes("quest")) return preferences.notificationsQuestEnabled;
  return true;
}
const PAGE_NAMES = new Set<Page>(["map", "requests", "active", "profile", "my-quests", "admin", "users", "wallet", "settings", "help", "faq", "terms", "privacy"]);

function selectedDropoffCoordinates(): Coordinates {
  try {
    const addresses: unknown = JSON.parse(localStorage.getItem("sidequest-saved-dropoffs") ?? "[]");
    const selectedId = localStorage.getItem("sidequest-selected-dropoff");
    if (!Array.isArray(addresses) || !selectedId) return null;
    const address = addresses.find(item => item?.id === selectedId && Number.isFinite(item?.lat) && Number.isFinite(item?.lng));
    return address ? { lat: address.lat, lng: address.lng } : null;
  } catch { return null; }
}

function pageFromLocation(): Page {
  if (/^\/terms\/?$/i.test(window.location.pathname)) return "terms";
  if (/^\/privacy\/?$/i.test(window.location.pathname)) return "privacy";
  if (/^\/quests\/[0-9a-fA-F]{24}\/?$/.test(window.location.pathname)) return "active";
  const requestedPage = new URLSearchParams(window.location.search).get("page");
  return requestedPage && PAGE_NAMES.has(requestedPage as Page) ? requestedPage as Page : "requests";
}

function questIdFromLocation() {
  return window.location.pathname.match(/^\/quests\/([0-9a-fA-F]{24})\/?$/)?.[1] ?? "";
}

function isProtectedAppPath() {
  return /^\/(?:app|quests)(?:\/|$)/.test(window.location.pathname);
}

export default function App() {
  useEffect(() => {
    applyStoredAppearance();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applySystemTheme = () => {
      try {
        if (localStorage.getItem("sidequest-theme-mode") === "system") {
          document.documentElement.dataset.theme = media.matches ? "dark" : "light";
        }
      } catch { /* The current appearance remains applied for this session. */ }
    };
    media.addEventListener("change", applySystemTheme);
    return () => media.removeEventListener("change", applySystemTheme);
  }, []);
  const [page, setPage] = useState<Page>(pageFromLocation);
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const { isLoggedIn, checkingSession, authIssue, termsAcceptanceRequired, setTermsAcceptanceRequired, setIsLoggedIn, setUserName, userName, userKerb } = useAuth();
  const [dropoffOpen, setDropoffOpen] = useState(false);
  const [dropoffAddress, setDropoffAddress] = useState(() => localStorage.getItem("sidequest-default-dropoff") || "Current location");
  const [dropoffCoordinates, setDropoffCoordinates] = useState<Coordinates>(selectedDropoffCoordinates);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [postingRequest, setPostingRequest] = useState(false);
  const [questSubmissionNotice, setQuestSubmissionNotice] = useState("");
  const [requestsVersion, setRequestsVersion] = useState(0);
  const [isAdmin, setIsAdmin] = useState(false);
  const [requests, setRequests] = useState<Request[]>([]);
  const [requestsError, setRequestsError] = useState("");
  const [selectedRequestId, setSelectedRequestId] = useState<string | number>(questIdFromLocation);
  const [routeRequest, setRouteRequest] = useState<Request | null>(null);
  const [routeRequestLoading, setRouteRequestLoading] = useState(false);
  const [questToEditId, setQuestToEditId] = useState("");
  const [query, setQuery] = useState("");
  const [userSearchQuery, setUserSearchQuery] = useState("");
  const [userProfileKerb, setUserProfileKerb] = useState("");
  const [userSearchVersion, setUserSearchVersion] = useState(0);
  const [userSuggestions, setUserSuggestions] = useState<UserSuggestion[]>([]);
  const [userSuggestionsOpen, setUserSuggestionsOpen] = useState(false);
  const [userSuggestionsLoading, setUserSuggestionsLoading] = useState(false);
  const [userSuggestionIndex, setUserSuggestionIndex] = useState(-1);
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatRequestId, setChatRequestId] = useState("");
  const [chatUnread, setChatUnread] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [showAllNotifications, setShowAllNotifications] = useState(false);
  const [notifications, setNotifications] = useState<{ _id: string; type?: string; title: string; message: string; createdAt: string; readAt?: string | null; requestId?: string }[]>([]);
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(defaultNotificationPreferences);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const notificationTriggerRef = useRef<HTMLButtonElement>(null);
  const chatTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useDismissible<HTMLElement>(menuOpen, () => setMenuOpen(false), "global-popover", [menuTriggerRef]);
  const userSearchRef = useDismissible<HTMLFormElement>(userSuggestionsOpen, () => setUserSuggestionsOpen(false), "global-popover");
  const notificationPanelRef = useDismissible<HTMLElement>(notificationOpen, () => setNotificationOpen(false), "global-popover", [notificationTriggerRef]);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 3500);
    try {
      await apiFetch("/api/logout", { method: "DELETE", cache: "no-store", signal: controller.signal });
    } catch {
      // Always complete Cloudflare Access logout, even if location cleanup is unavailable.
    } finally {
      window.clearTimeout(timeout);
    }
    broadcastAuthLogout();
    const returnTo = encodeURIComponent(`${window.location.origin}/`);
    window.location.assign(`${window.location.origin}/cdn-cgi/access/logout?returnTo=${returnTo}`);
  }

  function openHeaderUserProfile(user: UserSuggestion) {
    setUserProfileKerb(user.kerb);
    setUserSearchQuery("");
    setUserSuggestionsOpen(false);
    setUserSuggestionIndex(-1);
    setUserSearchVersion(version => version + 1);
    void apiFetch("/api/users/recent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kerb: user.kerb }) });
    navigate("users");
  }

  async function submitHeaderUserSearch() {
    const search = userSearchQuery.trim();
    if (search.length < 2) return;
    let matches = userSuggestions;
    if (!matches.length || userSuggestionsLoading) {
      try {
        const response = await apiFetch(`/api/users/search?q=${encodeURIComponent(search)}`);
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.msg ?? "Could not search users.");
        matches = result?.data?.users ?? [];
      } catch {
        setUserSuggestionsOpen(false);
        setUserSearchVersion(version => version + 1);
        navigate("users");
        return;
      }
    }
    const normalized = search.toLocaleLowerCase();
    const match = (userSuggestionIndex >= 0 ? matches[userSuggestionIndex] : undefined)
      ?? matches.find(user => user.kerb.toLocaleLowerCase() === normalized || user.name.toLocaleLowerCase() === normalized)
      ?? matches[0];
    if (match) openHeaderUserProfile(match);
    else {
      setUserProfileKerb("");
      setUserSuggestionsOpen(false);
      setUserSearchVersion(version => version + 1);
      navigate("users");
    }
  }
  const selectedRequest = (page === "active" && String(routeRequest?.id) === String(selectedRequestId) ? routeRequest : null)
    ?? requests.find((request) => String(request.id) === String(selectedRequestId))
    ?? (page === "active" ? undefined : requests[0]);
  const activeAcceptedQuestCount = requests.filter(request => request.helper === userKerb
    && ["in_progress", "pending_review", "awaiting_payment", "payment_sent", "disputed"].includes(request.status ?? "open")).length;
  const compactQuestHeader = page === "active" && Boolean(selectedRequest);
  const showMobileNavigation = page !== "active" && !chatOpen;

  useEffect(() => {
    if (checkingSession || isLoggedIn || termsAcceptanceRequired || !isProtectedAppPath()) return;
    window.location.replace("/");
  }, [checkingSession, isLoggedIn, termsAcceptanceRequired]);

  useEffect(() => {
    if (!isLoggedIn) { setIsAdmin(false); return; }
    apiFetch("/api/admin/status").then(response => response.ok ? response.json() : null).then(result => setIsAdmin(Boolean(result?.isAdmin))).catch(() => setIsAdmin(false));
  }, [isLoggedIn]);

  useEffect(() => {
    if (page !== "active" || !selectedRequest) return;
    const persistedStage = selectedRequest.questStage ?? 0;
    setStage(persistedStage >= 2 ? 3 : persistedStage >= 1 ? 2 : 1);
  }, [page, selectedRequest?.id]);

  useEffect(() => {
    const restorePage = () => { setPage(pageFromLocation()); setSelectedRequestId(questIdFromLocation()); };
    window.addEventListener("popstate", restorePage);
    return () => window.removeEventListener("popstate", restorePage);
  }, []);

  useEffect(() => {
    if (!isLoggedIn || page !== "active" || !selectedRequestId) { setRouteRequest(null); setRouteRequestLoading(false); return; }
    const controller = new AbortController();
    setRouteRequestLoading(true);
    let inFlight = false;
    const refresh = () => {
      if (inFlight) return;
      inFlight = true;
      void apiFetch(`/api/quests/${encodeURIComponent(String(selectedRequestId))}`, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (response.status === 404 && !controller.signal.aborted) {
          setRouteRequest(null);
          setRequests(current => current.filter(request => String(request.id) !== String(selectedRequestId)));
        }
        return response.ok ? (await response.json()).data : null;
      })
      .then(raw => {
        if (!raw || controller.signal.aborted) return;
        const cents = Number.isSafeInteger(raw.rewardCents) ? raw.rewardCents : Math.round(Number(raw.pay) * 100);
        setRouteRequest({
          id: raw._id, title: raw.title ?? raw.description, description: raw.description, category: raw.category ?? "Uncategorized",
          reward: (cents / 100).toFixed(2), rewardCents: cents, location: raw.pickup || (raw.lat != null && raw.lng != null ? "Location shown on the map" : "Location not provided"),
          distance: "", posted: raw.createdAt ? new Date(raw.createdAt).toLocaleString() : "Posting time unavailable", lat: raw.lat ?? null, lng: raw.lng ?? null,
          poster: raw.requesterName ?? raw.requester ?? "Unknown user", start: raw.start ?? null, end: raw.end ?? null, pickup: raw.pickup ?? null, dropoff: raw.dropoff ?? null, pickupLocation: raw.pickupLocation ?? null, dropoffLocation: raw.dropoffLocation ?? null,
          requesterRating: raw.requesterRating ?? null,
            createdAt: raw.createdAt ?? null, expiresAt: raw.expiresAt ?? null, expired: Boolean(raw.expired), expirationGraceUntil: raw.expirationGraceUntil ?? null, lastCancellation: raw.lastCancellation ?? null, imageUrl: raw.imageUrl ?? null, imageUrls: Array.isArray(raw.imageUrls) ? raw.imageUrls : raw.imageUrl ? [raw.imageUrl] : [],
          status: raw.status, questStage: raw.questStage, helper: raw.helper ?? null, requester: raw.requester ?? null, acceptedAt: raw.acceptedAt ?? null,
          agreementSnapshot: raw.agreementSnapshot, completionSubmission: raw.completionSubmission, completionReceipt: raw.completionReceipt, requesterApprovedAt: raw.requesterApprovedAt ?? null,
          helperLocation: raw.helperLocation ?? null, locationSharingEnabled: raw.locationSharingEnabled,
          paymentSentAt: raw.paymentSentAt ?? null, paymentConfirmedAt: raw.paymentConfirmedAt ?? null, progressHistory: raw.progressHistory ?? raw.statusHistory ?? [],
          ...deliveryFields(raw),
        });
      })
      .catch(() => {})
      .finally(() => { inFlight = false; if (!controller.signal.aborted) setRouteRequestLoading(false); });
    };
    refresh();
    const timer = window.setInterval(refresh, 8_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [isLoggedIn, page, selectedRequestId, requestsVersion]);

  useEffect(() => {
    const search = userSearchQuery.trim();
    if (search.length < 2) { setUserSuggestions([]); setUserSuggestionsLoading(false); return; }
    const controller = new AbortController();
    setUserSuggestionsLoading(true);
    const timer = window.setTimeout(() => {
      apiFetch(`/api/users/search?q=${encodeURIComponent(search)}`, { signal: controller.signal })
        .then(async response => response.ok ? response.json() : null)
        .then(result => { if (!controller.signal.aborted) { setUserSuggestions(result?.data?.users ?? []); setUserSuggestionsLoading(false); } })
        .catch(() => { if (!controller.signal.aborted) { setUserSuggestions([]); setUserSuggestionsLoading(false); } });
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [userSearchQuery]);

  useEffect(() => {
  if (!isLoggedIn) {
    setRequests([]);
    setRequestsError("");
    return;
  }

  let cancelled = false;

  async function loadRequests() {
    setRequestsError("");

    try {
      const response = await apiFetch("/api/get-all-requests");

      if (!response.ok) {
        throw new Error("Could not load requests");
      }

      const result = await response.json();

      type DatabaseRequest = DeliveryFields & {
        _id: string;
        title?: string;
        description: string;
        category?: string;
        pay: number;
        rewardCents?: number;
        requester: string | null;
        requesterName?: string | null;
        requesterRating?: number | null;
        requesterReviewCount?: number;
        lat?: number;
        lng?: number;
        start?: string;
        end?: string;
        pickup?: string;
        dropoff?: string;
        pickupLocation?: Request["pickupLocation"];
        dropoffLocation?: Request["dropoffLocation"];
        createdAt?: string;
        expiresAt?: string;
        expired?: boolean;
        expirationGraceUntil?: string | null;
        lastCancellation?: Request["lastCancellation"];
        rating?: number;
        imageUrl?: string;
        imageUrls?: string[];
        status?: string | number;
        questStage?: number;
        helper?: string | null;
        acceptedAt?: string;
        agreementSnapshot?: Request["agreementSnapshot"];
        completionSubmission?: Request["completionSubmission"];
        requesterApprovedAt?: string;
        paymentSentAt?: string;
        paymentConfirmedAt?: string;
        progressHistory?: { stage?: string; to?: string; at: string }[];
        statusHistory?: { from?: string | null; to: string; by?: string; at: string }[];
      };

      const legacyStatus: Record<number, Request["status"]> = { 0: "open", 1: "in_progress", 2: "pending_review", 3: "cancelled" };

      const loaded: Request[] = result.data.map(
        (request: DatabaseRequest) => ({
          id: request._id,
          title: request.title ?? request.description,
          description: request.description,
          reward: ((request.rewardCents ?? Math.round(Number(request.pay) * 100)) / 100).toFixed(2),
          rewardCents: request.rewardCents ?? Math.round(Number(request.pay) * 100),
          poster: request.requesterName ?? request.requester ?? "Unknown user",
          requesterRating: request.requesterRating ?? null,
          requesterReviewCount: request.requesterReviewCount ?? 0,
          category: request.category ?? "Uncategorized",
          location: request.pickup || (request.lat != null && request.lng != null
            ? "Location shown on the map" : "Location not provided"),
          posted: request.createdAt ? new Date(request.createdAt).toLocaleString() : "Posting time unavailable",
          distance: "",
          lat: request.lat ?? null,
          lng: request.lng ?? null,
          start: request.start ?? null,
          end: request.end ?? null,
          pickup: request.pickup ?? null,
          dropoff: request.dropoff ?? null,
          pickupLocation: request.pickupLocation ?? null,
          dropoffLocation: request.dropoffLocation ?? null,
          createdAt: request.createdAt ?? null,
          expiresAt: request.expiresAt ?? (request.createdAt ? new Date(new Date(request.createdAt).getTime() + 24 * 60 * 60 * 1000).toISOString() : null),
          expired: request.expired ?? false,
          expirationGraceUntil: request.expirationGraceUntil ?? null,
          lastCancellation: request.lastCancellation ?? null,
          rating: request.rating ?? null,
          imageUrl: request.imageUrl ?? null,
          imageUrls: request.imageUrls ?? (request.imageUrl ? [request.imageUrl] : []),
          status: typeof request.status === "number" ? legacyStatus[request.status] ?? "open" : request.status as Request["status"],
          questStage: request.questStage,
          helper: request.helper ?? null,
          requester: request.requester ?? null,
          acceptedAt: request.acceptedAt ?? null,
          agreementSnapshot: request.agreementSnapshot,
          completionSubmission: request.completionSubmission,
          requesterApprovedAt: request.requesterApprovedAt ?? null,
          paymentSentAt: request.paymentSentAt ?? null,
          paymentConfirmedAt: request.paymentConfirmedAt ?? null,
          progressHistory: request.progressHistory ?? request.statusHistory ?? [],
          ...deliveryFields(request),
        })
      );

      if (!cancelled) setRequests(loaded);
    } catch {
      if (!cancelled) {
        setRequestsError("Could not load requests.");
      }
    }
  }

  loadRequests();

  return () => {
    cancelled = true;
  };
}, [isLoggedIn, page, requestsVersion]);

  useEffect(() => {
    if (!isLoggedIn) { setNotifications([]); return; }
    const controller = new AbortController();
    const load = () => apiFetch("/api/notifications", { signal: controller.signal }).then(response => response.ok ? response.json() : null).then(result => {
      if (result?.data) { setNotifications(result.data); if (result.data.some((item: { type?: string; readAt?: string | null }) => item.type === "message" && !item.readAt)) setChatUnread(true); }
    }).catch(() => {});
    void load();
    const timer = window.setInterval(() => { void load(); }, 12000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [isLoggedIn]);

  useEffect(() => {
    if (!isLoggedIn) { setNotificationPreferences(defaultNotificationPreferences); return; }
    const controller = new AbortController();
    apiFetch("/api/profile/discovery", { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(result => {
        if (controller.signal.aborted || !result?.data) return;
        setNotificationPreferences({ ...defaultNotificationPreferences, ...result.data });
        const appearance = result.data.mapAppearance ?? "match-theme";
        document.documentElement.dataset.mapAppearance = appearance;
        try { localStorage.setItem("sidequest-map-appearance", appearance); } catch { /* The account preference still applies in this session. */ }
      }).catch(() => {});
    return () => controller.abort();
  }, [isLoggedIn]);

  useEffect(() => {
    const updatePreferences = (event: Event) => {
      const detail = (event as CustomEvent<Partial<NotificationPreferences>>).detail;
      if (detail) setNotificationPreferences(current => ({ ...current, ...detail }));
    };
    window.addEventListener("sq-notification-preferences", updatePreferences);
    return () => window.removeEventListener("sq-notification-preferences", updatePreferences);
  }, []);

  function navigate(next: Page) {
    if (next !== "users") setUserProfileKerb("");
    setPage(next);
    if (next === "map") {
      setSelectedRequestId("");
      setRouteRequest(null);
    }
    const url = new URL(window.location.href);
    if (url.pathname.startsWith("/quests/") || /^\/(?:terms|privacy)\/?$/i.test(url.pathname)) url.pathname = "/app";
    if (next === "terms" || next === "privacy") {
      url.pathname = `/${next}`;
      url.searchParams.delete("page");
    } else if (next === "map") url.searchParams.set("page", "map");
    else url.searchParams.set("page", next);
    window.history.pushState({ page: next }, "", `${url.pathname}${url.search}${url.hash}`);
    setMenuOpen(false);
  }

  function navigateQuest(id: string | number) {
    const previousURL = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    setSelectedRequestId(id);
    setRouteRequest(null);
    setPage("active");
    window.history.pushState({ page: "active", previousURL }, "", `/quests/${encodeURIComponent(String(id))}`);
    setMenuOpen(false);
  }

  async function acceptSelectedQuest() {
    if (!selectedRequest) return;
    try {
      const response = await apiFetch("/api/connect-request", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: String(selectedRequest.id) }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) { window.alert(result?.msg ?? "Could not accept this quest."); return; }
      const acceptedAt = result?.data?.acceptedAt ?? new Date().toISOString();
      setRequests(current => current.map(request => String(request.id) === String(selectedRequest.id)
        ? { ...request, status: "in_progress", helper: userKerb, acceptedAt, agreementSnapshot: result?.data?.agreementSnapshot ?? request.agreementSnapshot }
        : request));
      setRouteRequest(current => current && String(current.id) === String(selectedRequest.id)
        ? { ...current, status: "in_progress", helper: userKerb, acceptedAt, agreementSnapshot: result?.data?.agreementSnapshot ?? current.agreementSnapshot }
        : current);
      setRequestsVersion(version => version + 1);
      setStage(1);
    } catch { window.alert("Could not reach SideQuest. Try again."); }
  }

  async function deleteSelectedQuest() {
    if (!selectedRequest || !window.confirm(selectedRequest.status === "expired" || selectedRequest.expired ? "Delete this expired quest?" : "Delete this open quest?")) return;
    try {
      const response = await apiFetch(`/api/requests/${encodeURIComponent(String(selectedRequest.id))}`, { method: "DELETE" });
      const result = await response.json().catch(() => null);
      if (!response.ok) { window.alert(result?.msg ?? "Could not delete this quest."); return; }
      setRequests(current => current.filter(request => String(request.id) !== String(selectedRequest.id)));
      setRequestsVersion(version => version + 1);
      navigate("my-quests");
    } catch { window.alert("Could not reach SideQuest. Try again."); }
  }
  if (checkingSession) {
    return <main className="sign-in"><div className="sign-in-brand"><Logo /></div><p className="sign-in-loading" role="status">Loading SideQuest…</p></main>;
  }
  if (termsAcceptanceRequired) {
    return <TermsAcceptanceDialog
      onAccepted={() => { setTermsAcceptanceRequired(false); setIsLoggedIn(true); }}
      onSignOut={() => { void signOut(); }}
    />;
  }
  if (!isLoggedIn) {
    if (page === "help" || page === "faq") {
      return <SupportPage page={page} onNavigate={navigate} />;
    }
    if (page === "terms" || page === "privacy") {
      return <LegalPage page={page} onNavigate={navigate} />;
    }
    if (isProtectedAppPath()) {
      return <main className="sign-in"><div className="sign-in-brand"><Logo /></div><p className="sign-in-loading" role="status">Returning to the public landing page…</p></main>;
    }
    return <SignIn authIssue={authIssue} />;
  }

  const visibleNotifications = notifications.filter(item => notificationEnabled(item.type, notificationPreferences));

  return (
    <div className={`app-shell min-h-screen bg-[#F7F9F9] text-[#102A3A] ${showMobileNavigation ? "app-shell--mobile-nav" : ""}`}>
      <header className={`relative z-50 h-16 border-b ${compactQuestHeader ? "hidden border-neutral-200 bg-white lg:block" : "border-[#BED8D4] bg-[#F7F9F9]"}`}>
        <div className="flex h-full items-center gap-4 px-4 sm:px-6">
          <button
            ref={menuTriggerRef}
            onClick={() => setMenuOpen(open => !open)}
            className="grid h-10 w-10 place-items-center rounded-md text-[#102A3A] transition hover:bg-[#BED8D4]/35"
            aria-label="Open menu"
          >
            <Icon name="menu" size={21} />
          </button>
          <button type="button" onClick={() => navigate("map")} aria-label="SideQuest map" className="shrink-0 rounded text-[18px] font-black tracking-[-0.8px] text-[#102A3A] hover:text-[#08679e] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2081C3]">sidequest</button>
          {!compactQuestHeader && <nav className="desktop-primary-nav" aria-label="Main navigation">
            {([{ id: "requests", label: "Explore" }, { id: "map", label: "Map" }, { id: "my-quests", label: "My quests" }] as const).map(item => <button key={item.id} type="button" onClick={() => navigate(item.id)} aria-current={page === item.id ? "page" : undefined}>{item.label}</button>)}
          </nav>}
          {!compactQuestHeader && <button onClick={() => setDropoffOpen(true)}
            className="hidden shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2 py-2 text-sm font-semibold text-[#102A3A] hover:bg-[#BED8D4]/30 sm:flex"
            aria-label="Choose drop-off address">
            <Icon name="location" size={19} />
            <span className="max-w-[180px] truncate">{dropoffAddress}</span>
            <Icon name="chevron" size={15} />
          </button>}

          {compactQuestHeader ? <div className="flex-1" /> : <form
            ref={userSearchRef}
            className={`app-global-search relative flex h-10 min-w-0 flex-1 items-center gap-2 border border-[#BED8D4] bg-white px-4 focus-within:border-[#2081C3] ${userSuggestionsOpen && userSearchQuery.trim().length >= 2 ? "rounded-t-full rounded-b-none" : "rounded-full"}`}
            onSubmit={(event) => { event.preventDefault(); void submitHeaderUserSearch(); }}
          >
            <Icon name="search" size={18} />
            <label htmlFor="user-search" className="sr-only">
              Search users
            </label>
            <input
              id="user-search"
              value={userSearchQuery}
              onFocus={() => setUserSuggestionsOpen(true)}
              onChange={(event) => { setUserSearchQuery(event.target.value); setUserSuggestionIndex(-1); setUserSuggestionsOpen(true); }}
              onKeyDown={event => {
                if (event.key === "ArrowDown" && userSuggestions.length) { event.preventDefault(); setUserSuggestionIndex(index => (index + 1) % userSuggestions.length); setUserSuggestionsOpen(true); }
                else if (event.key === "ArrowUp" && userSuggestions.length) { event.preventDefault(); setUserSuggestionIndex(index => index <= 0 ? userSuggestions.length - 1 : index - 1); setUserSuggestionsOpen(true); }
                else if (event.key === "Enter" && userSuggestionsOpen && userSuggestionIndex >= 0 && userSuggestions[userSuggestionIndex]) {
                  event.preventDefault();
                  openHeaderUserProfile(userSuggestions[userSuggestionIndex]);
                } else if (event.key === "Escape") setUserSuggestionsOpen(false);
              }}
              aria-autocomplete="list"
              aria-expanded={userSuggestionsOpen && userSuggestions.length > 0}
              aria-controls="user-search-suggestions"
              placeholder="Search users by name or username"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400"
            />
            {userSuggestionsOpen && userSearchQuery.trim().length >= 2 && <div id="user-search-suggestions" role="listbox" aria-label="Matching user profiles" className="absolute left-[-1px] right-[-1px] top-full z-[100] -mt-px overflow-hidden rounded-b-xl rounded-t-none border border-t-0 border-[#BED8D4] bg-white py-1 shadow-xl">
              {userSuggestions.length ? userSuggestions.map((user, index) => <button key={user.kerb} type="button" role="option" aria-selected={index === userSuggestionIndex} onClick={() => openHeaderUserProfile(user)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[#EAF3F2]">
                <Avatar initials={user.name.slice(0, 1).toUpperCase()} imageUrl={user.pfp} />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold text-[#102A3A]">{user.name}</span><span className="block truncate text-xs text-slate-500">{user.kerb}</span></span>
                {user.rating != null && <span className="shrink-0 text-xs text-slate-500">★ {user.rating.toFixed(1)}</span>}
              </button>) : <p className="px-4 py-3 text-sm text-slate-500">{userSuggestionsLoading ? "Searching profiles…" : "No matching profiles."}</p>}
            </div>}
          </form>}

          <button ref={notificationTriggerRef} onClick={() => { const nextOpen = !notificationOpen; setNotificationOpen(nextOpen); if (nextOpen) setChatOpen(false); }} className="relative grid h-10 w-10 shrink-0 place-items-center rounded-md text-slate-600 transition hover:bg-[#BED8D4]/30" aria-label="Notifications" aria-expanded={notificationOpen}>
            <Icon name="bell" size={19} />
            {visibleNotifications.some(item => !item.readAt) && <span className="absolute right-2 top-2 h-2 w-2 rounded-full border-2 border-[#F7F9F9] bg-[#63D2FF]" />}
          </button>
          <button ref={chatTriggerRef} type="button" aria-label={chatOpen ? "Close chat" : "Open chat"} title="Messages" onClick={() => {
            const nextOpen = !chatOpen;
            setChatOpen(nextOpen);
            if (nextOpen) setNotificationOpen(false);
            setChatRequestId("");
            setChatUnread(false);
            const unreadMessages = notifications.filter(item => item.type === "message" && !item.readAt);
            unreadMessages.forEach(item => { void apiFetch(`/api/notifications/${item._id}/read`, { method: "PATCH" }); });
            if (unreadMessages.length) setNotifications(current => current.map(item => item.type === "message" ? { ...item, readAt: new Date().toISOString() } : item));
          }} className="app-header-messages relative grid h-10 w-10 shrink-0 place-items-center rounded-md text-slate-600 transition hover:bg-[#BED8D4]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#102A3A]">
            <Icon name={chatOpen ? "x" : "chat"} size={20} />
            {chatUnread && <span aria-label="Unread messages" className="absolute right-1 top-1 h-3 w-3 rounded-full border-2 border-[#F7F9F9] bg-red-500" />}
          </button>
          {!compactQuestHeader && (
            <button onClick={() => setPostingRequest(true)} aria-label="Post a quest"
              className="app-header-post flex shrink-0 items-center gap-1.5 rounded-lg bg-[#08679e] px-3 py-2 text-sm font-bold text-white hover:bg-[#075785]"
            >
              <span className="hidden min-[390px]:inline">+ Post a quest</span>
            </button>
          )}
        </div>
      </header>
      {questSubmissionNotice && <p role="status" className="fixed right-4 top-20 z-[90] max-w-sm rounded-lg border border-[#BED8D4] bg-white px-4 py-3 text-sm font-semibold text-[#102A3A] shadow-lg">{questSubmissionNotice}<button type="button" className="ml-3 text-[#08679e] underline" onClick={() => setQuestSubmissionNotice("")}>Dismiss</button></p>}
      {notificationOpen && <section ref={notificationPanelRef} aria-label="Notifications" className="fixed right-4 top-[72px] z-[90] max-h-[min(78vh,620px)] w-[min(420px,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-[#BED8D4] bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between border-b border-[#D8DEDE] pb-4"><h2 className="text-xl font-bold">Notifications</h2><button type="button" onClick={() => { const ids = new Set(visibleNotifications.map(item => item._id)); setNotifications(current => current.map(item => ids.has(item._id) ? { ...item, readAt: item.readAt ?? new Date().toISOString() } : item)); visibleNotifications.filter(item => !item.readAt).forEach(item => { void apiFetch(`/api/notifications/${item._id}/read`, { method: "PATCH" }); }); }} disabled={!visibleNotifications.some(item => !item.readAt)} className="text-sm font-semibold text-[#496A9A] disabled:opacity-50">Mark all as read</button></div>
        {!visibleNotifications.length ? <p className="py-5 text-center text-sm text-slate-500">No updates yet.</p> : <div className="divide-y divide-[#D8DEDE]">{(showAllNotifications ? visibleNotifications : visibleNotifications.slice(0, 3)).map(item => <button key={item._id} type="button" onClick={() => {
          if (!item.readAt) {
            setNotifications(current => current.map(entry => entry._id === item._id ? { ...entry, readAt: new Date().toISOString() } : entry));
            void apiFetch(`/api/notifications/${item._id}/read`, { method: "PATCH" });
          }
          setNotificationOpen(false);
          if (item.requestId) navigateQuest(item.requestId);
        }} className={`block w-full px-1 py-5 text-left ${item.readAt ? "opacity-70" : ""}`}><span className="flex items-start gap-4"><span className="mt-1 text-[#496A9A]"><Icon name={item.type === "payment" ? "wallet" : item.type === "message" ? "chat" : "check"} size={23} /></span><span className="min-w-0 flex-1"><strong className="block text-base">{item.title}</strong><span className="mt-1 block text-sm text-slate-600">{item.message}</span><time className="mt-1 block text-sm text-slate-500">{new Date(item.createdAt).toLocaleString()}</time></span><span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${item.readAt ? "bg-transparent" : "bg-[#496A9A]"}`} /></span></button>)}</div>}
        {visibleNotifications.length > 3 && <button type="button" onClick={() => setShowAllNotifications(value => !value)} className="w-full pt-4 text-center font-bold text-[#496A9A]">{showAllNotifications ? "Show fewer notifications" : "View all notifications"}</button>}
      </section>}
      {dropoffOpen && <DropoffPicker onClose={() => { setDropoffOpen(false); setDropoffAddress(localStorage.getItem("sidequest-default-dropoff") || "Current location"); setDropoffCoordinates(selectedDropoffCoordinates()); }} onSelectAddress={(address: SavedAddress | null) => { setDropoffAddress(address?.address ?? "Current location"); setDropoffCoordinates(address && Number.isFinite(address.lat) && Number.isFinite(address.lng) ? { lat: address.lat!, lng: address.lng! } : null); }} />}
      {feedbackOpen && <FeedbackDialog onClose={() => setFeedbackOpen(false)} />}
      <button
        onClick={() => setMenuOpen(false)}
        className={`fixed inset-0 z-[70] bg-[#102A3A]/25 transition-opacity ${
          menuOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        }`}
        aria-label="Close menu"
        tabIndex={menuOpen ? 0 : -1}
      />
      <aside
        ref={menuRef}
        className={`fixed inset-y-0 left-0 z-[80] w-[300px] max-w-[86vw] border-r border-[#BED8D4] bg-[#F7F9F9] transition-transform duration-200 ${
          menuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        inert={!menuOpen}
      >
        <div className="flex min-h-16 items-center px-5 pt-4">
          <button onClick={() => { setUserProfileKerb(userKerb); setUserSearchQuery(""); navigate("users"); }} className="flex items-center gap-3 text-left">
            <Avatar initials={(userName || "U").slice(0, 1).toUpperCase()} />
            <span className="ml-2"><span className="block font-bold">{userName || "Your profile"}</span><span className="text-xs font-medium text-[#2081C3]">Manage account</span></span>
          </button>
        </div>
        <div className="flex h-[calc(100%-80px)] flex-col overflow-y-auto px-4 pb-[5px] pt-5">
          {[
            { label: "Quests", icon: "location" as const, target: "requests" as const },
            { label: "Map", icon: "map" as const, target: "map" as const },
            { label: "My quests", icon: "bolt" as const, target: "my-quests" as const },
            { label: "Messages", icon: "chat" as const, target: null },
            { label: "Search users", icon: "search" as const, target: "users" as const },
            { label: "Settings", icon: "settings" as const, target: "settings" as const },
            ...(isAdmin ? [{ label: "Admin review", icon: "book" as const, target: "admin" as const }] : []),
          ].map((item) => (
            <button
              key={item.label}
              onClick={() => {
                if (item.label === "Messages") {
                  setMenuOpen(false);
                  setNotificationOpen(false);
                  setChatRequestId("");
                  setChatUnread(false);
                  setChatOpen(true);
                  const unreadMessages = notifications.filter(notification => notification.type === "message" && !notification.readAt);
                  unreadMessages.forEach(notification => { void apiFetch(`/api/notifications/${notification._id}/read`, { method: "PATCH" }); });
                  if (unreadMessages.length) setNotifications(current => current.map(notification => notification.type === "message" ? { ...notification, readAt: new Date().toISOString() } : notification));
                } else if (item.target) navigate(item.target);
              }}
              className={`mt-1 flex w-full items-center gap-3 rounded-md px-3 py-3 text-sm font-semibold transition ${
                page === item.target || (item.target === "settings" && page === "wallet")
                  ? "bg-[#BED8D4]/45 text-[#2081C3]"
                  : "text-slate-600 hover:bg-[#BED8D4]/25"
              }`}
            >
              <Icon name={item.icon} size={19} />
              {item.label}
              <span className="ml-auto"><Icon name="chevron" size={16} /></span>
            </button>
          ))}
          <div className="mt-auto">
            <button type="button" onClick={() => void signOut()} disabled={signingOut} className="mt-1 w-full rounded-md px-3 py-3 text-left text-sm font-semibold text-slate-500 hover:bg-[#BED8D4]/25 disabled:opacity-60">
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
            <div className="flex flex-wrap items-center gap-1 border-t border-[#BED8D4] pt-2">
              <button type="button" onClick={() => navigate("help")} aria-current={page === "help" ? "page" : undefined} className="rounded-md px-3 py-3 text-sm font-semibold text-slate-600 hover:bg-[#BED8D4]/25 hover:underline underline-offset-4 aria-[current=page]:bg-[#BED8D4]/45 aria-[current=page]:text-[#08679e]">Help</button>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <button type="button" onClick={() => navigate("faq")} aria-current={page === "faq" ? "page" : undefined} className="rounded-md px-3 py-3 text-sm font-semibold text-slate-600 hover:bg-[#BED8D4]/25 hover:underline underline-offset-4 aria-[current=page]:bg-[#BED8D4]/45 aria-[current=page]:text-[#08679e]">FAQ</button>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <button onClick={() => { setMenuOpen(false); setFeedbackOpen(true); }} className="rounded-md px-3 py-3 text-sm font-semibold text-slate-500 hover:bg-[#BED8D4]/25 hover:underline underline-offset-4">Feedback</button>
            </div>
          </div>
        </div>
      </aside>
      {showMobileNavigation && <nav className="mobile-bottom-nav" aria-label="Main navigation">
        <button type="button" onClick={() => navigate("requests")} aria-current={page === "requests" ? "page" : undefined}>
          <Icon name="grid" size={21} /><span>Explore</span>
        </button>
        <button type="button" onClick={() => navigate("my-quests")} aria-current={page === "my-quests" ? "page" : undefined}>
          <Icon name="book" size={21} /><span>Quests</span>
        </button>
        <button type="button" className="mobile-post-action" onClick={() => setPostingRequest(true)} aria-label="Post a quest">
          <span><Icon name="plus" size={24} /></span><span>Post</span>
        </button>
        <button type="button" onClick={() => {
          setChatRequestId("");
          setChatUnread(false);
          setNotificationOpen(false);
          setChatOpen(true);
          const unreadMessages = notifications.filter(item => item.type === "message" && !item.readAt);
          unreadMessages.forEach(item => { void apiFetch(`/api/notifications/${item._id}/read`, { method: "PATCH" }); });
          if (unreadMessages.length) setNotifications(current => current.map(item => item.type === "message" ? { ...item, readAt: new Date().toISOString() } : item));
        }} aria-current={chatOpen ? "page" : undefined}>
          <span className="mobile-nav-icon"><Icon name="chat" size={21} />{chatUnread && <i aria-label="Unread messages" />}</span><span>Chat</span>
        </button>
        <button type="button" onClick={() => { setUserProfileKerb(userKerb); setUserSearchQuery(""); navigate("users"); }} aria-current={page === "users" && userProfileKerb === userKerb ? "page" : undefined}>
          <Icon name="user" size={21} /><span>Profile</span>
        </button>
      </nav>}
        <PostRequestDialog open={postingRequest} onClose={() => setPostingRequest(false)} onPosted={(message, questId) => {
          setPostingRequest(false);
          setQuestSubmissionNotice(message);
          window.setTimeout(() => setQuestSubmissionNotice(""), 7000);
          setQuery("");
          setRequestsVersion((version) => version + 1);
            if (questId != null) navigateQuest(questId);
        }} />
      {page === "map" && (
  <>
    {requestsError && <p role="alert">{requestsError}</p>}

    <ExploreTasks
      requests={requests}
      query={query}
      currentKerb={userKerb}
      selectedRequestId={selectedRequestId}
      setSelectedRequestId={setSelectedRequestId}
      onViewQuest={navigateQuest}
    />
  </>
)}

{page === "requests" && <RequestsPage requests={requests} query={query} currentLocation={dropoffCoordinates} onViewQuest={navigateQuest} />}

{(page === "wallet" || page === "settings") && <SettingsPage key={page} initialTab={page === "wallet" ? "payment" : undefined} onSignOut={() => void signOut()} />}
{(page === "help" || page === "faq") && <SupportPage page={page} onNavigate={navigate} onFeedback={() => setFeedbackOpen(true)} />}
{(page === "terms" || page === "privacy") && <LegalPage page={page} onNavigate={navigate} />}

        {page === "active" && !selectedRequest && <main role={routeRequestLoading ? "status" : "alert"} className="mx-auto max-w-4xl px-5 py-16 text-center text-slate-600">{routeRequestLoading ? "Loading quest details…" : "Quest not found or no longer available."}</main>}
{page === "active" && selectedRequest && (
  <ActiveQuest
    selectedRequest={selectedRequest}
    stage={stage}
    setStage={setStage}
    currentKerb={userKerb}
    activeAcceptedQuestCount={activeAcceptedQuestCount}
    onBack={() => { if (window.history.state?.previousURL) window.history.back(); else navigate("map"); }}
    onAccept={() => { void acceptSelectedQuest(); }}
    onEdit={() => { setQuestToEditId(String(selectedRequest.id)); navigate("my-quests"); }}
    onDelete={() => { void deleteSelectedQuest(); }}
    onViewUser={kerb => { setUserSearchQuery(kerb); setUserProfileKerb(kerb); navigate("users"); }}
    onMessage={() => { setNotificationOpen(false); setChatRequestId(String(selectedRequest.id)); setChatOpen(true); }}
    onComplete={() => { setRequestsVersion(version => version + 1); }}
    onQuestUpdate={quest => {
      const id = String(quest.id ?? selectedRequest.id);
      setRequests(current => current.map(item => String(item.id) === id ? { ...item, ...quest } : item));
      setRouteRequest(current => current && String(current.id) === id ? { ...current, ...quest } : current);
    }}
    onCancelled={(status, cancellation) => {
      if (status === "open") {
        setRequests(current => current.map(request => String(request.id) === String(selectedRequest.id)
          ? { ...request, status: "open", helper: null, acceptedAt: null, agreementSnapshot: undefined, questStage: undefined, helperLocation: null, lastCancellation: cancellation ?? request.lastCancellation, expired: false }
          : request));
      }
      setRequestsVersion(version => version + 1);
      navigate("map");
    }}
  />
)}

{page === "my-quests" && <MyQuestsPage refreshKey={requestsVersion} editQuestId={questToEditId} onEditOpened={() => setQuestToEditId("")} onPostQuest={() => setPostingRequest(true)} onChanged={() => setRequestsVersion(version => version + 1)} onViewQuest={navigateQuest} />}
{page === "profile" && <ProfilePage />}
      {page === "admin" && isAdmin && <AdminPage />}
{page === "users" && <UserLookupPage key={`${userSearchVersion}-${userProfileKerb}`} initialQuery={userSearchQuery} searchVersion={userSearchVersion} initialProfileKerb={userProfileKerb} currentKerb={userKerb} onNameChange={setUserName} />}
      <ChatPopup request={requests.find(request => String(request.id) === chatRequestId) ?? (String(routeRequest?.id) === chatRequestId ? routeRequest ?? undefined : undefined)} currentKerb={userKerb} open={chatOpen} onClose={() => setChatOpen(false)} onUnreadChange={setChatUnread} triggerRef={chatTriggerRef} />

    </div>
  );
}
