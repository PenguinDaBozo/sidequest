const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("bson");
const DBController = require("./db-connect.js");
const { INTERESTS, CAMPUS_REGIONS, normalizeSearchQuery, escapeRegex, prioritizeExactUsername, isEligibleForDiscovery, namePrefixes, scoreRecommendation, recommendationWeights, DEFAULT_WEIGHTS } = require("./user-discovery.js");

test("search normalization handles case, @usernames, control chars, and limits length", () => {
  assert.equal(normalizeSearchQuery("  @Alex\nWANG "), "alex wang");
  assert.equal(normalizeSearchQuery({ $ne: "" }), "");
  assert.equal(normalizeSearchQuery("x".repeat(100)).length, 80);
  assert.equal(escapeRegex(".*(test)"), "\\.\\*\\(test\\)");
  assert.deepEqual(prioritizeExactUsername([{ kerb: "alex_w", kerbSearch: "alex_w" }, { kerb: "alex", kerbSearch: "alex" }], "alex").map(user => user.kerb), ["alex", "alex_w"]);
  assert.equal(namePrefixes("Jamie Park").includes("jam"), true);
  assert.equal(namePrefixes("Jamie Park").includes("par"), true);
});

test("discovery eligibility excludes self, either-side blocks, and restricted accounts", () => {
  const viewer = { _id: "viewer", kerb: "sophia", blocked: [], blockedUserIds: [] };
  assert.equal(isEligibleForDiscovery({ _id: "viewer", kerb: "sophia" }, viewer), false);
  assert.equal(isEligibleForDiscovery({ _id: "blocked-id", kerb: "alex" }, { ...viewer, blockedUserIds: ["blocked-id"] }), false);
  assert.equal(isEligibleForDiscovery({ _id: "other", kerb: "alex", blocked: ["sophia"] }, viewer), false);
  assert.equal(isEligibleForDiscovery({ _id: "other", kerb: "alex", moderationStatus: "suspended" }, viewer), false);
  assert.equal(isEligibleForDiscovery({ _id: "other", kerb: "alex", publicDiscoveryEnabled: false }, viewer), false);
  assert.equal(isEligibleForDiscovery({ _id: "other", kerb: "alex" }, viewer), true);
});

test("recommendation score renormalizes over available signals and emits only evidence-backed reasons", () => {
  const viewer = { interests: ["Programming", "Electronics"], campusRegion: "MIT campus" };
  const candidate = { interests: ["Programming", "Electronics"], campusRegion: "MIT campus", rating: null, reviewCount: 0 };
  const scored = scoreRecommendation(viewer, candidate, { viewerCategories: [], candidateCategories: [], interacted: null }, DEFAULT_WEIGHTS);
  assert.ok(scored.score > 0.99);
  assert.deepEqual(scored.reasons, ["Similar interests", "Same campus area"]);
  const sparse = scoreRecommendation({}, {}, { viewerCategories: [], candidateCategories: [], interacted: null }, DEFAULT_WEIGHTS);
  assert.equal(sparse.score, 0);
  assert.deepEqual(sparse.reasons, []);
  const noInterests = scoreRecommendation({ campusRegion: "MIT campus" }, { campusRegion: "MIT campus" }, { viewerCategories: [], candidateCategories: [], interacted: null }, DEFAULT_WEIGHTS);
  assert.equal(noInterests.score, 1);
  assert.deepEqual(noInterests.reasons, ["Same campus area"]);
});

test("recommendation weights can be configured and invalid settings fall back", () => {
  assert.deepEqual(recommendationWeights(JSON.stringify({ interests: 1, campus: 0, activity: 0, interactions: 0, reputationActivity: 0 })), { interests: 1, campus: 0, activity: 0, interactions: 0, reputationActivity: 0 });
  assert.deepEqual(recommendationWeights("not-json"), DEFAULT_WEIGHTS);
  assert.ok(INTERESTS.includes("Programming"));
  assert.ok(CAMPUS_REGIONS.includes("MIT campus"));
});

