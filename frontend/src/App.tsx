import { apiFetch } from "./api";
import { useEffect, useMemo, useRef, useState } from "react";
import useDismissible from "./hooks/useDismissible";
import DropoffPicker, { type SavedAddress } from "./components/DropoffPicker";
import type { GeocodedAddress } from "./components/AddressLookup";
import ExploreTasks from "./pages/ExploreTasks";
import ActiveQuest from "./pages/ActiveQuest";
import ProfilePage from "./pages/ProfilePage";
import MyQuestsPage from "./pages/MyQuestsPage";
import SignIn from "./pages/SignIn";
import PostRequestDialog from "./components/PostRequestDialog";
import AdminPage from "./pages/AdminPage";
import UserLookupPage from "./pages/UserLookupPage";
import RequestsPage, { type QuestSort } from "./pages/RequestsPage";
import SettingsPage from "./pages/SettingsPage";
import SupportPage from "./pages/SupportPage";
import LegalPage from "./pages/LegalPage";
import Icon from "./components/Icon";
import Logo from "./components/Logo";
import Avatar from "./components/Avatar";
import ChatPopup from "./components/ChatPopup";
import FeedbackDialog from "./components/FeedbackDialog";
import TermsAcceptanceDialog from "./components/TermsAcceptanceDialog";
import AccountSuspensionPage from "./pages/AccountSuspensionPage";
// import { mapRequests } from "./data/requests";
import type { Request } from "./data/requests";
import { deliveryFields, type DeliveryFields } from "./data/requests";
import { useAuth } from "./AuthContext";
import { broadcastAuthLogout } from "./authSession";
import { applyStoredAppearance } from "./data/appearance";

type Page = "map" | "active" | "profile" | "my-quests" | "admin" | "users" | "wallet" | "settings" | "help" | "faq" | "terms" | "privacy";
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
const PAGE_NAMES = new Set<Page>(["map", "active", "profile", "my-quests", "admin", "users", "wallet", "settings", "help", "faq", "terms", "privacy"]);

function selectedDropoffCoordinates(): Coordinates {
  try {
    const addresses: unknown = JSON.parse(localStorage.getItem("sidequest-saved-dropoffs") ?? "[]");
    const selectedId = localStorage.getItem("sidequest-selected-dropoff");
    if (Array.isArray(addresses) && selectedId) {
      const address = addresses.find(item => item?.id === selectedId && Number.isFinite(item?.lat) && Number.isFinite(item?.lng));
      if (address) return { lat: address.lat, lng: address.lng };
    }
    const temporary: unknown = JSON.parse(localStorage.getItem("sidequest-dropoff-coordinates") ?? "null");
    const point = temporary as { lat?: number; lng?: number } | null;
    return point && Number.isFinite(point.lat) && Number.isFinite(point.lng)
      ? { lat: point.lat!, lng: point.lng! }
      : null;
  } catch { return null; }
}

