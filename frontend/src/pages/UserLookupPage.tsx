import { apiFetch } from "../api";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Icon from "../components/Icon";
import Avatar from "../components/Avatar";
import useDismissible from "../hooks/useDismissible";
import { uploadImage } from "../data/imageUpload";
import "./UserLookupPage.css";

type User = { kerb: string; name: string; pfp?: string | null; rating: number | null; reviewCount: number; completedQuests?: number; identityVerificationStatus?: string; explanation?: string };
type Recommendation = User;
type Review = { id?: string; role: string; reviewedUserRole?: string; rating: number; tags: string[]; text: string; createdAt: string };
type PublicProfile = User & {
  rank: number; postedQuests: number; completedQuests: number; confirmedPayments: number;
  paymentConfirmationRate: number | null; totalConfirmedEarningsCents: number; createdAt: string | null; reviews: Review[];
  bio?: string; pfp?: string | null; banner?: string | null;
  ratingAsRequester?: number | null; reviewsAsRequester?: number; ratingAsAcceptor?: number | null; reviewsAsAcceptor?: number;
  frequentTags?: { tag: string; count: number }[];
};
type Props = { initialQuery: string; searchVersion: number; initialProfileKerb?: string; currentKerb?: string; onNameChange?: (name: string) => void };

async function centerCropSquare(file: File) {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement("canvas");
  canvas.width = 512; canvas.height = 512;
  const context = canvas.getContext("2d");
  if (!context) { image.close(); throw new Error("Your browser could not prepare this photo."); }
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 512, 512);
  image.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error("Your browser could not crop this photo.")), "image/webp", 0.9));
  const stem = file.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_ -]/gu, "_").slice(0, 80) || "profile-photo";
  return new File([blob], `${stem}.webp`, { type: "image/webp" });
}