test("Mongo search ranks an exact username first, searches name prefixes, and paginates a bounded set", async () => {
  const viewer = { _id: new ObjectId(), kerb: "viewer", blocked: [], blockedUserIds: [] };
  const candidates = [
    { _id: new ObjectId(), kerb: "alexander", kerbSearch: "alexander", name: "Alexander Park", namePrefixes: ["al", "ale"] },
    { _id: new ObjectId(), kerb: "alex", kerbSearch: "alex", name: "Alex Wang", namePrefixes: ["al", "ale"] },
    { _id: new ObjectId(), kerb: "alex_blocked", kerbSearch: "alex_blocked", name: "Alex Blocked", blockedUserIds: [viewer._id], namePrefixes: ["al", "ale", "bl", "blo"] },
    { _id: new ObjectId(), kerb: "alex_suspended", kerbSearch: "alex_suspended", name: "Alex Suspended", moderationStatus: "suspended", namePrefixes: ["al", "ale", "su", "sus"] },
    { _id: new ObjectId(), kerb: "jamie", kerbSearch: "jamie", name: "Jamie Park", namePrefixes: ["ja", "jam", "pa"] },
  ];
  const db = Object.create(DBController.prototype);
  db.users = {
    async findOne(query) {
      if (query._id?.equals?.(viewer._id)) return viewer;
      if (query.$and?.some(clause => clause.kerbSearch === "alex")) return candidates.find(candidate => candidate.kerbSearch === "alex");
      return null;
    },
    find(query) {
      const filter = query.$and.find(clause => clause.$or)?.$or ?? [];
      const exactText = filter[0]?.kerbSearch?.$regex;
      const nameTerms = filter[1]?.namePrefixes?.$in ?? [];
      const matching = candidates.filter(candidate => exactText && new RegExp(exactText).test(candidate.kerbSearch) || nameTerms.some(term => candidate.namePrefixes.includes(term)));
      return { limit: () => ({ toArray: async () => matching.slice(0, 201) }) };
    },
  };
  db.getPublicDiscoveryMetrics = async selected => new Map(selected.map(candidate => [candidate.kerb, { kerb: candidate.kerb, name: candidate.name, pfp: null, rating: null, reviewCount: 0, completedQuests: 0, identityVerificationStatus: "unverified" }]));

  const exactSearch = await db.searchUsers("@alex", { userId: String(viewer._id), kerb: viewer.kerb });
  assert.deepEqual(exactSearch.users.map(user => user.kerb), ["alex", "alexander"]);
  const nameSearch = await db.searchUsers("jam", { userId: String(viewer._id), kerb: viewer.kerb });
  assert.deepEqual(nameSearch.users.map(user => user.kerb), ["jamie"]);
  assert.equal(nameSearch.hasMore, false);
  candidates.push(...Array.from({ length: 12 }, (_, index) => ({ _id: new ObjectId(), kerb: `findperson${index}`, kerbSearch: `findperson${index}`, name: `Find Person ${index}`, namePrefixes: ["fi", "fin", "find", "pe", "per"] })));
  const firstPage = await db.searchUsers("find", { userId: String(viewer._id), kerb: viewer.kerb });
  const secondPage = await db.searchUsers("find", { userId: String(viewer._id), kerb: viewer.kerb }, { page: 2, limit: 10 });
  assert.equal(firstPage.users.length, 10);
  assert.equal(firstPage.hasMore, true);
  assert.equal(secondPage.users.length, 2);
  assert.equal(secondPage.hasMore, false);
});

test("public people ratings and activity are loaded with batched collection reads", async () => {
  const firstId = new ObjectId();
  const secondId = new ObjectId();
  const candidates = [
    { _id: firstId, kerb: "one", name: "One", pfp: null },
    { _id: secondId, kerb: "two", name: "Two", pfp: null },
  ];
  const calls = { users: 0, reviews: 0, requests: 0 };
  const db = Object.create(DBController.prototype);
  db.users = { find() { calls.users += 1; return { toArray: async () => candidates }; } };
  db.reviews = { find() { calls.reviews += 1; return { toArray: async () => [
    { targetId: firstId, rating: 5, publicationStatus: "published" },
    { target: "one", rating: 4, publicationStatus: "published" },
    { target: "two", rating: 1, moderationStatus: "hidden" },
  ] }; } };
  db.requests = { find() { calls.requests += 1; return { toArray: async () => [
    { requesterId: firstId, status: "completed", paymentConfirmedAt: new Date() },
    { helper: "two", status: "completed", paymentConfirmedAt: new Date() },
  ] }; } };

  const metrics = await db.getPublicDiscoveryMetrics(candidates);
  assert.deepEqual(calls, { users: 1, reviews: 1, requests: 1 });
  assert.equal(metrics.get("one").rating, 4.5);
  assert.equal(metrics.get("one").reviewCount, 2);
  assert.equal(metrics.get("one").completedQuests, 1);
  assert.equal(metrics.get("two").rating, null);
  assert.equal(metrics.get("two").reviewCount, 0);
  assert.equal(metrics.get("two").completedQuests, 1);
});

test("discovery preference updates accept partial settings and skip unchanged writes", async () => {
  const userId = new ObjectId();
  const user = { _id: userId, interests: ["Programming"], preferredQuestCategories: ["Tech"], notificationsQuestEnabled: true };
  let writes = 0;
  let writtenFields;
  const db = Object.create(DBController.prototype);
  db.users = {
    async findOne() { return { ...user }; },
    async updateOne(_query, update) { writes += 1; writtenFields = update.$set; return { matchedCount: 1 }; },
  };

  assert.equal(await db.updateDiscoveryPreferences({ userId: String(userId) }, { notificationsQuestEnabled: false }), true);
  assert.equal(writes, 1);
  assert.deepEqual(Object.keys(writtenFields).sort(), ["discoveryUpdatedAt", "notificationsQuestEnabled"]);

  user.notificationsQuestEnabled = false;
  assert.equal(await db.updateDiscoveryPreferences({ userId: String(userId) }, { notificationsQuestEnabled: false }), true);
  assert.equal(writes, 1);
  assert.equal(await db.updateDiscoveryPreferences({ userId: String(userId) }, { preferredTravelMode: "teleport" }), false);
  assert.equal(writes, 1);
});