function pageFromLocation(): Page {
  if (/^\/terms\/?$/i.test(window.location.pathname)) return "terms";
  if (/^\/privacy\/?$/i.test(window.location.pathname)) return "privacy";
  if (/^\/quests\/[0-9a-fA-F]{24}\/?$/.test(window.location.pathname)) return "active";
  const requestedPage = new URLSearchParams(window.location.search).get("page");
  if (requestedPage === "requests") return "map";
  if (requestedPage && PAGE_NAMES.has(requestedPage as Page)) return requestedPage as Page;
  return "map";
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
  const { isLoggedIn, checkingSession, accountSuspended, authIssue, termsAcceptanceRequired, setTermsAcceptanceRequired, setIsLoggedIn, setUserName, userName, userKerb } = useAuth();
  const [locationPurpose, setLocationPurpose] = useState<"saved" | "nearby" | null>(null);
  const [dropoffAddress, setDropoffAddress] = useState(() => localStorage.getItem("sidequest-default-dropoff") || "Current location");
  const [dropoffCoordinates, setDropoffCoordinates] = useState<Coordinates>(selectedDropoffCoordinates);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [postingRequest, setPostingRequest] = useState(false);
  const [mapPostLocation, setMapPostLocation] = useState<GeocodedAddress | null>(null);
  const [questSubmissionNotice, setQuestSubmissionNotice] = useState("");
  const [requestsVersion, setRequestsVersion] = useState(0);
  const [isAdmin, setIsAdmin] = useState(false);
  const [requests, setRequests] = useState<Request[]>([]);
  const [requestsError, setRequestsError] = useState("");
  const [requestsLoading, setRequestsLoading] = useState(true);
  const [selectedRequestId, setSelectedRequestId] = useState<string | number>(questIdFromLocation);
  const [routeRequest, setRouteRequest] = useState<Request | null>(null);
  const [routeRequestLoading, setRouteRequestLoading] = useState(() => Boolean(questIdFromLocation()));
  const [routeRequestError, setRouteRequestError] = useState("");
  const [questToEditId, setQuestToEditId] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [questSort, setQuestSort] = useState<QuestSort | null>(null);
  const [userProfileKerb, setUserProfileKerb] = useState(() => new URLSearchParams(window.location.search).get("person") ?? "");
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatEntry, setChatEntry] = useState({ questId: "" });
  const [chatUnread, setChatUnread] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [showAllNotifications, setShowAllNotifications] = useState(false);
  const [notifications, setNotifications] = useState<{ _id: string; type?: string; title: string; message: string; createdAt: string; readAt?: string | null; requestId?: string }[]>([]);
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(defaultNotificationPreferences);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const notificationTriggerRef = useRef<HTMLButtonElement>(null);
  const chatTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileChatTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileNavRef = useRef<HTMLElement>(null);
  const menuRef = useDismissible<HTMLElement>(menuOpen, () => setMenuOpen(false), "global-popover", [menuTriggerRef]);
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

  const selectedRequest = (page === "active" && String(routeRequest?.id) === String(selectedRequestId) ? routeRequest : null)
    ?? requests.find((request) => String(request.id) === String(selectedRequestId))
    ?? (page === "active" ? undefined : requests[0]);
  const activeAcceptedQuestCount = requests.filter(request => request.helper === userKerb
    && ["in_progress", "pending_review", "awaiting_payment", "payment_sent", "disputed"].includes(request.status ?? "open")).length;
  const compactQuestHeader = page === "active" && Boolean(selectedRequest);
  const showMobileNavigation = page !== "active" || chatOpen;
  const activeMapQuests = useMemo(() => requests.filter(request => request.status === "in_progress"
    && request.helper === userKerb && (category === "All" || request.category === category)), [requests, userKerb, category]);

  useEffect(() => {
    if (checkingSession || isLoggedIn || accountSuspended || termsAcceptanceRequired || !isProtectedAppPath()) return;
    window.location.replace("/");
  }, [checkingSession, isLoggedIn, accountSuspended, termsAcceptanceRequired]);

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
    const restorePage = () => {
      setPage(pageFromLocation());
      setSelectedRequestId(questIdFromLocation());
      setUserProfileKerb(new URLSearchParams(window.location.search).get("person") ?? "");
    };
    window.addEventListener("popstate", restorePage);
    return () => window.removeEventListener("popstate", restorePage);
  }, []);

  useEffect(() => {
    if (!isLoggedIn || page !== "active" || !selectedRequestId) { setRouteRequest(null); setRouteRequestLoading(false); return; }
    const controller = new AbortController();
    setRouteRequestLoading(true);
    setRouteRequestError("");
    let inFlight = false;
    const refresh = () => {
      if (inFlight) return;
      inFlight = true;
      void apiFetch(`/api/quests/${encodeURIComponent(String(selectedRequestId))}`, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (response.status === 404 && !controller.signal.aborted) {
          setRouteRequest(null);
          setRequests(current => current.filter(request => String(request.id) !== String(selectedRequestId)));
          setRouteRequestError("");
          return null;
        }
        if (!response.ok) throw new Error("We couldn’t load this quest. Try again in a moment.");
        return (await response.json()).data;
      })
      .then(raw => {
        if (!raw || controller.signal.aborted) return;
        setRouteRequestError("");
        const cents = Number.isSafeInteger(raw.rewardCents) ? raw.rewardCents : Math.round(Number(raw.pay) * 100);
        setRouteRequest({
          id: raw._id, title: raw.title ?? raw.description, description: raw.description, category: raw.category ?? "Uncategorized",
          reward: (cents / 100).toFixed(2), rewardCents: cents, location: raw.pickup || (raw.lat != null && raw.lng != null ? "Location shown on the map" : "Location not provided"),
          distance: "", posted: raw.createdAt ? new Date(raw.createdAt).toLocaleString() : "Posting time unavailable", lat: raw.lat ?? null, lng: raw.lng ?? null,
          poster: raw.requesterName ?? raw.requester ?? "Unknown user", start: raw.start ?? null, end: raw.end ?? null, pickup: raw.pickup ?? null, dropoff: raw.dropoff ?? null, pickupLocation: raw.pickupLocation ?? null, dropoffLocation: raw.dropoffLocation ?? null,
          requesterRating: raw.requesterRating ?? null,
          requesterReviewCount: raw.requesterReviewCount ?? 0,
          paymentMethod: raw.paymentMethod ?? null,
            createdAt: raw.createdAt ?? null, expiresAt: raw.expiresAt ?? null, expired: Boolean(raw.expired), expirationGraceUntil: raw.expirationGraceUntil ?? null, lastCancellation: raw.lastCancellation ?? null, imageUrl: raw.imageUrl ?? null, imageUrls: Array.isArray(raw.imageUrls) ? raw.imageUrls : raw.imageUrl ? [raw.imageUrl] : [],
          status: raw.status, questStage: raw.questStage, helper: raw.helper ?? null, requester: raw.requester ?? null, acceptedAt: raw.acceptedAt ?? null,
          agreementSnapshot: raw.agreementSnapshot, completionSubmission: raw.completionSubmission, completionReceipt: raw.completionReceipt, requesterApprovedAt: raw.requesterApprovedAt ?? null,
          helperLocation: raw.helperLocation ?? null, locationSharingEnabled: raw.locationSharingEnabled,
          paymentSentAt: raw.paymentSentAt ?? null, paymentConfirmedAt: raw.paymentConfirmedAt ?? null, progressHistory: raw.progressHistory ?? raw.statusHistory ?? [],
          ...deliveryFields(raw),
        });
      })
      .catch(() => { if (!controller.signal.aborted) setRouteRequestError("We couldn’t load this quest. Try again in a moment."); })
      .finally(() => { inFlight = false; if (!controller.signal.aborted) setRouteRequestLoading(false); });
    };
    refresh();
    const timer = window.setInterval(refresh, 8_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [isLoggedIn, page, selectedRequestId, requestsVersion]);

  useEffect(() => {
  if (!isLoggedIn) {
    setRequests([]);
    setRequestsError("");
    setRequestsLoading(true);
    return;
  }

  let cancelled = false;

  const controller = new AbortController();
  async function loadRequests() {
    setRequestsError("");
    setRequestsLoading(true);

    try {
      const response = await apiFetch("/api/get-all-requests", { signal: controller.signal });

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
        paymentMethod?: string | null;
        imageUrl?: string;
        imageUrls?: string[];
        status?: string | number;
        questStage?: number;
        helper?: string | null;
        acceptedAt?: string;
        agreementSnapshot?: Request["agreementSnapshot"];
        completionSubmission?: Request["completionSubmission"];
        completionReceipt?: Request["completionReceipt"];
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
          paymentMethod: request.paymentMethod ?? null,
          imageUrl: request.imageUrl ?? null,
          imageUrls: request.imageUrls ?? (request.imageUrl ? [request.imageUrl] : []),
          status: typeof request.status === "number" ? legacyStatus[request.status] ?? "open" : request.status as Request["status"],
          questStage: request.questStage,
          helper: request.helper ?? null,
          requester: request.requester ?? null,
          acceptedAt: request.acceptedAt ?? null,
          agreementSnapshot: request.agreementSnapshot,
          completionSubmission: request.completionSubmission,
          completionReceipt: request.completionReceipt,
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
    } finally {
      if (!cancelled) setRequestsLoading(false);
    }
  }

  loadRequests();

  return () => {
    cancelled = true;
    controller.abort();
  };
}, [isLoggedIn, requestsVersion]);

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

  function navigate(next: Page, person = "") {
    setChatOpen(false);
    setUserProfileKerb(next === "users" ? person : "");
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
    if (next === "users" && person) url.searchParams.set("person", person);
    else url.searchParams.delete("person");
    window.history.pushState({ page: next }, "", `${url.pathname}${url.search}`);
    setMenuOpen(false);
    window.scrollTo(0, 0);
  }

  function navigateQuest(id: string | number) {
    setChatOpen(false);
    const previousURL = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    setSelectedRequestId(id);
    setRouteRequest(null);
    setRouteRequestLoading(true);
    setRouteRequestError("");
    setPage("active");
    window.history.pushState({ page: "active", previousURL }, "", `/quests/${encodeURIComponent(String(id))}`);
    setMenuOpen(false);
    window.scrollTo(0, 0);
  }

  async function acceptSelectedQuest() {
    if (!selectedRequest) throw new Error("This quest is no longer available.");
    const id = String(selectedRequest.id);
    const response = await apiFetch("/api/connect-request", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ _id: id }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.data) {
      throw new Error(result?.msg ?? "We couldn’t accept this quest. Try again or return to Explore.");
    }
    const updated: Partial<Request> = {
      status: "in_progress",
      helper: userKerb,
      acceptedAt: result.data.acceptedAt ?? new Date().toISOString(),
      agreementSnapshot: result.data.agreementSnapshot ?? selectedRequest.agreementSnapshot,
    };
    setRequests(current => current.map(request => String(request.id) === id ? { ...request, ...updated } : request));
    setRouteRequest(current => current && String(current.id) === id ? { ...current, ...updated } : current);
    setRequestsVersion(version => version + 1);
    setStage(1);
  }

  function openMessages(questId = "") {
    setMenuOpen(false);
    setNotificationOpen(false);
    setChatEntry({ questId });
    setChatOpen(true);
    setChatUnread(false);
    const unread = notifications.filter(item => item.type === "message" && !item.readAt && (!questId || item.requestId === questId));
    if (!unread.length) return;
    const ids = new Set(unread.map(item => item._id));
    unread.forEach(item => { void apiFetch(`/api/notifications/${item._id}/read`, { method: "PATCH" }); });
    setNotifications(current => current.map(item => ids.has(item._id) ? { ...item, readAt: new Date().toISOString() } : item));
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
    } catch { window.alert("Could not reach Busy Beaver. Try again."); }
  }
  if (checkingSession) {
    return <main className="sign-in"><div className="sign-in-brand"><Logo /></div><p className="sign-in-loading" role="status" aria-live="polite">Signing in…</p></main>;
  }
  if (!isLoggedIn && import.meta.env.DEV && new URLSearchParams(window.location.search).get("page") === "suspended-preview") {
    return <AccountSuspensionPage onSignOut={() => { window.location.assign("/"); }} />;
  }
  if (accountSuspended) {
    if (page === "terms" || page === "privacy") return <LegalPage page={page} />;
    return <AccountSuspensionPage onSignOut={() => { void signOut(); }} signingOut={signingOut} />;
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
  const unreadMessages = chatUnread || visibleNotifications.some(item => item.type === "message" && !item.readAt);

  return (
    <div className={`app-shell min-h-screen bg-[#F7F9F9] text-[#102A3A] ${showMobileNavigation ? "app-shell--mobile-nav" : ""}`}>
      <header className={`product-header ${compactQuestHeader ? "product-header--compact" : ""}`}>
        <div className="product-header-inner">
          <button type="button" onClick={() => navigate("map")} aria-label="Busy Beaver home" className="product-wordmark">
            <Logo decorative />
          </button>
          <nav className="product-desktop-nav" aria-label="Main navigation">
            <button type="button" onClick={() => navigate("map")} aria-current={page === "map" ? "page" : undefined}>Explore</button>
            <button type="button" onClick={() => navigate("my-quests")} aria-current={page === "my-quests" ? "page" : undefined}>Activity</button>
            <button type="button" onClick={() => navigate("users")} aria-current={page === "users" && userProfileKerb !== userKerb ? "page" : undefined}>People</button>
          </nav>
          <div className="product-header-actions">
            <button ref={notificationTriggerRef} type="button" className="product-icon-button" onClick={() => { setNotificationOpen(!notificationOpen); if (!notificationOpen) setChatOpen(false); }} aria-label={visibleNotifications.some(item => !item.readAt) ? "Notifications, unread updates" : "Notifications"} aria-expanded={notificationOpen}>
              <Icon name="bell" size={21} />
              {visibleNotifications.some(item => !item.readAt) && <span className="product-unread" />}
            </button>
            <button ref={chatTriggerRef} type="button" className="product-icon-button app-header-messages" aria-label={chatOpen ? "Close messages" : unreadMessages ? "Messages, unread messages" : "Messages"} onClick={() => chatOpen ? setChatOpen(false) : openMessages()}>
              <Icon name="chat" size={21} />
              {unreadMessages && <span className="product-unread" />}
            </button>
            <button type="button" className="sq-button app-header-post" onClick={() => setPostingRequest(true)}><Icon name="plus" size={19} />Post a quest</button>
            <button type="button" className="product-icon-button product-profile" aria-label="Profile" onClick={() => navigate("users", userKerb)}><Icon name="user" size={21} /></button>
            <button ref={menuTriggerRef} type="button" className="product-icon-button product-account" onClick={() => setMenuOpen(open => !open)} aria-expanded={menuOpen} aria-label="Open menu">
              <Icon name="menu" size={22} />
            </button>
          </div>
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
          if (item.requestId && item.type === "message") openMessages(item.requestId);
          else if (item.requestId) navigateQuest(item.requestId);
        }} className={`block w-full px-1 py-5 text-left ${item.readAt ? "opacity-70" : ""}`}><span className="flex items-start gap-4"><span className="mt-1 text-[#496A9A]"><Icon name={item.type === "payment" ? "wallet" : item.type === "message" ? "chat" : "check"} size={23} /></span><span className="min-w-0 flex-1"><strong className="block text-base">{item.title}</strong><span className="mt-1 block text-sm text-slate-600">{item.message}</span><time className="mt-1 block text-sm text-slate-500">{new Date(item.createdAt).toLocaleString()}</time></span><span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${item.readAt ? "bg-transparent" : "bg-[#496A9A]"}`} /></span></button>)}</div>}
        {visibleNotifications.length > 3 && <button type="button" onClick={() => setShowAllNotifications(value => !value)} className="w-full pt-4 text-center font-bold text-[#496A9A]">{showAllNotifications ? "Show fewer notifications" : "View all notifications"}</button>}
      </section>}
      {locationPurpose && <DropoffPicker purpose={locationPurpose} onClose={() => { setLocationPurpose(null); setDropoffAddress(localStorage.getItem("sidequest-default-dropoff") || "Current location"); setDropoffCoordinates(selectedDropoffCoordinates()); }} onSelectAddress={(address: SavedAddress | null) => { setDropoffAddress(address?.address ?? "Current location"); setDropoffCoordinates(address && Number.isFinite(address.lat) && Number.isFinite(address.lng) ? { lat: address.lat!, lng: address.lng! } : null); }} />}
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
          <button onClick={() => navigate("users", userKerb)} className="flex items-center gap-3 text-left">
            <Avatar initials={(userName || "U").slice(0, 1).toUpperCase()} />
            <span className="ml-2"><span className="block font-bold">{userName || "Your profile"}</span><span className="text-xs font-medium text-[#2081C3]">Manage account</span></span>
          </button>
        </div>
        <div className="flex h-[calc(100%-80px)] flex-col overflow-y-auto px-4 pb-[5px] pt-5">
          {[
            { label: "Explore", icon: "map" as const, target: "map" as const },
            { label: "Activity", icon: "history" as const, target: "my-quests" as const },
            { label: "Messages", icon: "chat" as const, target: null },
            { label: "People", icon: "user" as const, target: "users" as const },
            { label: "Settings", icon: "settings" as const, target: "settings" as const },
            ...(isAdmin ? [{ label: "Admin review", icon: "book" as const, target: "admin" as const }] : []),
          ].map((item) => (
            <button
              key={item.label}
              onClick={() => {
                if (item.target) navigate(item.target);
                else openMessages();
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
          <button type="button" onClick={() => { setMenuOpen(false); setLocationPurpose("saved"); }} className="mt-1 flex min-h-11 items-center gap-3 rounded-md px-3 py-3 text-left text-sm font-semibold hover:bg-[var(--sq-surface-soft)]">
            <Icon name="location" size={19} /><span className="min-w-0"><span className="block">Saved locations</span><span className="block truncate text-xs text-[var(--sq-text-muted)]">{dropoffAddress}</span></span>
          </button>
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
        <PostRequestDialog open={postingRequest} initialPickup={mapPostLocation} onClose={() => { setPostingRequest(false); setMapPostLocation(null); }} onPosted={(message, questId) => {
          setPostingRequest(false);
          setMapPostLocation(null);
          setQuestSubmissionNotice(message);
          window.setTimeout(() => setQuestSubmissionNotice(""), 7000);
          setRequestsVersion((version) => version + 1);
            if (questId != null) navigateQuest(questId);
        }} />
      {page === "map" && <RequestsPage
        requests={requests}
        query={query}
        category={category}
        sort={questSort}
        currentKerb={userKerb}
        currentLocation={dropoffCoordinates}
        loading={requestsLoading}
        error={requestsError}
        onSearch={setQuery}
        onCategory={setCategory}
        onSort={setQuestSort}
        onChooseLocation={() => setLocationPurpose("nearby")}
        onRetry={() => setRequestsVersion(version => version + 1)}
        onPost={() => setPostingRequest(true)}
        onViewQuest={navigateQuest}
        onViewPerson={kerb => navigate("users", kerb)}
        renderMap={(quests, selection) => <ExploreTasks
          requests={quests}
          activeRequests={activeMapQuests}
          query={query}
          currentKerb={userKerb}
          selection={selection}
          onPostAtLocation={location => { setMapPostLocation(location); setPostingRequest(true); }}
        />}
      />}

{(page === "wallet" || page === "settings") && <SettingsPage key={page} initialTab={page === "wallet" ? "payment" : undefined} onSignOut={() => void signOut()} />}
{(page === "help" || page === "faq") && <SupportPage page={page} onNavigate={navigate} onFeedback={() => setFeedbackOpen(true)} />}
{(page === "terms" || page === "privacy") && <LegalPage page={page} onNavigate={navigate} />}

        {page === "active" && !selectedRequest && <main className="mx-auto grid max-w-lg justify-items-center gap-4 px-5 py-16 text-center text-[var(--sq-text-muted)]">
          {routeRequestLoading ? <p role="status">Loading quest details…</p> : <><p role="alert">{routeRequestError || "This quest is no longer available."}</p>
            <div className="flex flex-wrap justify-center gap-2"><button type="button" className="sq-button sq-button--secondary" onClick={() => navigate("map")}>Back to Explore</button>{routeRequestError && <button type="button" className="sq-button" onClick={() => setRequestsVersion(version => version + 1)}>Try again</button>}</div>
          </>}
        </main>}
{page === "active" && selectedRequest && (
  <ActiveQuest
    key={String(selectedRequest.id)}
    selectedRequest={selectedRequest}
    stage={stage}
    setStage={setStage}
    currentKerb={userKerb}
    activeAcceptedQuestCount={activeAcceptedQuestCount}
    onBack={() => { if (window.history.state?.previousURL) window.history.back(); else navigate("map"); }}
    onAccept={acceptSelectedQuest}
    onViewActivity={() => navigate("my-quests")}
    onEdit={() => { setQuestToEditId(String(selectedRequest.id)); navigate("my-quests"); }}
    onDelete={() => { void deleteSelectedQuest(); }}
    onViewUser={kerb => navigate("users", kerb)}
    onMessage={() => openMessages(String(selectedRequest.id))}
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
      navigate("my-quests");
    }}
  />
)}

{page === "my-quests" && <MyQuestsPage refreshKey={requestsVersion} editQuestId={questToEditId} onEditOpened={() => setQuestToEditId("")} onPostQuest={() => setPostingRequest(true)} onChanged={() => setRequestsVersion(version => version + 1)} onViewQuest={navigateQuest} />}
{page === "profile" && <ProfilePage />}
      {page === "admin" && isAdmin && <AdminPage />}
      {page === "users" && <UserLookupPage key={userProfileKerb} initialQuery="" searchVersion={0} initialProfileKerb={userProfileKerb} currentKerb={userKerb} onNameChange={setUserName} onBackToPeople={() => navigate("users")} />}
      <ChatPopup entry={chatEntry} request={page === "active" && selectedRequest && String(selectedRequest.id) === chatEntry.questId ? selectedRequest : undefined} currentKerb={userKerb} open={chatOpen} onClose={() => setChatOpen(false)} onUnreadChange={setChatUnread} triggerRef={chatTriggerRef} mobileTriggerRef={mobileChatTriggerRef} mobileNavRef={mobileNavRef} />
      {showMobileNavigation && <nav ref={mobileNavRef} className="mobile-bottom-nav" aria-label="Main navigation">
        <button type="button" onClick={() => navigate("map")} aria-current={!chatOpen && page === "map" ? "page" : undefined}>
          <Icon name="grid" size={21} /><span>Explore</span>
        </button>
        <button type="button" onClick={() => navigate("my-quests")} aria-current={!chatOpen && page === "my-quests" ? "page" : undefined}>
          <Icon name="history" size={21} /><span>Activity</span>
        </button>
        <button type="button" className="mobile-post-action" onClick={() => { setChatOpen(false); setPostingRequest(true); }} aria-label="Post a quest">
          <span><Icon name="plus" size={24} /></span><span>Post</span>
        </button>
        <button ref={mobileChatTriggerRef} type="button" onClick={() => openMessages()} aria-current={chatOpen ? "page" : undefined}>
          <span className="mobile-nav-icon"><Icon name="chat" size={21} />{unreadMessages && <i aria-label="Unread messages" />}</span><span>Messages</span>
        </button>
        <button type="button" onClick={() => navigate("users", userKerb)} aria-current={!chatOpen && page === "users" && userProfileKerb === userKerb ? "page" : undefined}>
          <Icon name="user" size={21} /><span>Profile</span>
        </button>
      </nav>}

    </div>
  );
}