export default function UserLookupPage({ initialQuery, searchVersion, initialProfileKerb = "", currentKerb = "", onNameChange }: Props) {
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [recentUsers, setRecentUsers] = useState<User[]>([]);
  const [searchResults, setSearchResults] = useState<User[]>([]);
  const [lookupQuery, setLookupQuery] = useState(initialQuery);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchPage, setSearchPage] = useState(1);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(-1);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(initialQuery.trim().length >= 2);
  const [error, setError] = useState("");
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [reportReview, setReportReview] = useState<Review | null>(null);
  const [reviewReportNotice, setReviewReportNotice] = useState("");
  const [reviewReportError, setReviewReportError] = useState("");
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [editProfileError, setEditProfileError] = useState("");
  const [editProfileSaving, setEditProfileSaving] = useState(false);
  const [profilePictureMenuOpen, setProfilePictureMenuOpen] = useState(false);
  const [bannerMenuOpen, setBannerMenuOpen] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchAreaRef = useRef<HTMLDivElement>(null);
  const lookupQueryRef = useRef(lookupQuery);
  const profilePictureMenuRef = useDismissible<HTMLDivElement>(profilePictureMenuOpen, () => setProfilePictureMenuOpen(false), "global-popover");
  const bannerMenuRef = useDismissible<HTMLDivElement>(bannerMenuOpen, () => setBannerMenuOpen(false), "global-popover");

  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([
      apiFetch("/api/recommendations", { signal: controller.signal }).then(async response => { const result = await response.json().catch(() => null); if (!response.ok) throw new Error(result?.msg ?? "Could not load suggestions."); return result?.data; }),
      apiFetch("/api/users/recent", { signal: controller.signal }).then(async response => { const result = await response.json().catch(() => null); if (!response.ok) throw new Error(result?.msg ?? "Could not load recent profiles."); return result?.data ?? []; }),
    ])
      .then(([recommendationsResult, recentResult]) => {
        if (controller.signal.aborted) return;
        if (recommendationsResult.status === "fulfilled") setRecommendations(recommendationsResult.value?.recommendations ?? []);
        else setError(recommendationsResult.reason instanceof Error ? recommendationsResult.reason.message : "Could not load suggestions.");
        if (recentResult.status === "fulfilled") setRecentUsers(recentResult.value);
        else setError(recentResult.reason instanceof Error ? recentResult.reason.message : "Could not load recent profiles.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  async function openProfile(kerb: string) {
    setProfile(null); setProfileLoading(true); setProfileError("");
    try {
      const response = await apiFetch(`/api/user-profiles/${encodeURIComponent(kerb)}`);
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? `Profile lookup failed (HTTP ${response.status}).`);
      setProfile(result);
    } catch (reason) { setProfileError(reason instanceof Error ? reason.message : "Could not open this profile."); }
    finally { setProfileLoading(false); }
  }

  async function saveOwnProfile(name: string, bio: string, profileImageId: string | null, profileBannerId?: string | null) {
    setEditProfileSaving(true); setEditProfileError("");
    try {
      const response = await apiFetch("/api/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, bio, profileImageId, ...(profileBannerId !== undefined ? { profileBannerId } : {}) }) });
      const responseText = await response.text();
      let result: { msg?: string } | null = null;
      try { result = JSON.parse(responseText) as { msg?: string }; } catch { /* Use the HTTP status when the server returns a non-JSON error page. */ }
      if (!response.ok) throw new Error(result?.msg ?? `Could not save your profile (HTTP ${response.status}).`);
      onNameChange?.(name);
      setEditProfileOpen(false); setProfilePictureMenuOpen(false); setBannerMenuOpen(false);
      if (profile) await openProfile(profile.kerb);
    } catch (reason) { setEditProfileError(reason instanceof Error ? reason.message : "Could not save your profile."); }
    finally { setEditProfileSaving(false); }
  }

  async function uploadProfilePhoto(file: File) {
    if (!profile) return;
    setEditProfileSaving(true); setEditProfileError("");
    try {
      const croppedFile = await centerCropSquare(file);
      const uploaded = await uploadImage(croppedFile, "profile");
      await saveOwnProfile(profile.name, profile.bio ?? "", uploaded.id);
    } catch (reason) { setEditProfileError(reason instanceof Error ? reason.message : "Could not upload that photo."); }
    finally { setEditProfileSaving(false); }
  }

  async function onProfilePhotoSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) await uploadProfilePhoto(file);
  }

  async function uploadProfileBanner(file: File) {
    if (!profile) return;
    setEditProfileSaving(true); setEditProfileError("");
    try {
      const uploaded = await uploadImage(file, "profile");
      const currentProfileImageId = profile.pfp?.split("/").pop() ?? null;
      await saveOwnProfile(profile.name, profile.bio ?? "", currentProfileImageId, uploaded.id);
    } catch (reason) { setEditProfileError(reason instanceof Error ? reason.message : "Could not upload that banner."); }
    finally { setEditProfileSaving(false); }
  }

  async function onProfileBannerSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) await uploadProfileBanner(file);
  }

  async function submitReviewReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reportReview?.id) return;
    const form = new FormData(event.currentTarget);
    setReviewReportError("");
    try {
      const response = await apiFetch(`/api/reviews/${encodeURIComponent(reportReview.id)}/reports`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: form.get("reason"), description: form.get("description") }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not report this review.");
      setReviewReportNotice("Review report sent to moderators."); setReportReview(null);
    } catch (reason) { setReviewReportError(reason instanceof Error ? reason.message : "Could not report this review."); }
  }

  useEffect(() => {
    if (!initialProfileKerb) return;
    const timer = window.setTimeout(() => {
      void apiFetch("/api/users/recent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kerb: initialProfileKerb }) })
        .then(async response => {
          if (!response.ok) return;
          const recentResponse = await apiFetch("/api/users/recent");
          if (recentResponse.ok) {
            const result = await recentResponse.json().catch(() => null);
            setRecentUsers(result?.data ?? []);
          }
        }).catch(() => {});
      void openProfile(initialProfileKerb);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialProfileKerb, searchVersion]);

  useEffect(() => {
    const query = lookupQuery.trim();
    if (query.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setError("");
      apiFetch(`/api/users/search?q=${encodeURIComponent(query)}&page=1`, { signal: controller.signal })
        .then(async response => { const result = await response.json().catch(() => null); if (!response.ok) throw new Error(result?.msg ?? "Could not search users."); return result?.data; })
        .then(data => { if (!controller.signal.aborted) { setSearchResults(data?.users ?? []); setHasMoreResults(Boolean(data?.hasMore)); setSearching(false); setError(""); } })
        .catch(reason => { if (!controller.signal.aborted) { setSearching(false); setError(reason instanceof Error ? reason.message : "Could not search users."); } });
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [lookupQuery]);

  async function loadMoreResults() {
    const nextPage = searchPage + 1;
    const query = lookupQuery.trim();
    if (!hasMoreResults || searching || query.length < 2) return;
    setSearching(true);
    try {
      const response = await apiFetch(`/api/users/search?q=${encodeURIComponent(query)}&page=${nextPage}`);
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.msg ?? "Could not load more profiles.");
      if (lookupQueryRef.current.trim() !== query) return;
      setSearchResults(current => [...current, ...(result?.data?.users ?? [])]); setSearchPage(nextPage); setHasMoreResults(Boolean(result?.data?.hasMore));
    } catch (reason) { if (lookupQueryRef.current.trim() === query) setError(reason instanceof Error ? reason.message : "Could not load more profiles."); }
    finally { if (lookupQueryRef.current.trim() === query) setSearching(false); }
  }

  async function selectPerson(user: User) {
    setError("");
    setSearchFocused(false);
    void apiFetch("/api/users/recent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kerb: user.kerb }) }).then(() => apiFetch("/api/users/recent").then(response => response.json()).then(result => setRecentUsers(result?.data ?? []))).catch(() => {});
    await openProfile(user.kerb);
  }

  function searchRecentPerson(user: User) {
    lookupQueryRef.current = user.kerb;
    setLookupQuery(user.kerb);
    setSearchResults([]);
    setSearchPage(1);
    setHasMoreResults(false);
    setSearching(user.kerb.trim().length >= 2);
    setActiveResultIndex(-1);
    setError("");
    setSearchFocused(true);
    searchInputRef.current?.focus();
  }

  function cancelSearch() {
    lookupQueryRef.current = "";
    setLookupQuery("");
    setSearchResults([]);
    setSearchPage(1);
    setHasMoreResults(false);
    setSearching(false);
    setActiveResultIndex(-1);
    setError("");
    setSearchFocused(false);
    searchInputRef.current?.blur();
  }

  async function removeRecent(kerb: string) {
    const response = await apiFetch(`/api/users/recent/${encodeURIComponent(kerb)}`, { method: "DELETE" });
    if (response.ok) setRecentUsers(current => current.filter(user => user.kerb !== kerb));
  }

  async function clearRecent() {
    const response = await apiFetch("/api/users/recent", { method: "DELETE" });
    if (response.ok) setRecentUsers([]);
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    const query = lookupQuery.trim().replace(/^@/, "").toLocaleLowerCase();
    const list = query ? searchResults : recommendations;
    if (event.key === "ArrowDown" && list.length) { event.preventDefault(); setActiveResultIndex(index => (index + 1) % list.length); }
    else if (event.key === "ArrowUp" && list.length) { event.preventDefault(); setActiveResultIndex(index => (index <= 0 ? list.length - 1 : index - 1)); }
    else if (event.key === "Enter" && activeResultIndex >= 0 && list[activeResultIndex]) { event.preventDefault(); void selectPerson(list[activeResultIndex]); }
    else if (event.key === "Enter" && query.length >= 2 && !searching) {
      const exactMatch = searchResults.find(user => user.kerb.toLocaleLowerCase() === query);
      if (exactMatch) {
        event.preventDefault();
        lookupQueryRef.current = "";
        setLookupQuery("");
        setSearchResults([]);
        setSearchPage(1);
        setHasMoreResults(false);
        void selectPerson(exactMatch);
      }
    }
    else if (event.key === "Escape") { cancelSearch(); }
  }

  const personRow = (user: User, index: number) => {
    const sameName = user.name.trim().toLocaleLowerCase() === user.kerb.toLocaleLowerCase();
    return <button key={`${user.kerb}-${index}`} type="button" onClick={() => void selectPerson(user)} aria-current={activeResultIndex === index ? "true" : undefined} className={`people-result-row flex min-h-[68px] w-full min-w-0 items-center gap-3 rounded-xl px-2 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--sq-focus)] ${activeResultIndex === index ? "is-active" : ""}`}>
      <Avatar compact initials={(user.name || user.kerb).slice(0, 1).toUpperCase()} imageUrl={user.pfp} />
      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-[#102A3A]">{user.name || user.kerb}</span>{!sameName && <span className="block truncate text-xs text-slate-500">@{user.kerb}</span>}{user.explanation && <span className="mt-0.5 block truncate text-xs text-slate-500">{user.explanation}</span>}<span className="mt-1 flex items-center gap-1 text-xs">{user.rating != null && user.reviewCount > 0 ? <><Icon name="star" size={12} className="people-rated-star" /><span className="people-rating">{user.rating.toFixed(1)} · {user.reviewCount} {user.reviewCount === 1 ? "review" : "reviews"}</span></> : <><Icon name="star" size={12} className="people-empty-star" /><span className="people-no-rating">No reviews yet</span></>}</span></span>
      <Icon name="chevron" size={17} />
    </button>;
  };
  if (profileLoading && !profile) return <main role="status" className="min-h-[calc(100dvh-64px)] px-5 py-16 text-center text-slate-600">Loading profile…</main>;
  if (profileError && !profile) return <main className="min-h-[calc(100dvh-64px)] px-5 py-12"><div className="mx-auto max-w-3xl"><button type="button" onClick={() => setProfileError("")} className="mb-5 text-sm font-semibold text-[#08679e]">← Back to recommendations</button><p role="alert" className="rounded-xl border border-red-200 bg-white p-4 text-sm text-red-700">{profileError}</p></div></main>;

  if (profile) {
    const isOwnProfile = Boolean(currentKerb) && profile.kerb.toLowerCase() === currentKerb.toLowerCase();
    const currentProfileImageId = profile.pfp?.split("/").pop() ?? null;
    return <main className="min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-5 pb-8 pt-6 sm:px-8">
    <section className="mx-auto max-w-5xl">
      <button type="button" onClick={() => setProfile(null)} className="mb-5 flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#08679e]"><Icon name="arrow" size={17} /> Back to recommendations</button>
      {editProfileError && !editProfileOpen && <p role="alert" className="mb-4 text-sm text-red-700">{editProfileError}</p>}
      <div className="relative">
      <div className="relative h-36 rounded-xl bg-[#78D5D7] bg-cover bg-center sm:h-48" style={profile.banner ? { backgroundImage: `url("${profile.banner}")` } : undefined}>
        {!profile.banner && <><span aria-hidden="true" className="absolute left-[12%] top-8 h-16 w-16 rounded-full border-[10px] border-white/25" /><span aria-hidden="true" className="absolute right-[15%] top-6 h-20 w-20 rotate-12 rounded-3xl border-4 border-[#2081C3]/30" /></>}
        {isOwnProfile && <div ref={bannerMenuRef} className="absolute right-3 top-3 z-20">
          <input ref={bannerInputRef} type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" className="sr-only" aria-label="Choose profile banner image" onChange={event => void onProfileBannerSelected(event)} />
          <button type="button" disabled={editProfileSaving} aria-label="Customize profile banner" aria-expanded={bannerMenuOpen} onClick={() => setBannerMenuOpen(open => !open)} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/70 bg-white/90 px-3 text-sm font-semibold text-[#102A3A] shadow-sm backdrop-blur-sm hover:bg-white disabled:opacity-60"><Icon name="edit" size={16} />Customize banner</button>
          {bannerMenuOpen && <div className="absolute right-0 top-11 z-30 w-44 rounded-lg border border-[#BED8D4] bg-white p-1 shadow-lg">
            <button type="button" onClick={() => { setBannerMenuOpen(false); bannerInputRef.current?.click(); }} className="block w-full rounded-md px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">{profile.banner ? "Change banner" : "Upload banner"}</button>
            {profile.banner && <button type="button" disabled={editProfileSaving} onClick={() => { const currentProfileImageId = profile.pfp?.split("/").pop() ?? null; void saveOwnProfile(profile.name, profile.bio ?? "", currentProfileImageId, null); }} className="block w-full rounded-md px-3 py-2 text-left text-sm font-semibold text-slate-600 hover:bg-[#EAF3F2] disabled:opacity-60">Remove banner</button>}
          </div>}
        </div>}
      </div>
        <div ref={profilePictureMenuRef} className="absolute bottom-[-56px] left-0 z-20 rounded-full border-4 border-[#F7F9F9] bg-[#F7F9F9]">
          <Avatar initials={profile.name.slice(0, 1).toUpperCase()} imageUrl={profile.pfp} large />
          {isOwnProfile && <><input ref={photoInputRef} type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" className="sr-only" aria-label="Choose profile photo" onChange={event => void onProfilePhotoSelected(event)} /><button type="button" aria-label={profile.pfp ? "Edit profile photo" : "Add profile photo"} title={profile.pfp ? "Edit profile photo" : "Add profile photo"} onClick={() => profile.pfp ? setProfilePictureMenuOpen(value => !value) : photoInputRef.current?.click()} className="absolute bottom-0 right-0 grid h-10 w-10 place-items-center rounded-full border-4 border-[#F7F9F9] bg-[#527F8A] text-white shadow-sm transition hover:bg-[#416C78] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2081C3]"><Icon name={profile.pfp ? "edit" : "plus"} size={18} /></button>{profilePictureMenuOpen && <div className="absolute left-1/2 top-full mt-2 w-44 -translate-x-1/2 rounded-lg border border-[#BED8D4] bg-white p-1 shadow-lg"><button type="button" onClick={() => { setProfilePictureMenuOpen(false); photoInputRef.current?.click(); }} className="w-full rounded-md px-3 py-2 text-left text-sm font-semibold hover:bg-[#EAF3F2]">Change / crop photo</button><button type="button" onClick={() => { setProfilePictureMenuOpen(false); void saveOwnProfile(profile.name, profile.bio ?? "", null); }} className="w-full rounded-md px-3 py-2 text-left text-sm font-semibold text-slate-600 hover:bg-[#EAF3F2]">Remove photo</button></div>}</>}
        </div>
      </div>
      <div className="flex min-h-[76px] items-center justify-end">
        {isOwnProfile && <button type="button" onClick={() => { setEditProfileError(""); setEditProfileOpen(true); }} className="inline-flex items-center gap-2 rounded-lg border border-[#9CAFC0] bg-transparent px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2081C3]"><Icon name="edit" size={16} /> Edit profile</button>}
      </div>
      <div className="pb-6">
        <h1 className="text-3xl font-extrabold tracking-tight">{profile.name}</h1><p className="mt-1 text-slate-600">@{profile.kerb}</p>
        {profile.bio ? <p className="mt-3 max-w-2xl whitespace-pre-wrap text-sm text-slate-700">{profile.bio}</p> : isOwnProfile && <button type="button" onClick={() => { setEditProfileError(""); setEditProfileOpen(true); }} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-[#08679e]"><Icon name="plus" size={15} /> Add a bio</button>}
        <p className="mt-3 flex items-center gap-1.5 text-sm font-semibold"><span className="text-[#2081C3]"><Icon name="star" size={15} /></span>{profile.rating == null ? "No ratings yet" : `${profile.rating.toFixed(1)} · ${profile.reviewCount} ${profile.reviewCount === 1 ? "review" : "reviews"}`}</p>{profile.rating != null && <p className="mt-1 text-xs text-slate-500">As requester: {profile.ratingAsRequester?.toFixed(1) ?? "—"} ({profile.reviewsAsRequester ?? 0}) · As acceptor: {profile.ratingAsAcceptor?.toFixed(1) ?? "—"} ({profile.reviewsAsAcceptor ?? 0})</p>}{profile.frequentTags?.length ? <p className="mt-2 text-xs text-slate-600">Often praised for: {profile.frequentTags.map(item => item.tag).join(" · ")}</p> : null}{profile.rank > 0 && <p className="mt-2 text-sm font-semibold">Community rank #{profile.rank}</p>}<p className="mt-2 text-xs text-slate-500">{profile.createdAt ? `SideQuest member since ${new Date(profile.createdAt).toLocaleDateString(undefined, { month: "short", year: "numeric" })}` : "SideQuest member"}</p>
      </div>
      <div className="grid grid-cols-3 border-y border-[#BED8D4] py-6"><div className="border-r border-[#BED8D4] px-1 text-center sm:px-3"><p className="text-2xl font-extrabold">{profile.postedQuests}</p><p className="mt-1 text-xs text-slate-500 sm:text-sm">Quests posted</p></div><div className="px-1 text-center sm:px-3 border-r border-[#BED8D4]"><p className="text-2xl font-extrabold">{profile.completedQuests}</p><p className="mt-1 text-xs text-slate-500 sm:text-sm">Quests completed</p></div><div className="px-1 text-center sm:px-3"><p className="text-2xl font-extrabold">${(profile.totalConfirmedEarningsCents / 100).toFixed(2)}</p><p className="mt-1 text-xs text-slate-500 sm:text-sm">Reward</p></div></div>
      <section className="py-6"><h2 className="text-xl font-extrabold">Quest reviews</h2>{reviewReportNotice && <p role="status" className="mt-2 text-sm text-green-700">{reviewReportNotice}</p>}{profile.reviews.length ? <div className="mt-3 divide-y divide-[#BED8D4]">{profile.reviews.map((review, index) => <article key={`${review.id ?? review.createdAt}-${index}`} className="py-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold uppercase text-slate-500">{review.role === "requester" ? "Requester review" : "Acceptor review"} · {new Date(review.createdAt).toLocaleDateString()}</p><span className="font-bold text-amber-500">{"★".repeat(review.rating)}{"☆".repeat(5 - review.rating)}</span></div>{review.tags.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{review.tags.map(tag => <span key={tag} className="rounded-full bg-[#E5F1F3] px-3 py-1 text-xs font-semibold text-slate-600">{tag}</span>)}</div>}{review.text && <p className="mt-2 text-sm text-slate-600">{review.text}</p>}{review.id && <button type="button" onClick={() => { setReportReview(review); setReviewReportError(""); }} className="mt-2 text-xs font-semibold text-slate-500 hover:text-red-700">Report review</button>}</article>)}</div> : <p className="mt-3 text-sm text-slate-500">No reviews yet.</p>}</section>
    </section>
    {editProfileOpen && isOwnProfile && <div className="fixed inset-0 z-[899] grid place-items-center bg-[#102A3A]/45 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !editProfileSaving) setEditProfileOpen(false); }}><form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void saveOwnProfile(String(form.get("name") ?? ""), String(form.get("bio") ?? ""), currentProfileImageId); }} className="grid w-full max-w-lg gap-4 rounded-xl border border-[#BED8D4] bg-white p-5 shadow-xl"><div className="flex items-center justify-between"><h2 className="text-xl font-extrabold">Edit profile</h2><button type="button" aria-label="Close edit profile" onClick={() => setEditProfileOpen(false)} className="rounded p-1 text-slate-500 hover:bg-slate-100"><Icon name="x" size={20} /></button></div><label className="grid gap-1 text-sm font-semibold">Display name<input name="name" required maxLength={80} defaultValue={profile.name} className="rounded-lg border border-[#BED8D4] px-3 py-2 font-normal" /></label><label className="grid gap-1 text-sm font-semibold">Bio<textarea name="bio" maxLength={300} defaultValue={profile.bio ?? ""} placeholder="A little about you…" className="min-h-24 rounded-lg border border-[#BED8D4] px-3 py-2 font-normal" /><span className="text-xs font-normal text-slate-500">Up to 300 characters</span></label>{editProfileError && <p role="alert" className="text-sm text-red-700">{editProfileError}</p>}<div className="flex justify-end gap-2"><button type="button" onClick={() => setEditProfileOpen(false)} className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600">Cancel</button><button type="submit" disabled={editProfileSaving} className="rounded-lg bg-[#08679e] px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{editProfileSaving ? "Saving…" : "Save changes"}</button></div></form></div>}
    {reportReview && <div className="fixed inset-0 z-[901] grid place-items-center bg-[#102A3A]/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget) setReportReview(null); }}><form onSubmit={submitReviewReport} className="grid w-full max-w-lg gap-3 rounded-xl bg-white p-5"><div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">Report review</h2><button type="button" aria-label="Close review report" onClick={() => setReportReview(null)}>×</button></div><p className="text-sm text-slate-600">Reports are reviewed by a moderator. A negative rating alone is not a violation.</p><select name="reason" required defaultValue="" className="rounded-md border border-[#BED8D4] p-2"><option value="" disabled>Choose a reason</option>{["Harassment", "Spam", "Inappropriate content", "Other"].map(item => <option key={item}>{item}</option>)}</select><textarea name="description" required maxLength={1000} placeholder="Describe the concern" className="min-h-20 rounded-md border border-[#BED8D4] p-3" />{reviewReportError && <p role="alert" className="text-sm text-red-700">{reviewReportError}</p>}<div className="flex justify-end gap-2"><button type="button" onClick={() => setReportReview(null)} className="px-3 py-2 text-sm">Cancel</button><button className="rounded-md bg-[#08679e] px-4 py-2 text-sm font-bold text-white">Submit report</button></div></form></div>}
    </main>;
  }

  const hasQuery = lookupQuery.trim().length > 0;
  const queryReady = lookupQuery.trim().length >= 2;
  return <main className="people-discovery-page min-h-[calc(100dvh-64px)] px-5 py-7 sm:px-8"><section className="mx-auto max-w-[680px]">
    <h1 className="mb-4 text-xl font-bold tracking-tight text-[#102A3A]">Search people</h1>
    <div ref={searchAreaRef} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSearchFocused(false); }}>
      <div className="people-search-field flex h-12 items-center gap-3 rounded-xl border border-transparent px-4 transition focus-within:border-[#2081C3] focus-within:ring-2 focus-within:ring-[#2081C3]/15">
        <Icon name="search" size={19} /><label htmlFor="people-search" className="sr-only">Search by name or username</label>
        <input ref={searchInputRef} id="people-search" value={lookupQuery} onFocus={() => setSearchFocused(true)} onChange={event => { const query = event.target.value; lookupQueryRef.current = query; setLookupQuery(query); setSearchResults([]); setSearchPage(1); setHasMoreResults(false); setSearching(query.trim().length >= 2); setActiveResultIndex(-1); setError(""); }} onKeyDown={handleSearchKeyDown} aria-controls="people-results" aria-autocomplete="list" placeholder="Search by name or username" className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-slate-400" />
        {lookupQuery && <button type="button" aria-label="Clear search" onClick={() => { lookupQueryRef.current = ""; setLookupQuery(""); setSearchResults([]); setSearchPage(1); setHasMoreResults(false); setSearching(false); setActiveResultIndex(-1); setError(""); searchInputRef.current?.focus(); }} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-lg text-slate-500 hover:bg-[#EAF3F2]">×</button>}
        {searchFocused && <button type="button" onClick={cancelSearch} className="shrink-0 rounded-md px-1 py-2 text-sm font-semibold text-[#08679e]">Cancel</button>}
      </div>
      {searchFocused && !lookupQuery.trim() && recentUsers.length > 0 && <section className="mt-4" aria-labelledby="recent-searches-heading"><div className="mb-2 flex items-center justify-between"><h2 id="recent-searches-heading" className="text-sm font-semibold text-slate-700">Recent searches</h2><button type="button" onClick={() => void clearRecent()} className="rounded-md px-2 py-1 text-xs font-semibold text-slate-500 hover:text-[#08679e]">Clear all</button></div><div className="flex flex-wrap gap-2">{recentUsers.slice(0, 5).map(user => <div key={user.kerb} className="people-recent-chip flex h-9 max-w-full items-center gap-1 rounded-full pl-3 pr-1"><Icon name="history" size={14} /><button type="button" onClick={() => searchRecentPerson(user)} className="max-w-48 truncate px-1 text-xs font-medium">{user.kerb}</button><button type="button" aria-label={`Remove ${user.kerb} from recent searches`} onClick={() => void removeRecent(user.kerb)} className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-black/5">×</button></div>)}</div></section>}
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    {hasQuery ? <section id="people-results" aria-label="Search results" className="mt-5"><h2 className="mb-1 text-sm font-semibold text-slate-700">Search results</h2>{!queryReady && <p className="py-5 text-sm text-slate-500">Type at least 2 characters to search.</p>}{queryReady && searching && <p role="status" className="py-5 text-sm text-slate-500">Searching…</p>}{queryReady && !searching && searchResults.length === 0 && !error && <p className="py-5 text-sm text-slate-500">No people found.</p>}{searchResults.map((user, index) => personRow(user, index))}{hasMoreResults && <button type="button" onClick={() => void loadMoreResults()} disabled={searching} className="mt-2 min-h-11 w-full rounded-lg text-sm font-semibold text-[#08679e] hover:bg-[#EAF3F2] disabled:opacity-60">{searching ? "Loading…" : "Load more"}</button>}</section> : <section id="people-results" aria-labelledby="suggested-heading" className="mt-5"><h2 id="suggested-heading" className="mb-1 text-sm font-semibold text-slate-700">Suggested for you</h2>{loading ? <p role="status" className="py-5 text-sm text-slate-500">Finding people…</p> : recommendations.length ? recommendations.slice(0, 5).map((user, index) => personRow(user, index)) : !error && <p className="py-5 text-sm text-slate-500">No suggestions yet.</p>}</section>}
  </section></main>;
}
