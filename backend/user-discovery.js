const INTERESTS = ["Programming", "Electronics", "Engineering", "Design", "Fitness", "Gaming", "Photography", "Music", "Food", "Tutoring", "Delivery and errands"];
const CAMPUS_REGIONS = ["MIT campus", "Kendall Square", "Central Square", "Harvard Square"];
const QUEST_CATEGORIES = ["Delivery", "Moving", "Home Help", "Tech", "Academic"];
const DEFAULT_WEIGHTS = Object.freeze({ interests: 0.30, campus: 0.25, activity: 0.20, interactions: 0.15, reputationActivity: 0.10 });

function recommendationWeights(raw = process.env.USER_RECOMMENDATION_WEIGHTS) {
  if (!raw) return DEFAULT_WEIGHTS;
  try {
    const parsed = JSON.parse(raw);
    const weights = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map(key => [key, Number(parsed[key])]));
    if (Object.values(weights).every(value => Number.isFinite(value) && value >= 0) && Object.values(weights).some(Boolean)) return weights;
  } catch { /* Invalid environment configuration uses safe defaults. */ }
  return DEFAULT_WEIGHTS;
}

function normalizeSearchQuery(value) {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").replace(/^@/, "").slice(0, 80).toLocaleLowerCase("en-US");
}

function escapeRegex(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function prioritizeExactUsername(users, normalizedQuery) {
  return [...users].sort((left, right) => Number(right.kerbSearch === normalizedQuery) - Number(left.kerbSearch === normalizedQuery));
}

function isEligibleForDiscovery(candidate, viewer) {
  if (!candidate || !viewer || !candidate.kerb || candidate.publicDiscoveryEnabled === false) return false;
  if (["suspended", "permanently_suspended", "deactivated", "deleted"].includes(candidate.moderationStatus)) return false;
  if (candidate.deletedAt || candidate.deactivatedAt) return false;
  if (String(candidate._id ?? "") === String(viewer._id ?? "")) return false;
  if ((Array.isArray(viewer.blocked) ? viewer.blocked : []).includes(candidate.kerb) || (Array.isArray(candidate.blocked) ? candidate.blocked : []).includes(viewer.kerb)) return false;
  const candidateId = String(candidate._id ?? "");
  const viewerId = String(viewer._id ?? "");
  if (candidateId && (Array.isArray(viewer.blockedUserIds) ? viewer.blockedUserIds : []).some(id => String(id) === candidateId)) return false;
  if (viewerId && (Array.isArray(candidate.blockedUserIds) ? candidate.blockedUserIds : []).some(id => String(id) === viewerId)) return false;
  return true;
}

function namePrefixes(name = "") {
  if (typeof name !== "string") return [];
  return [...new Set(name.normalize("NFKC").toLocaleLowerCase("en-US").split(/[^\p{L}\p{N}]+/u).filter(Boolean).flatMap(token => { const characters = [...token]; return characters.length >= 2 ? Array.from({ length: characters.length - 1 }, (_, index) => characters.slice(0, index + 2).join("")) : []; }))];
}

function overlap(left = [], right = []) {
  if (!Array.isArray(left) || !Array.isArray(right)) return null;
  const a = new Set(left.filter(value => typeof value === "string").map(value => value.toLocaleLowerCase("en-US")));
  const b = new Set(right.filter(value => typeof value === "string").map(value => value.toLocaleLowerCase("en-US")));
  if (!a.size || !b.size) return null;
  let common = 0;
  for (const value of a) if (b.has(value)) common++;
  return common / new Set([...a, ...b]).size;
}

function scoreRecommendation(viewer, candidate, signals, weights = recommendationWeights()) {
  const reasons = [];
  const values = [];
  const interests = overlap(viewer.interests, candidate.interests);
  if (interests != null) { values.push(["interests", interests]); if (interests > 0) { const candidateInterests = candidate.interests.filter(item => typeof item === "string"); const viewerInterests = viewer.interests.filter(item => typeof item === "string"); reasons.push(interests >= 0.5 ? "Similar interests" : `Interested in ${candidateInterests.find(item => viewerInterests.some(own => own.toLowerCase() === item.toLowerCase()))}`); } }
  if (viewer.campusRegion && candidate.campusRegion) { const same = viewer.campusRegion === candidate.campusRegion ? 1 : 0; values.push(["campus", same]); if (same) reasons.push("Same campus area"); }
  const activity = overlap(signals.viewerCategories, signals.candidateCategories);
  if (activity != null) { values.push(["activity", activity]); if (activity > 0) reasons.push("Similar quest activity"); }
  if (signals.interacted != null) { values.push(["interactions", signals.interacted ? 1 : 0]); if (signals.interacted) reasons.push("Completed a quest together"); }
  const hasReputation = Number.isFinite(candidate.rating) && candidate.reviewCount > 0;
  const activeAt = candidate.lastActiveAt ? new Date(candidate.lastActiveAt).getTime() : NaN;
  const hasActivity = Number.isFinite(activeAt);
  if (hasReputation || hasActivity) {
    let reputationActivity = hasReputation ? Math.max(0, Math.min(1, (candidate.rating - 1) / 4)) * (0.65 + 0.35 * Math.min(candidate.reviewCount / 10, 1)) : 0.5;
    if (hasActivity) reputationActivity = (reputationActivity * (hasReputation ? 0.65 : 0)) + Math.max(0, 1 - (Date.now() - activeAt) / (90 * 86400000)) * (hasReputation ? 0.35 : 1);
    values.push(["reputationActivity", reputationActivity]);
    if (hasActivity && Date.now() - activeAt <= 30 * 86400000) reasons.push("Active in the community");
  }
  const totalWeight = values.reduce((sum, [key]) => sum + (weights[key] ?? 0), 0);
  const score = totalWeight ? values.reduce((sum, [key, value]) => sum + value * (weights[key] ?? 0), 0) / totalWeight : 0;
  return { score, reasons: [...new Set(reasons)].slice(0, 2) };
}

module.exports = { INTERESTS, CAMPUS_REGIONS, QUEST_CATEGORIES, DEFAULT_WEIGHTS, recommendationWeights, normalizeSearchQuery, escapeRegex, prioritizeExactUsername, isEligibleForDiscovery, namePrefixes, scoreRecommendation };
