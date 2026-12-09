const { ObjectId } = require("bson");
const { D1DocumentClient, documentKey } = require("./d1-document-store.js");
const { canTransition, normalizeQuestStatus, canAccept, cancellationStatus, expirationGraceDeadline, shouldArchiveExpiredQuest } = require("./quest-lifecycle.js");
const { schemas } = require("./validation.js");
const { STAGES, BACK, LABELS, UNDO_MS, isDelivery, deliveryStage, hasPickup, pickupRadius, distanceMeters, deliveryPreview } = require("./delivery-policy.js");
const { REVIEW_WINDOW_MS, REVIEW_TAGS, reviewStarValue, isPublishedReview, normalizeTags, reviewWindowEnd } = require("./review-policy.js");
const { moderationMessage } = require("./moderation-policy.js");
const { INTERESTS, CAMPUS_REGIONS, QUEST_CATEGORIES, normalizeSearchQuery, escapeRegex, prioritizeExactUsername, isEligibleForDiscovery, namePrefixes, scoreRecommendation } = require("./user-discovery.js");
const MAX_USER_IMAGE_STORAGE_BYTES = configuredByteLimit(process.env.MAX_USER_IMAGE_STORAGE_BYTES, 100 * 1024 * 1024, 5 * 1024 * 1024, 2 * 1024 * 1024 * 1024);
const MAX_GLOBAL_IMAGE_STORAGE_BYTES = configuredByteLimit(process.env.MAX_GLOBAL_IMAGE_STORAGE_BYTES, 5 * 1024 * 1024 * 1024, 50 * 1024 * 1024, 100 * 1024 * 1024 * 1024);
const ACTIVE_TRANSACTION_STATES = ["in_progress", "pending_review", "awaiting_payment", "payment_sent"];
const MAX_ACTIVE_ACCEPTED_QUESTS = 3;
const LOCATION_MOVEMENT_THRESHOLD_METERS = 30;
const LOCATION_WRITE_HEARTBEAT_MS = 75_000;
const ACTIVE_ACCEPTED_QUEST_STATES = [...ACTIVE_TRANSACTION_STATES, "disputed", 1, 2];
const PAYMENT_METHODS = ["Cash", "PayPal", "Venmo", "Cash App", "Zelle", "Other"];
const DISPUTE_REASONS = ["Requester failed to pay", "Completer failed to complete the quest", "Quest requirements were misrepresented", "Payment amount was incorrect", "Harassment or inappropriate behavior", "Other"];
const REVIEW_REPORT_REASONS = ["Harassment", "Spam", "Inappropriate content", "Other"];
const USER_REPORT_REASONS = ["Harassment or inappropriate behavior", "Fraud or misleading conduct", "Spam", "Other"];

function actorIdentity(actor) {
    if (actor instanceof ObjectId) return { userId: String(actor), kerb: "" };
    if (actor && typeof actor === "object") return { userId: typeof actor.userId === "string" ? actor.userId : typeof actor.id === "string" ? actor.id : "", kerb: typeof actor.kerb === "string" ? actor.kerb : "" };
    return { userId: "", kerb: typeof actor === "string" ? actor : "" };
}

function configuredByteLimit(value, fallback, minimum, maximum) {
    const parsed = Number.parseInt(value ?? "", 10);
    return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function imageStorageLimitError(message) {
    const error = new Error(message);
    error.code = "IMAGE_STORAGE_LIMIT";
    return error;
}

function identityClause(actor, idField, kerbField) {
    const { userId, kerb } = actorIdentity(actor);
    const idClause = schemas.objectId(userId) ? { [idField]: new ObjectId(userId) } : null;
    const legacyClause = kerb ? { $and: [{ [idField]: { $in: [null] } }, { [kerbField]: kerb }] } : null;
    if (idClause && legacyClause) return { $or: [idClause, legacyClause] };
    return idClause ?? legacyClause ?? { _id: null };
}

function matchesIdentity(record, actor, idField, kerbField) {
    const { userId, kerb } = actorIdentity(actor);
    if (schemas.objectId(userId) && String(record?.[idField] ?? "") === userId) return true;
    return Boolean(kerb && !record?.[idField] && record?.[kerbField] === kerb);
}

function actorKerb(actor) { return actorIdentity(actor).kerb; }

function sanitizeText(value, maxLength) {
    return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength) : "";
}

function ratingSummary(reviews = []) {
    const published = reviews.filter(isPublishedReview);
    const values = published.map(reviewStarValue).filter(value => Number.isInteger(value) && value >= 1 && value <= 5);
    return {
        rating: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
        reviewCount: values.length,
    };
}

function requestExpiry(request) {
    const dueAt = request.end ?? request.expiresAt;
    if (dueAt != null) {
        const dueMs = dueAt instanceof Date ? dueAt.getTime() : Date.parse(dueAt);
        if (Number.isFinite(dueMs)) return dueMs;
    }
    return request.createdAt ? new Date(request.createdAt).getTime() + 86400000 : Infinity;
}

function publicQuest(request, viewer, viewerIsParty) {
    const rewardCents = Number.isSafeInteger(request.rewardCents) ? request.rewardCents : Math.round(Number(request.pay ?? 0) * 100);
    const expiry = requestExpiry(request);
    const status = normalizeQuestStatus(request.status);
    const result = { ...request, status, rewardCents, pay: rewardCents / 100, expiresAt: Number.isFinite(expiry) ? new Date(expiry) : null, expired: status === "expired" || (status === "open" && expiry <= Date.now()), expirationGraceUntil: request.expirationGraceUntil ?? (Number.isFinite(expiry) ? new Date(expirationGraceDeadline(expiry)) : null) };
    result.moderationStatus = request.moderationStatus ?? "approved";
    if (viewerIsParty && result.moderationStatus !== "approved") result.moderationMessage = request.moderationMessage ?? moderationMessage(result.moderationStatus);
    const questImageIds = Array.isArray(result.imageIds) ? result.imageIds.filter(id => id instanceof ObjectId) : result.imageId instanceof ObjectId ? [result.imageId] : [];
    if (questImageIds.length) {
        result.imageUrls = questImageIds.map(id => `/api/images/${id}`);
        result.imageUrl = result.imageUrls[0];
    } else { delete result.imageUrl; delete result.imageUrls; }
    delete result.imageIds;
    if (result.completionReceipt?.imageId instanceof ObjectId) result.completionReceipt.imageUrl = `/api/images/${result.completionReceipt.imageId}`;
    else if (result.completionReceipt) delete result.completionReceipt.imageUrl;
    const viewerIsRequester = viewerIsParty && matchesIdentity(request, viewer, "requesterId", "requester");
    const sharedLocationVisible = viewerIsRequester && status === "in_progress" && request.locationSharingEnabled === true;
    result.locationSharingEnabled = viewerIsParty && status === "in_progress" && request.locationSharingEnabled === true;
    const sharedLocationAge = result.helperLocation ? Date.now() - new Date(result.helperLocation.updatedAt).getTime() : Infinity;
    delete result.helperLocationFresh;
    if (!sharedLocationVisible || !result.helperLocation || !Number.isFinite(Number(result.helperLocation.lat)) || !Number.isFinite(Number(result.helperLocation.lng))
        || Number(result.helperLocation.lat) < -90 || Number(result.helperLocation.lat) > 90 || Number(result.helperLocation.lng) < -180 || Number(result.helperLocation.lng) > 180
        || !Number.isFinite(sharedLocationAge) || sharedLocationAge < 0 || sharedLocationAge >= 10 * 60 * 1000) delete result.helperLocation;
    else result.helperLocationFresh = sharedLocationAge < 2 * 60 * 1000;
    delete result.idempotencyKey;
    delete result.payloadFingerprint;
    delete result.reviewSubmissionVersion;
    delete result.moderationSignals;
    delete result.moderationHistory;
    delete result.moderationHistoryEntry;
    delete result.moderationSource;
    if (!viewerIsParty) {
        delete result.moderationPolicyVersion;
        delete result.moderationCategories;
        delete result.moderationMessage;
        delete result.moderationStatus;
    }
    delete result.requesterId;
    delete result.helperId;
    if (!viewerIsParty) {
        delete result.agreementSnapshot;
        delete result.completionSubmission;
        delete result.completionReceipt;
        delete result.statusHistory;
        delete result.disputedFromStatus;
        delete result.helperLocation;
        delete result.paymentSentAt;
        delete result.paymentConfirmedAt;
        delete result.requesterApprovedAt;
    } else if (viewerIsRequester) {
        const paymentInfoMayBeShown = ["awaiting_payment", "payment_sent", "completed"].includes(result.status)
            || (result.status === "disputed" && ["awaiting_payment", "payment_sent"].includes(request.disputedFromStatus));
        if (!paymentInfoMayBeShown && result.agreementSnapshot) result.agreementSnapshot = { ...result.agreementSnapshot, paymentInstructions: "" };
    }
    delete result.deliveryAudit;
    delete result.messageVersion;
    if (isDelivery(request)) {
        const stage = deliveryStage(request);
        if (!viewerIsRequester && !(viewerIsParty && hasPickup(stage))) {
            delete result.dropoff;
            delete result.dropoffLocation;
            if (result.agreementSnapshot) {
                const { dropoff: _dropoff, ...agreement } = result.agreementSnapshot;
                result.agreementSnapshot = agreement;
            }
        }
        if (!viewerIsRequester) delete result.lastCancellation;
        if (viewerIsParty && stage) {
            result.deliveryStage = stage;
            result.deliveryVersion = request.deliveryVersion ?? 0;
            result.pickupRadiusMeters = pickupRadius();
        } else {
            delete result.deliveryStage;
            delete result.deliveryVersion;
            delete result.deliveryMilestones;
            delete result.deliveryUndoUntil;
            delete result.deliveryCorrection;
            delete result.progressHistory;
        }
        if (status === "open") result.deliveryPreview = deliveryPreview(request);
    }
    return result;
}

class DBController {
    constructor(binding) {
        if (!binding) throw new Error("The Cloudflare D1 binding is required.");
        this.client = new D1DocumentClient(binding);
        this.connectionPromise = null;
    }

    async connect() {
        this.connectionPromise ??= this.client.connect();
        await this.connectionPromise;
        this.db = this.client.db();
        this.requests = this.db.collection("requests");
        this.users = this.db.collection("users");
        this.messages = this.db.collection("messages");
        this.notifications = this.db.collection("notifications");
        this.feedback = this.db.collection("feedback");
        this.reviews = this.db.collection("questReviews");
        this.reviewReports = this.db.collection("reviewReports");
        this.disputes = this.db.collection("disputes");
        this.reports = this.db.collection("userReports");
        this.adminAudit = this.db.collection("adminAudit");
        this.questModerationCases = this.db.collection("questModerationCases");
        this.images = this.db.collection("images");
        this.imageStorage = this.db.collection("imageStorage");
        this.recentUserSearches = this.db.collection("recentUserSearches");
        this.recommendationImpressions = this.db.collection("recommendationImpressions");

        await this.users.createIndex({ kerb: 1 }, { unique: true });
        await this.users.createIndex({ identityProvider: 1, externalIdentityId: 1 }, { unique: true, partialFilterExpression: { externalIdentityId: { $type: "string" } }, name: "external_identity" });
        await this.users.createIndex({ kerbSearch: 1 }, { name: "user_kerb_search" });
        await this.users.createIndex({ namePrefixes: 1 }, { name: "user_name_prefix_search" });
        await this.users.createIndex({ lastActiveAt: -1, createdAt: -1 }, { name: "user_discovery_activity" });
        await this.users.createIndex({ blockedUserIds: 1 }, { name: "user_blocked_by" });
        await this.users.createIndex({ blocked: 1 }, { name: "user_legacy_blocked_by" });
        await this.recentUserSearches.createIndex({ viewerId: 1, selectedAt: -1 }, { name: "recent_user_searches" });
        await this.recentUserSearches.createIndex({ viewerId: 1, targetKerb: 1 }, { unique: true, name: "recent_user_search_unique" });
        await this.recentUserSearches.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "recent_user_search_expiry" });
        await this.recommendationImpressions.createIndex({ viewerId: 1, candidateId: 1 }, { unique: true, name: "recommendation_impression_unique" });
        await this.recommendationImpressions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "recommendation_impression_expiry" });
        await this.requests.createIndex({ requester: 1, createdAt: -1 });
        await this.requests.createIndex({ requesterId: 1, createdAt: -1 });
        await this.requests.createIndex({ helperId: 1, status: 1 });
        await this.requests.createIndex({ requester: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } }, name: "request_idempotency" });
        await this.requests.createIndex({ requesterId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" }, requesterId: { $type: "objectId" } }, name: "request_idempotency_by_user" });
        await this.requests.createIndex({ helper: 1, status: 1 });
        await this.requests.createIndex({ expiresAt: 1, status: 1 });
        await this.requests.createIndex({ status: 1, completedAt: 1, paymentConfirmedAt: 1 });
        await this.requests.createIndex({ status: 1, expirationGraceUntil: 1, deletedAt: 1 });
        await this.notifications.createIndex({ kerb: 1, createdAt: -1 });
        await this.notifications.createIndex({ userId: 1, createdAt: -1 });
        await this.notifications.createIndex({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } }, name: "notification_dedupe" });
        await this.reviews.createIndex({ questId: 1, reviewer: 1 }, { unique: true });
        await this.reviews.createIndex({ questId: 1, reviewerId: 1 }, { unique: true, partialFilterExpression: { reviewerId: { $type: "objectId" } }, name: "review_once_by_user" });
        await this.reviews.createIndex({ publicationStatus: 1, targetId: 1, createdAt: -1 });
        await this.reviewReports.createIndex({ status: 1, createdAt: 1 });
        await this.reviewReports.createIndex({ reviewId: 1, reporterId: 1 }, { unique: true, partialFilterExpression: { reporterId: { $type: "objectId" } }, name: "review_report_once_by_user" });
        await this.disputes.createIndex({ status: 1, createdAt: 1 });
        await this.reports.createIndex({ status: 1, createdAt: 1 });
        await this.questModerationCases.createIndex({ status: 1, createdAt: 1 });
        await this.questModerationCases.createIndex({ questId: 1, createdAt: -1 });
        await this.adminAudit.createIndex({ createdAt: -1 });
        await this.images.createIndex({ ownerId: 1, createdAt: -1 });
        await this.images.createIndex({ requestId: 1, purpose: 1 });
        await this.images.createIndex({ requestId: 1, createdAt: 1 });
        await this.imageStorage.updateOne({ _id: "global-image-storage" }, { $setOnInsert: { bytes: 0 } }, { upsert: true });
        await Promise.all([
            this.requests.updateMany({ imageUrl: /^data:image\//i }, { $unset: { imageUrl: "" } }),
            this.requests.updateMany({ "completionReceipt.imageUrl": /^data:image\//i }, { $unset: { "completionReceipt.imageUrl": "" } }),
        ]);
        await this.initializeIdentitySchema();
        await this.initializeDiscoverySchema();
    }

    async close() {
        await this.client.close();
    }

    async ping() {
        if (!this.db) throw new Error("Database has not been initialized.");
        await this.db.command({ ping: 1 }, { maxTimeMS: 3000 });
        return true;
    }

    async storeSanitizedImage(owner, purpose, sanitized) {
        const identity = actorIdentity(owner);
        if (!schemas.objectId(identity.userId) || !["quest", "completion", "message", "profile"].includes(purpose)) throw new Error("Invalid image owner or purpose.");
        const ownerId = new ObjectId(identity.userId);
        const imageId = new ObjectId();
        const now = new Date();
        const image = {
            _id: imageId, ownerId, ownerKerb: identity.kerb, purpose, requestId: null,
            format: sanitized.format, mimeType: sanitized.mimeType, width: sanitized.width,
            height: sanitized.height, size: sanitized.size, bytes: sanitized.buffer, createdAt: now,
        };
        return this.client.withSession(session => session.withTransaction(async () => {
            const userQuota = await this.users.updateOne({
                _id: ownerId,
                $expr: { $lte: [{ $add: [{ $ifNull: ["$imageStorageBytes", 0] }, sanitized.size] }, MAX_USER_IMAGE_STORAGE_BYTES] },
            }, { $inc: { imageStorageBytes: sanitized.size } }, { session });
            if (!userQuota.matchedCount) throw imageStorageLimitError("Your saved image storage is full. Remove old images or try a smaller file.");
            const globalQuota = await this.imageStorage.updateOne({ _id: "global-image-storage", bytes: { $lte: MAX_GLOBAL_IMAGE_STORAGE_BYTES - sanitized.size } }, { $inc: { bytes: sanitized.size } }, { session });
            if (!globalQuota.matchedCount) throw imageStorageLimitError("SideQuest image storage is temporarily full. Please try again later.");
            await this.images.insertOne(image, { session });
            return { id: String(imageId), url: `/api/images/${imageId}`, format: image.format, mimeType: image.mimeType, size: image.size, width: image.width, height: image.height };
        }));
    }

    async getOwnedImage(id, owner, purpose) {
        if (!schemas.objectId(id)) return null;
        const identity = actorIdentity(owner);
        return this.images.findOne({ _id: new ObjectId(id), ownerId: new ObjectId(identity.userId), purpose });
    }

    async getImageForViewer(id, viewer) {
        if (!schemas.objectId(id)) return null;
        const image = await this.images.findOne({ _id: new ObjectId(id) });
        if (!image) return null;
        const identity = actorIdentity(viewer);
        const isOwner = image.ownerId && schemas.objectId(identity.userId) && String(image.ownerId) === identity.userId;
        if (isOwner) return image;
        if (image.purpose === "profile") {
            const profileOwner = await this.users.findOne({ $or: [{ pfp: image._id }, { banner: image._id }] }, { projection: { kerb: 1 } });
            if (!profileOwner || await this.isBlockedEitherWay(viewer, profileOwner.kerb)) return null;
            return image;
        }
        const moderatorKerbs = new Set([...(process.env.ADMIN_KERBS ?? "").split(","), ...(process.env.MODERATOR_KERBS ?? "").split(",")].map(value => value.trim()).filter(Boolean));
        if ((viewer?.roles ?? []).some(role => ["admin", "moderator"].includes(role)) || moderatorKerbs.has(identity.kerb)) {
            const openCase = await this.questModerationCases.findOne({ questId: image.requestId, status: "open", imageNeedsReview: true });
            if (openCase && image.purpose === "quest") return image;
        }
        if (!image.requestId) return null;
        const quest = await this.getQuestForViewer(String(image.requestId), viewer);
        if (!quest) return null;
        const referenceIds = image.purpose === "quest"
            ? (Array.isArray(quest.imageIds) ? quest.imageIds : quest.imageId ? [quest.imageId] : [])
            : [quest.completionReceipt?.imageId].filter(Boolean);
        if (image.purpose === "message") {
            if (!quest.helper || ![quest.requester, quest.helper].includes(actorKerb(viewer))) return null;
            const linkedMessage = await this.messages.findOne({ requestId: quest._id, imageIds: image._id,
                ...(isDelivery(quest) && quest.acceptedAt ? { createdAt: { $gte: new Date(quest.acceptedAt) } } : {}) }, { projection: { _id: 1 } });
            return linkedMessage ? image : null;
        }
        return referenceIds.some(referenceId => String(referenceId) === String(image._id)) ? image : null;
    }

    async cleanupUnattachedImages(now = new Date()) {
        const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const oldImages = await this.images.find({ requestId: null, createdAt: { $lt: cutoff } }, { projection: { _id: 1, ownerId: 1, size: 1 } }).limit(100).toArray();
        let removed = 0;
        for (const image of oldImages) {
            const deleted = await this.client.withSession(session => session.withTransaction(async () => {
                const result = await this.images.deleteOne({ _id: image._id, requestId: null }, { session });
                if (!result.deletedCount) return false;
                await this.users.updateOne({ _id: image.ownerId }, { $inc: { imageStorageBytes: -image.size } }, { session });
                await this.imageStorage.updateOne({ _id: "global-image-storage" }, { $inc: { bytes: -image.size } }, { session });
                return true;
            }));
            if (deleted) removed += 1;
        }
        return removed;
    }

    async initializeIdentitySchema() {
        await this.users.updateMany({ identityProvider: { $exists: false } }, { $set: { identityProvider: "local", externalIdentityId: null, verifiedUniversityIdentityId: null, identityVerificationStatus: "unverified" } });
        const users = await this.users.find({ kerb: { $type: "string" } }, { projection: { _id: 1, kerb: 1 } }).toArray();
        const operations = new Map([
            [this.requests, []], [this.reviews, []], [this.disputes, []], [this.reports, []],
            [this.messages, []], [this.notifications, []], [this.feedback, []], [this.adminAudit, []],
        ]);
        const add = (collection, field, idField, userId, kerb) => operations.get(collection).push({
            updateMany: {
                filter: { [field]: kerb, $or: [{ [idField]: { $exists: false } }, { [idField]: null }] },
                update: { $set: { [idField]: userId } },
            },
        });
        for (const user of users) {
            if (!user.kerb) continue;
            add(this.requests, "requester", "requesterId", user._id, user.kerb);
            add(this.requests, "helper", "helperId", user._id, user.kerb);
            add(this.reviews, "reviewer", "reviewerId", user._id, user.kerb);
            add(this.reviews, "target", "targetId", user._id, user.kerb);
            add(this.disputes, "reporter", "reporterId", user._id, user.kerb);
            add(this.disputes, "requester", "requesterId", user._id, user.kerb);
            add(this.disputes, "completer", "completerId", user._id, user.kerb);
            add(this.reports, "reporter", "reporterId", user._id, user.kerb);
            add(this.reports, "subject", "subjectId", user._id, user.kerb);
            add(this.messages, "sender", "senderId", user._id, user.kerb);
            add(this.notifications, "kerb", "userId", user._id, user.kerb);
            add(this.feedback, "kerb", "userId", user._id, user.kerb);
            add(this.adminAudit, "admin", "adminId", user._id, user.kerb);
            add(this.adminAudit, "target", "targetId", user._id, user.kerb);
        }
        await Promise.all([...operations].filter(([, writes]) => writes.length).map(([collection, writes]) => collection.bulkWrite(writes, { ordered: false })));
    }

    async initializeDiscoverySchema() {
        const users = this.users.find({ kerb: { $type: "string" }, $or: [{ kerbSearch: { $exists: false } }, { namePrefixes: { $exists: false } }, { publicDiscoveryEnabled: { $exists: false } }, { personalizedRecommendationsEnabled: { $exists: false } }, { interests: { $exists: false } }, { campusRegion: { $exists: false } }] }, { projection: { kerb: 1, name: 1, kerbSearch: 1, namePrefixes: 1, publicDiscoveryEnabled: 1, personalizedRecommendationsEnabled: 1, interests: 1, campusRegion: 1 } });
        const operations = [];
        for await (const user of users) {
            const set = {};
            if (user.kerbSearch === undefined) set.kerbSearch = normalizeSearchQuery(user.kerb);
            if (user.namePrefixes === undefined) set.namePrefixes = namePrefixes(user.name);
            if (user.publicDiscoveryEnabled === undefined) set.publicDiscoveryEnabled = true;
            if (user.personalizedRecommendationsEnabled === undefined) set.personalizedRecommendationsEnabled = true;
            if (user.interests === undefined) set.interests = [];
            if (user.campusRegion === undefined) set.campusRegion = null;
            operations.push({ updateOne: { filter: { _id: user._id }, update: { $set: set } } });
        }
        for (let index = 0; index < operations.length; index += 500) await this.users.bulkWrite(operations.slice(index, index + 500), { ordered: false });
    }

    async userIsSuspended(actor, now = new Date(), session) {
        const identity = actorIdentity(actor);
        const selector = schemas.objectId(identity.userId) ? { _id: new ObjectId(identity.userId) } : { kerb: identity.kerb };
        const user = await this.users.findOne(selector, { projection: { moderationStatus: 1, suspendedUntil: 1 }, session });
        return user?.moderationStatus === "permanently_suspended"
            || (user?.moderationStatus === "suspended" && (!user.suspendedUntil || user.suspendedUntil > now));
    }

    async isBlockedEitherWay(first, second, session) {
        const firstIdentity = actorIdentity(first);
        const secondIdentity = actorIdentity(second);
        const selector = identity => schemas.objectId(identity.userId) ? { _id: new ObjectId(identity.userId) } : { kerb: identity.kerb };
        const [firstUser, secondUser] = await Promise.all([
            this.users.findOne(selector(firstIdentity), { session, projection: { kerb: 1, blocked: 1, blockedUserIds: 1 } }),
            this.users.findOne(selector(secondIdentity), { session, projection: { kerb: 1, blocked: 1, blockedUserIds: 1 } }),
        ]);
        if (!firstUser || !secondUser) return false;
        return Boolean(
            (firstUser.blockedUserIds ?? []).some(id => String(id) === String(secondUser._id))
            || (secondUser.blockedUserIds ?? []).some(id => String(id) === String(firstUser._id))
            || (firstIdentity.kerb && (firstUser.blocked ?? []).includes(secondIdentity.kerb))
            || (secondIdentity.kerb && (secondUser.blocked ?? []).includes(firstIdentity.kerb))
        );
    }

    async getAllRequests(viewer) {
        const found = await this.requests.find({ deletedAt: null }).sort({ createdAt: -1 }).toArray();
        const visible = [];
        for (const request of found) {
            const status = normalizeQuestStatus(request.status);
            const party = viewer && (matchesIdentity(request, viewer, "requesterId", "requester") || matchesIdentity(request, viewer, "helperId", "helper"));
            if (!party && (request.moderationStatus ?? "approved") !== "approved") continue;
            if (status !== "open" && !party) continue;
            if (status === "open" && requestExpiry(request) <= Date.now()) continue;
            if (!party && viewer && request.requester && await this.isBlockedEitherWay(viewer, { userId: request.requesterId ? String(request.requesterId) : "", kerb: request.requester })) continue;
            visible.push(publicQuest(request, viewer, Boolean(party)));
        }
        return visible;
    }

    async postRequest(request) {
        const requesterId = schemas.objectId(request.requesterId ?? "") ? new ObjectId(request.requesterId) : null;
        const ownerFilter = requesterId ? { $or: [{ requesterId }, { requesterId: { $in: [null] }, requester: request.requester }] } : { requester: request.requester };
        const previous = await this.requests.findOne({ $and: [ownerFilter, { idempotencyKey: request.idempotencyKey }] });
        if (previous) return previous.payloadFingerprint === request.payloadFingerprint ? { ...previous, duplicate: true } : { conflict: true };
        const now = new Date();
        const rewardCents = request.rewardCents;
        try {
            return await this.client.withSession(session => session.withTransaction(async () => {
                const userSelector = requesterId ? { _id: requesterId } : { kerb: request.requester };
                const user = await this.users.findOneAndUpdate(userSelector, { $inc: { questActivityVersion: 1 } }, { session, returnDocument: "after" });
                if (!user || user.moderationStatus === "permanently_suspended" || (user.moderationStatus === "suspended" && (!user.suspendedUntil || user.suspendedUntil > now))) return null;
                const { moderationHistoryEntry, ...questRequest } = request;
                const document = {
                    ...questRequest,
                    requesterId: user._id,
                    ...(Array.isArray(request.imageIds) ? { imageIds: request.imageIds.map(id => new ObjectId(id)) } : {}),
                    ...(request.imageId ? { imageId: new ObjectId(request.imageId) } : {}),
                    pay: rewardCents / 100,
                    helper: null,
                    status: "open",
                    moderationStatus: request.moderationStatus ?? "approved",
                    moderationPolicyVersion: request.moderationPolicyVersion ?? null,
                    moderationSource: request.moderationSource ?? "legacy",
                    moderationCategories: request.moderationCategories ?? [],
                    moderationSignals: request.moderationSignals ?? [],
                    moderationHistory: moderationHistoryEntry ? [moderationHistoryEntry] : [],
                    moderationMessage: request.moderationStatus === "pending_review" ? moderationMessage("pending_review") : null,
                    createdAt: now,
                    expiresAt: new Date(Date.parse(request.end)),
                    statusHistory: [{ from: null, to: "open", by: request.requester, at: now }],
                };
                const { insertedId } = await this.requests.insertOne(document, { session });
                if (document.moderationStatus === "pending_review") {
                    await this.questModerationCases.insertOne({ questId: insertedId, requesterId: user._id, requester: request.requester, status: "open", policyVersion: document.moderationPolicyVersion, categories: document.moderationCategories, signals: document.moderationSignals, imageNeedsReview: Boolean(request.imageIds?.length || request.imageId), createdAt: now, resolvedAt: null }, { session });
                }
                const imageIds = Array.isArray(request.imageIds) ? request.imageIds : request.imageId ? [request.imageId] : [];
                if (imageIds.length) {
                    const imageObjectIds = imageIds.map(id => new ObjectId(id));
                    const attached = await this.images.updateMany({ _id: { $in: imageObjectIds }, ownerId: user._id, purpose: "quest", requestId: null }, { $set: { requestId: insertedId } }, { session });
                    if (attached.modifiedCount !== imageObjectIds.length) throw new Error("One or more quest photos are no longer available.");
                }
                return { ...document, _id: insertedId };
            }));
        } catch (error) {
            if (error?.code !== 11000 || error?.keyPattern?.idempotencyKey == null) throw error;
            const duplicate = await this.requests.findOne({ $and: [ownerFilter, { idempotencyKey: request.idempotencyKey }] });
            if (!duplicate) throw error;
            return duplicate.payloadFingerprint === request.payloadFingerprint ? { ...duplicate, duplicate: true } : { conflict: true };
        }
    }

    async updateOpenRequest(id, requester, changes) {
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(requester, "requesterId", "requester")] });
        const now = Date.now();
        const status = normalizeQuestStatus(quest?.status);
        const wasExpired = status === "expired" || (status === "open" && requestExpiry(quest) <= now);
        const withinGrace = wasExpired && (quest.expirationGraceUntil ? new Date(quest.expirationGraceUntil).getTime() : expirationGraceDeadline(requestExpiry(quest))) > now;
        if (!quest || quest.moderationStatus === "pending_review" || !((status === "open" && !wasExpired) || (withinGrace && !quest.helper))) return null;
        const filter = { $and: [{ _id: quest._id, deletedAt: null, status: quest.status }, identityClause(requester, "requesterId", "requester")] };
        if (quest.end != null) filter.end = quest.end;
        else if (quest.expiresAt) filter.expiresAt = quest.expiresAt;
        else if (quest.createdAt) filter.createdAt = quest.createdAt;
        const { moderationHistoryEntry, ...questChanges } = changes;
        const set = { ...questChanges, ...(wasExpired ? { status: "open" } : {}) };
        const update = { $set: set };
        if (moderationHistoryEntry) update.$push = { moderationHistory: moderationHistoryEntry };
        if (wasExpired) {
            update.$unset = { expiredAt: "", expirationGraceUntil: "", archivedAt: "" };
            update.$push = { ...(update.$push ?? {}), statusHistory: { from: "expired", to: "open", by: actorKerb(requester), byId: schemas.objectId(actorIdentity(requester).userId) ? new ObjectId(actorIdentity(requester).userId) : null, reason: "requester_extended_deadline", at: new Date() } };
        }
        if (changes.moderationStatus === "approved") update.$set.moderationMessage = null;
        return this.client.withSession(session => session.withTransaction(async () => {
            const saved = await this.requests.findOneAndUpdate(filter, update, { returnDocument: "after", session });
            if (saved && changes.moderationStatus === "pending_review") {
                await this.questModerationCases.updateMany({ questId: quest._id, status: "open" }, { $set: { status: "superseded", resolvedAt: new Date() } }, { session });
                await this.questModerationCases.insertOne({ questId: quest._id, requesterId: quest.requesterId, requester: quest.requester, status: "open", policyVersion: changes.moderationPolicyVersion, categories: changes.moderationCategories ?? [], signals: changes.moderationSignals ?? [], imageNeedsReview: false, createdAt: new Date(), resolvedAt: null }, { session });
            } else if (saved && changes.moderationStatus === "approved") {
                await this.questModerationCases.updateMany({ questId: quest._id, status: "open" }, { $set: { status: "superseded", resolvedAt: new Date() } }, { session });
            }
            return saved;
        }));
    }

    async extendExpiredQuest(id, requester, end) {
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(requester, "requesterId", "requester")] });
        const questStatus = normalizeQuestStatus(quest?.status);
        const graceUntil = quest?.expirationGraceUntil ? new Date(quest.expirationGraceUntil).getTime() : expirationGraceDeadline(requestExpiry(quest ?? {}));
        const deadlineAlreadyPassed = quest && requestExpiry(quest) <= Date.now();
        if (!quest || !(["expired", "open"].includes(questStatus) && deadlineAlreadyPassed) || quest.helper || graceUntil <= Date.now() || Date.parse(end) <= Date.now()) return null;
        return this.updateOpenRequest(id, requester, { end, expiresAt: new Date(end) });
    }

    async connectRequest(id, helper) {
        const helperKerb = actorKerb(helper);
        const helperId = actorIdentity(helper).userId;
        const requestId = new ObjectId(id);
        const candidate = await this.requests.findOne({ _id: requestId, deletedAt: null });
        const now = new Date();
        if (!candidate || (candidate.moderationStatus ?? "approved") !== "approved" || (candidate.requester === helperKerb && (!candidate.requesterId || String(candidate.requesterId) === helperId)) || !canAccept(candidate.status, requestExpiry(candidate), now.getTime())) return null;
        let result;
        try {
            result = await this.client.withSession(session => session.withTransaction(async () => {
                const helperSelector = schemas.objectId(helperId) ? { _id: new ObjectId(helperId) } : { kerb: helperKerb };
                const helperUser = await this.users.findOneAndUpdate(helperSelector, { $inc: { questActivityVersion: 1 } }, { session, returnDocument: "after" });
                if (!helperUser || helperUser.moderationStatus === "permanently_suspended" || (helperUser.moderationStatus === "suspended" && (!helperUser.suspendedUntil || helperUser.suspendedUntil > new Date()))) return null;
                if (candidate.requesterId && String(candidate.requesterId) === String(helperUser._id)) return null;
                if (await this.isBlockedEitherWay({ userId: candidate.requesterId ? String(candidate.requesterId) : "", kerb: candidate.requester }, { userId: String(helperUser._id), kerb: helperKerb }, session)) return null;
                const activeQuests = await this.requests.find({ $and: [
                    identityClause({ userId: String(helperUser._id), kerb: helperKerb }, "helperId", "helper"),
                    { status: { $in: ACTIVE_ACCEPTED_QUEST_STATES } },
                    { deletedAt: null },
                ] }, { session }).limit(MAX_ACTIVE_ACCEPTED_QUESTS).toArray();
                if (activeQuests.length >= MAX_ACTIVE_ACCEPTED_QUESTS) {
                    const limitError = new Error("Active accepted quest limit reached.");
                    limitError.code = "ACTIVE_QUEST_LIMIT";
                    throw limitError;
                }
                const acceptanceTime = new Date();
                const filter = { _id: requestId, helper: null, deletedAt: null, moderationStatus: { $in: ["approved", null] } };
                if (candidate.end != null) filter.end = { $gt: acceptanceTime.toISOString() };
                if (candidate.expiresAt) filter.expiresAt = { $gt: acceptanceTime };
                if (candidate.end == null && !candidate.expiresAt && candidate.createdAt) filter.createdAt = candidate.createdAt;
                else if (candidate.createdAt) filter.createdAt = candidate.createdAt;
                if (candidate.status == null) filter.status = { $in: [null, 0, "open"] };
                else filter.status = candidate.status;
                const snapshot = {
                    title: candidate.title ?? candidate.description,
                    description: candidate.description,
                    category: candidate.category,
                    rewardCents: Number.isSafeInteger(candidate.rewardCents) ? candidate.rewardCents : Math.round(Number(candidate.pay ?? 0) * 100),
                    pickup: candidate.pickup ?? "",
                    dropoff: candidate.dropoff ?? "",
                    start: candidate.start ?? null,
                    deadline: candidate.end ?? null,
                    acceptedAt: acceptanceTime,
                    paymentMethod: PAYMENT_METHODS.includes(candidate.paymentMethod)
                        ? candidate.paymentMethod
                        : PAYMENT_METHODS.includes(helperUser?.preferredPaymentMethod) ? helperUser.preferredPaymentMethod : null,
                    paymentInstructions: sanitizeText(helperUser?.paymentInstructions, 160),
                };
                const updated = await this.requests.findOneAndUpdate(filter, {
                    $set: { helper: helperKerb, helperId: helperUser._id, status: "in_progress", questStage: 0, acceptedAt: acceptanceTime, agreementSnapshot: snapshot, locationSharingEnabled: false,
                        ...(isDelivery(candidate) ? { deliveryStage: "accepted", deliveryMilestones: { accepted: acceptanceTime } } : {}) },
                    ...(isDelivery(candidate) ? { $inc: { deliveryVersion: 1 } } : {}),
                    $unset: { helperLocation: "" },
                    $push: {
                        statusHistory: { from: "open", to: "in_progress", by: helperKerb, at: acceptanceTime },
                        ...(isDelivery(candidate) ? { deliveryAudit: { assignment: acceptanceTime, action: "accept", from: null, to: "accepted", by: helperKerb, at: acceptanceTime } } : {}),
                    },
                }, { session, returnDocument: "after" });
                if (updated && isDelivery(updated)) {
                    await this.addNotificationOnce({ userId: String(updated.requesterId ?? ""), kerb: updated.requester },
                        { type: "accepted", title: "Quest accepted", message: "Your delivery quest has been accepted.", requestId: id },
                        `delivery:${id}:${acceptanceTime.getTime()}:accepted`, session);
                }
                return updated;
            }));
        } catch (error) {
            if (error?.code === "ACTIVE_QUEST_LIMIT") return { limitReached: true, limit: MAX_ACTIVE_ACCEPTED_QUESTS };
            throw error;
        }
        return result;
    }

    async reconcileQuestLifecycle(now = new Date()) {
        await this.client.database.cleanupLiveLocations(now.getTime() - 10 * 60 * 1000);
        const candidates = await this.requests.find({ status: { $in: ["open", 0, null] }, helper: null, deletedAt: null }, {
            projection: { _id: 1, requester: 1, requesterId: 1, status: 1, end: 1, expiresAt: 1, createdAt: 1 },
        }).toArray();
        let newlyExpired = 0;
        for (const quest of candidates) {
            const deadline = requestExpiry(quest);
            if (!Number.isFinite(deadline) || deadline > now.getTime()) continue;
            const expiredAt = new Date(deadline);
            const filter = { _id: quest._id, status: quest.status ?? { $in: [null, 0] }, helper: null, deletedAt: null };
            if (quest.end != null) filter.end = quest.end;
            else if (quest.expiresAt) filter.expiresAt = quest.expiresAt;
            else if (quest.createdAt) filter.createdAt = quest.createdAt;
            const result = await this.requests.updateOne(filter, {
                $set: { status: "expired", expiredAt, expirationGraceUntil: new Date(expirationGraceDeadline(deadline)) },
                $push: { statusHistory: { from: "open", to: "expired", by: "system", reason: "deadline_passed", at: now } },
            });
            if (result.modifiedCount) newlyExpired += 1;
        }

        const expiredQuests = await this.requests.find({ status: "expired", helper: null, deletedAt: null }).toArray();
        for (const quest of expiredQuests) {
            const cancellationExpiry = quest.lastCancellation?.role === "acceptor";
            const cancellationAt = quest.lastCancellation?.at ? new Date(quest.lastCancellation.at).getTime() : null;
            await this.addNotificationOnce(quest.requesterId ? { userId: String(quest.requesterId), kerb: quest.requester } : quest.requester, {
                type: "expired", title: "Quest expired", message: cancellationExpiry
                    ? `The acceptor cancelled after the deadline. Your quest has expired: “${quest.title ?? quest.description}”.`
                    : `Your quest “${quest.title ?? quest.description}” has expired. Extend the deadline within 24 hours to make it available again.`, requestId: String(quest._id),
            }, cancellationExpiry && Number.isFinite(cancellationAt) ? `quest-cancel:${quest._id}:${cancellationAt}` : `quest-expired:${quest._id}`);
        }

        let archived = 0;
        for (const quest of expiredQuests) {
            const graceUntil = quest.expirationGraceUntil ? new Date(quest.expirationGraceUntil).getTime() : expirationGraceDeadline(requestExpiry(quest));
            if (!shouldArchiveExpiredQuest(quest.status, graceUntil, now.getTime(), {
                hasObligation: Boolean(quest.paymentSentAt || quest.paymentConfirmedAt || quest.requesterApprovedAt || quest.completionSubmission || quest.completionReceipt),
                hasDispute: Boolean(quest.disputeOpenedAt),
                completed: normalizeQuestStatus(quest.status) === "completed",
            })) continue;
            const filter = { _id: quest._id, status: "expired", helper: null, deletedAt: null, disputeOpenedAt: null };
            if (quest.expirationGraceUntil) filter.expirationGraceUntil = quest.expirationGraceUntil;
            if (quest.end != null) filter.end = quest.end;
            else if (quest.expiresAt) filter.expiresAt = quest.expiresAt;
            const result = await this.requests.updateOne(filter, { $set: { deletedAt: now, archivedAt: now, deletionReason: "expired_after_grace" } });
            if (result.modifiedCount) archived += 1;
        }
        return { newlyExpired, archived };
    }

    async updateQuestStage(id, helper, stage) {
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(helper, "helperId", "helper")] });
        if (!quest || isDelivery(quest) || normalizeQuestStatus(quest.status) !== "in_progress") return null;
        const nextStage = stage === "started" ? 1 : stage === "picked_up" ? 2 : null;
        if (nextStage == null || nextStage !== (quest.questStage ?? 0) + 1) return null;
        const now = new Date();
        const result = await this.requests.updateOne({ $and: [{ _id: quest._id, status: quest.status, questStage: quest.questStage ?? null }, identityClause(helper, "helperId", "helper")] }, {
            $set: { questStage: nextStage, lastProgressAt: now },
            $push: { progressHistory: { stage, by: actorKerb(helper), byId: schemas.objectId(actorIdentity(helper).userId) ? new ObjectId(actorIdentity(helper).userId) : null, at: now } },
        });
        return result.modifiedCount ? quest : null;
    }

    async updateDelivery(id, actor, input) {
        const { action, version, operationId, confirmed, proximityAcknowledged, location, reason } = input;
        const result = await this.client.withSession(session => session.withTransaction(async () => {
            const quest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null }, { session });
            const requester = matchesIdentity(quest, actor, "requesterId", "requester");
            const helper = matchesIdentity(quest, actor, "helperId", "helper");
            const stage = deliveryStage(quest);
            const status = normalizeQuestStatus(quest?.status);
            if (!stage || (!helper && !requester)) return { error: 403 };
            const duplicate = (quest.deliveryAudit ?? []).some(event => event.operationId === operationId && event.by === actorKerb(actor) && String(event.assignment ?? "") === String(quest.acceptedAt ?? ""));
            if (duplicate) return { quest: publicQuest(quest, actor, true) };
            if ((quest.deliveryVersion ?? 0) !== version) return { error: 409 };
            const now = new Date();
            const pending = quest.deliveryCorrection?.state === "pending";
            const next = STAGES[STAGES.indexOf(stage) + 1];
            const back = BACK[stage];
            let target = stage;
            let correction = quest.deliveryCorrection ?? null;
            let notification;
            const currentMilestones = quest.deliveryMilestones ?? { accepted: quest.acceptedAt, [stage]: quest.lastProgressAt ?? quest.acceptedAt };
            const milestones = { ...currentMilestones };
            let undoUntil = null;
            if (helper && !pending && status === "in_progress" && action === "advance" && next) {
                if (["picked_up", "delivered"].includes(next) && confirmed !== true) return { error: 422, message: "Confirm the physical milestone first." };
                if (next === "picked_up" && location && Number.isFinite(location.accuracy) && location.accuracy >= 0 && location.accuracy <= pickupRadius()
                    && schemas.latitude(location.lat) && schemas.longitude(location.lng)) {
                    const distance = distanceMeters(location, quest.pickupLocation);
                    if (distance != null && distance - location.accuracy > pickupRadius() && proximityAcknowledged !== true) {
                        return { error: 422, message: "Your location appears far from pickup. Confirm again only if you collected the item.", proximityWarning: true };
                    }
                }
                target = next;
                if (BACK[target]) undoUntil = new Date(now.getTime() + UNDO_MS);
                notification = ["Delivery update", LABELS[STAGES.indexOf(target)] + (target === "delivered" ? ". Please confirm completion." : ".")];
            } else if (helper && !pending && status === "in_progress" && back && (action === "back" || (action === "undo" && quest.deliveryUndoUntil > now))) {
                target = back;
                notification = ["Delivery status corrected", `Current stage: ${LABELS[STAGES.indexOf(target)]}.`];
            } else if (helper && !pending && action === "request_correction"
                && ((stage === "picked_up" && status === "in_progress") || (stage === "delivered" && status === "pending_review"))
                && reason) {
                correction = { state: "pending", stage, reason, requestedAt: now };
                notification = ["Delivery correction requested", "Your deliverer requested a correction. Open the quest to review it."];
            } else if (requester && pending && ["in_progress", "pending_review"].includes(status) && ["approve_correction", "decline_correction"].includes(action)) {
                const approved = action === "approve_correction";
                correction = { ...correction, state: approved ? "approved" : "declined", resolvedAt: now };
                if (approved) target = stage === "delivered" ? "heading_to_dropoff" : "arrived_at_pickup";
                notification = ["Delivery correction reviewed", approved ? "The requester approved the correction." : "The requester declined the correction. Open the quest to report a problem if needed."];
            } else return { error: 409, message: "This action is not available at the current delivery stage. The latest status has been loaded." };

            if (target !== stage) {
                if (STAGES.indexOf(target) < STAGES.indexOf(stage)) {
                    for (const milestone of STAGES.slice(STAGES.indexOf(target) + 1)) delete milestones[milestone];
                } else milestones[target] = now;
            }
            const set = { deliveryStage: target, deliveryMilestones: milestones, deliveryUndoUntil: undoUntil, deliveryCorrection: correction, lastProgressAt: now };
            const push = { deliveryAudit: { operationId, assignment: quest.acceptedAt ?? null, action, from: stage, to: target, by: actorKerb(actor), at: now, ...(action === "request_correction" ? { reason } : {}) } };
            const unset = {};
            if (target === "delivered" && stage !== target) {
                set.status = "pending_review";
                set.completionSubmission = { description: "The deliverer confirmed delivery.", submittedAt: now };
                set.locationSharingEnabled = false;
                unset.helperLocation = "";
                push.statusHistory = { from: status, to: set.status, by: actorKerb(actor), at: now };
            } else if (stage === "delivered" && target !== stage) {
                set.status = "in_progress";
                unset.completionSubmission = "";
                push.deliveryAudit.previousSubmission = quest.completionSubmission;
                push.statusHistory = { from: status, to: set.status, by: actorKerb(actor), at: now };
            }
            const updated = await this.requests.findOneAndUpdate(
                { _id: quest._id, status: quest.status, deliveryVersion: quest.deliveryVersion ?? null, deletedAt: null },
                { $set: set, $inc: { deliveryVersion: 1 }, $push: push, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
                { session, returnDocument: "after" },
            );
            if (!updated) return { error: 409 };
            const recipient = requester ? { userId: String(quest.helperId ?? ""), kerb: quest.helper } : { userId: String(quest.requesterId ?? ""), kerb: quest.requester };
            const assignment = new Date(quest.acceptedAt ?? 0).getTime();
            // Suppress repeat forward/back notifications for the same stage of the same assignment.
            const eventKey = action === "advance" ? target : ["back", "undo"].includes(action) ? `back:${stage}` : operationId;
            await this.addNotificationOnce(recipient, { type: "delivery", title: notification[0], message: notification[1], requestId: id }, `delivery:${id}:${assignment}:${eventKey}`, session);
            return { quest: publicQuest(updated, actor, true) };
        }));
        if (result?.error === 409) {
            const current = await this.getRequestById(id);
            const stillAParty = current && (matchesIdentity(current, actor, "requesterId", "requester") || matchesIdentity(current, actor, "helperId", "helper"));
            return {
                ...result,
                message: result.message ?? (stillAParty
                    ? "Quest progress changed while you were viewing it. The latest status has been loaded."
                    : "Quest assignment changed. Reload the quest to check whether it is still available to you."),
                quest: stillAParty ? publicQuest(current, actor, true) : null,
            };
        }
        return result;
    }

    async stopQuestLocationSharingForHelper(helper) {
        return this.requests.updateMany({ $and: [
            { status: "in_progress", locationSharingEnabled: true, deletedAt: null },
            identityClause(helper, "helperId", "helper"),
        ] }, { $set: { locationSharingEnabled: false }, $unset: { helperLocation: "" } });
    }

    async updateQuestHelperLocation(id, helper, { lat, lng, accuracy = null, heading = null, speed = null }) {
        const quest = await this.requests.findOne({ $and: [
            { _id: new ObjectId(id), status: "in_progress", locationSharingEnabled: true, deletedAt: null },
            identityClause(helper, "helperId", "helper"),
        ] });
        if (!quest || !isDelivery(quest)) return null;

        const questId = documentKey(quest._id);
        const previous = await this.client.database.getLiveLocation(questId);
        const priorLocation = previous ?? quest.helperLocation ?? null;
        const nowMs = Date.now();
        if (priorLocation) {
            const age = nowMs - Number(previous?.updatedAt ?? new Date(priorLocation.updatedAt ?? 0).getTime());
            const movement = distanceMeters({ lat: Number(priorLocation.lat), lng: Number(priorLocation.lng) }, { lat, lng });
            if (Number.isFinite(movement) && movement < LOCATION_MOVEMENT_THRESHOLD_METERS && age >= 0 && age < LOCATION_WRITE_HEARTBEAT_MS) {
                return { ...quest, helperLocation: { ...priorLocation, updatedAt: new Date(previous?.updatedAt ?? priorLocation.updatedAt) } };
            }
        }

        const location = { questId, helperId: String(quest.helperId ?? actorIdentity(helper).userId), lat, lng, accuracy, heading, speed, updatedAt: nowMs };
        const saved = await this.client.database.storeLiveLocation(location, previous?.version ?? null);
        const current = saved ? location : await this.client.database.getLiveLocation(questId);
        if (!current) return null;
        return { ...quest, helperLocation: {
            lat: Number(current.lat), lng: Number(current.lng), accuracy: current.accuracy ?? null,
            heading: current.heading ?? null, speed: current.speed ?? null, updatedAt: new Date(current.updatedAt),
        } };
    }

    async updateQuestLocationSharing(id, helper, enabled) {
        if (typeof enabled !== "boolean") return null;
        const quest = await this.requests.findOne({ $and: [
            { _id: new ObjectId(id), status: "in_progress", deletedAt: null },
            identityClause(helper, "helperId", "helper"),
        ] });
        if (!quest || !isDelivery(quest)) return null;
        const update = enabled
            ? { $set: { locationSharingEnabled: true, locationSharingStartedAt: new Date() } }
            : { $set: { locationSharingEnabled: false }, $unset: { helperLocation: "" } };
        return this.requests.findOneAndUpdate({ $and: [
            { _id: new ObjectId(id), status: "in_progress", deletedAt: null },
            identityClause(helper, "helperId", "helper"),
        ] }, update, { returnDocument: "after" });
    }

    async changeQuestState({ id, actor, from, to, fields = {} }) {
        if (!canTransition(from, to)) return null;
        const quest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null });
        if (!quest || normalizeQuestStatus(quest.status) !== from) return null;
        const selector = { _id: quest._id, deletedAt: null };
        if (quest.status == null) selector.status = { $in: [null, 0] };
        else selector.status = quest.status;
        const now = new Date();
        const updated = await this.requests.findOneAndUpdate(selector, {
            $set: { ...fields, status: to },
            $push: { statusHistory: { from, to, by: actor, at: now } },
        }, { returnDocument: "after" });
        return updated;
    }

    async submitRequesterCompletion(id, requester, evidence, imageId) {
        const now = new Date();
        return this.client.withSession(session => session.withTransaction(async () => {
            const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(requester, "requesterId", "requester")] }, { session });
            if (!quest || isDelivery(quest) || normalizeQuestStatus(quest.status) !== "in_progress") return null;
            const identity = actorIdentity(requester);
            const receipt = { evidence, submittedAt: now, submittedById: quest.requesterId ?? null };
            if (imageId) {
                const image = await this.images.findOne({ _id: new ObjectId(imageId), ownerId: new ObjectId(identity.userId), purpose: "completion", requestId: null }, { session, projection: { _id: 1 } });
                if (!image) return null;
                receipt.imageId = image._id;
                const attached = await this.images.updateOne({ _id: image._id, requestId: null }, { $set: { requestId: quest._id } }, { session });
                if (!attached.modifiedCount) return null;
            }
            const updated = await this.requests.findOneAndUpdate(
                { $and: [{ _id: quest._id, status: quest.status, deletedAt: null }, identityClause(requester, "requesterId", "requester")] },
                { $set: { status: "awaiting_payment", completionReceipt: receipt, requesterApprovedAt: now, requesterApprovedById: quest.requesterId ?? null, locationSharingEnabled: false },
                    $unset: { helperLocation: "" },
                    $push: { statusHistory: { from: "in_progress", to: "awaiting_payment", by: actorKerb(requester), at: now } } },
                { returnDocument: "after", session }
            );
            if (!updated && imageId) await this.images.updateOne({ _id: new ObjectId(imageId), requestId: quest._id }, { $set: { requestId: null } }, { session });
            return updated;
        }));
    }

    async approveCompletion(id, requester) {
        const now = new Date();
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(requester, "requesterId", "requester")] });
        if (!quest || normalizeQuestStatus(quest.status) !== "pending_review" || quest.deliveryCorrection?.state === "pending") return null;
        return this.requests.findOneAndUpdate(
            { $and: [{ _id: quest._id, status: quest.status, deliveryVersion: quest.deliveryVersion ?? null, "deliveryCorrection.state": { $ne: "pending" }, deletedAt: null }, identityClause(requester, "requesterId", "requester")] },
            { $set: { status: "awaiting_payment", requesterApprovedAt: now, requesterApprovedById: quest.requesterId ?? null, locationSharingEnabled: false },
                $unset: { helperLocation: "" },
                $push: { statusHistory: { from: "pending_review", to: "awaiting_payment", by: actorKerb(requester), at: now } } },
            { returnDocument: "after" }
        );
    }

    async markPaymentSent(id, requester) {
        const now = new Date();
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(requester, "requesterId", "requester")] });
        if (!quest || normalizeQuestStatus(quest.status) !== "awaiting_payment") return null;
        return this.requests.findOneAndUpdate(
            { $and: [{ _id: quest._id, status: quest.status, deletedAt: null }, identityClause(requester, "requesterId", "requester")] },
            { $set: { status: "payment_sent", paymentSentAt: now, paymentClaimedBy: actorKerb(requester), paymentClaimedById: quest.requesterId ?? null },
                $push: { statusHistory: { from: "awaiting_payment", to: "payment_sent", by: actorKerb(requester), at: now } } },
            { returnDocument: "after" }
        );
    }

    async confirmPaymentReceived(id, helper) {
        const now = new Date();
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(helper, "helperId", "helper")] });
        if (!quest || normalizeQuestStatus(quest.status) !== "payment_sent") return null;
        return this.requests.findOneAndUpdate(
            { $and: [{ _id: quest._id, status: quest.status, deletedAt: null }, identityClause(helper, "helperId", "helper")] },
            { $set: { status: "completed", paymentConfirmedAt: now, completedAt: now, paymentConfirmedBy: actorKerb(helper), paymentConfirmedById: quest.helperId ?? null, locationSharingEnabled: false },
                $unset: { helperLocation: "" },
                $push: { statusHistory: { from: "payment_sent", to: "completed", by: actorKerb(helper), at: now } } },
            { returnDocument: "after" }
        );
    }

    async cancelQuest(id, actor, reason = "No reason provided") {
        const quest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null });
        const isRequester = matchesIdentity(quest, actor, "requesterId", "requester");
        const isHelper = matchesIdentity(quest, actor, "helperId", "helper");
        if (!quest || (!isRequester && !isHelper)) return null;
        const status = normalizeQuestStatus(quest.status);
        if (isDelivery(quest) && (hasPickup(deliveryStage(quest)) || quest.deliveryCorrection?.state === "pending")) return null;
        if (!canTransition(status, "cancelled") && !(isHelper && status === "in_progress")) return null;
        const now = new Date();
        const identity = actorIdentity(actor);
        // Progress markers only indicate the helper started moving through the
        // workflow. If they cancel before the deadline, the requester should
        // be able to find another helper. Submitted completion evidence remains
        // a protected state and is not reopened automatically.
        const helperHasDoneWork = Boolean(quest.completionSubmission || quest.completionReceipt);
        const paymentObligationExists = Boolean(quest.paymentSentAt || quest.paymentConfirmedAt || quest.requesterApprovedAt || ["pending_review", "awaiting_payment", "payment_sent"].includes(status));
        const deadline = requestExpiry(quest);
        const disposition = cancellationStatus({ isAcceptor: isHelper, status, deadline, now: now.getTime(), hasWork: helperHasDoneWork, hasObligation: paymentObligationExists, hasDispute: Boolean(quest.disputeOpenedAt) });
        const reopenStatus = isHelper && status === "in_progress" && disposition !== "cancelled" ? disposition : null;
        const targetStatus = reopenStatus ?? "cancelled";
        const cancellation = {
            role: isHelper ? "acceptor" : "requester",
            reason: sanitizeText(reason, 500) || "No reason provided",
            at: now,
            previousAcceptor: quest.helper ?? null,
            previousAcceptorId: quest.helperId ?? null,
            cancelledBy: actorKerb(actor),
            cancelledById: schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null,
            autoReopened: reopenStatus === "open",
        };
        const filter = { _id: quest._id, status: quest.status, deliveryVersion: quest.deliveryVersion ?? null, deletedAt: null, ...identityClause(actor, isHelper ? "helperId" : "requesterId", isHelper ? "helper" : "requester") };
        const update = {
            $set: { status: targetStatus, lastCancellation: cancellation, ...(targetStatus === "expired" ? { expiredAt: new Date(deadline), expirationGraceUntil: new Date(expirationGraceDeadline(deadline)) } : {}) },
            $push: { statusHistory: { from: status, to: targetStatus, by: actorKerb(actor), byId: cancellation.cancelledById, reason: cancellation.reason, previousAcceptor: cancellation.previousAcceptor, previousAcceptorId: cancellation.previousAcceptorId, at: now } },
        };
        update.$set.locationSharingEnabled = false;
        if (reopenStatus) update.$unset = { helper: "", helperId: "", acceptedAt: "", agreementSnapshot: "", questStage: "", helperLocation: "", deliveryStage: "", deliveryMilestones: "", deliveryUndoUntil: "", deliveryCorrection: "" };
        else update.$unset = { helperLocation: "" };
        if (isDelivery(quest)) {
            return this.client.withSession(session => session.withTransaction(async () => {
                const updated = await this.requests.findOneAndUpdate(filter, update, { returnDocument: "after", session });
                if (!updated) return null;
                const recipient = isHelper
                    ? { userId: String(quest.requesterId ?? ""), kerb: quest.requester }
                    : { userId: String(quest.helperId ?? ""), kerb: quest.helper };
                const type = targetStatus === "open" ? "quest_reopened" : targetStatus === "expired" ? "expired" : "cancelled";
                const message = targetStatus === "open" ? "The deliverer cancelled before pickup. Your quest is available again."
                    : targetStatus === "expired" ? "The deliverer cancelled before pickup after the deadline. Your quest has expired."
                        : "The delivery quest was cancelled.";
                await this.addNotificationOnce(recipient, { type, title: "Delivery cancelled", message, requestId: id }, `quest-cancel:${id}:${now.getTime()}`, session);
                return updated;
            }));
        }
        return this.requests.findOneAndUpdate(filter, update, { returnDocument: "after" });
    }

    async openDispute(id, reporter, reason, description, evidence) {
        return this.client.withSession(session => session.withTransaction(async () => {
            const quest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null }, { session });
            const status = quest ? normalizeQuestStatus(quest.status) : null;
            const isRequester = matchesIdentity(quest, reporter, "requesterId", "requester");
            const isHelper = matchesIdentity(quest, reporter, "helperId", "helper");
            if (!quest || (!isRequester && !isHelper) || !canTransition(status, "disputed")) return null;
            const now = new Date();
            const update = await this.requests.updateOne({ _id: quest._id, status: quest.status }, {
                $set: { status: "disputed", disputedFromStatus: status, disputeOpenedAt: now, locationSharingEnabled: false },
                $unset: { helperLocation: "" },
                $push: { statusHistory: { from: status, to: "disputed", by: actorKerb(reporter), at: now } },
            }, { session });
            if (!update.modifiedCount) return null;
            const reporterId = isRequester ? quest.requesterId : quest.helperId;
            const dispute = { questId: quest._id, requester: quest.requester, requesterId: quest.requesterId, completer: quest.helper, completerId: quest.helperId, reporter: actorKerb(reporter), reporterId, reason, description, evidence, status: "open", createdAt: now, resolvedAt: null, resolvedBy: null, adminDecision: "" };
            const { insertedId } = await this.disputes.insertOne(dispute, { session });
            return { ...dispute, _id: insertedId };
        }));
    }

    async resolveDispute(disputeId, admin, outcome, decision) {
        const adminKerb = actorKerb(admin);
        const adminId = schemas.objectId(actorIdentity(admin).userId) ? new ObjectId(actorIdentity(admin).userId) : null;
        return this.client.withSession(session => session.withTransaction(async () => {
            const dispute = await this.disputes.findOne({ _id: new ObjectId(disputeId), status: "open" }, { session });
            if (!dispute) return null;
            const quest = await this.requests.findOne({ _id: dispute.questId, status: "disputed" }, { session });
            if (!quest || !["restore", "cancel"].includes(outcome)) return null;
            const restoredStatus = outcome === "cancel" ? "cancelled" : quest.disputedFromStatus;
            if (!ACTIVE_TRANSACTION_STATES.includes(restoredStatus) && restoredStatus !== "cancelled") return null;
            const now = new Date();
            const change = await this.requests.updateOne({ _id: quest._id, status: "disputed" }, {
                $set: { status: restoredStatus, adminResolvedAt: now, adminResolvedBy: adminKerb, ...(adminId ? { adminResolvedById: adminId } : {}) },
                $unset: { disputedFromStatus: "" },
                $push: { statusHistory: { from: "disputed", to: restoredStatus, by: adminKerb, at: now } },
            }, { session });
            if (!change.modifiedCount) return null;
            await this.disputes.updateOne({ _id: dispute._id, status: "open" }, { $set: { status: "resolved", outcome, resolvedAt: now, resolvedBy: adminKerb, ...(adminId ? { resolvedById: adminId } : {}), adminDecision: decision } }, { session });
            await this.adminAudit.insertOne({ admin: adminKerb, ...(adminId ? { adminId } : {}), action: "resolve_dispute", target: disputeId, questId: quest._id, outcome, decision, createdAt: now }, { session });
            return { questId: quest._id, requester: quest.requester, helper: quest.helper, status: restoredStatus };
        }));
    }

    async submitReview(id, reviewer, rating, tags, text) {
        if (!schemas.objectId(id) || !Number.isInteger(rating) || rating < 1 || rating > 5) return null;
        const initialQuest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null });
        if (!initialQuest || normalizeQuestStatus(initialQuest.status) !== "completed" || !initialQuest.paymentConfirmedAt) return null;
        const reviewerIsRequester = matchesIdentity(initialQuest, reviewer, "requesterId", "requester");
        const reviewerIsHelper = matchesIdentity(initialQuest, reviewer, "helperId", "helper");
        if (!reviewerIsRequester && !reviewerIsHelper) return null;
        const reviewerRole = reviewerIsRequester ? "requester" : "acceptor";
        const normalizedTags = normalizeTags(reviewerRole, tags);
        if (!normalizedTags || typeof text !== "string" || text.length > 500) return null;
        const cleanText = sanitizeText(text, 500);
        const reviewerKerb = reviewerIsRequester ? initialQuest.requester : initialQuest.helper;
        const reviewerId = reviewerIsRequester ? initialQuest.requesterId : initialQuest.helperId;
        const target = reviewerIsRequester ? initialQuest.helper : initialQuest.requester;
        const targetId = reviewerIsRequester ? initialQuest.helperId : initialQuest.requesterId;
        if (!target || (reviewerId && targetId && String(reviewerId) === String(targetId)) || reviewerKerb === target) return null;
        const now = new Date();
        const deadline = reviewWindowEnd(initialQuest);
        const review = {
            questId: initialQuest._id, reviewer: reviewerKerb, reviewerId: reviewerId ?? null,
            target, targetId: targetId ?? null, reviewerRole, reviewedUserRole: reviewerIsRequester ? "acceptor" : "requester",
            role: reviewerRole, rating, tags: normalizedTags, text: cleanText,
            createdAt: now, submittedAt: now, publicationStatus: "pending", moderationStatus: "visible",
            reviewWindowEndsAt: deadline == null ? null : new Date(deadline),
        };
        const result = await this.client.withSession(session => session.withTransaction(async () => {
            // Serialize the two submissions through the quest document so concurrent reviews
            // cannot both miss the other's pending review.
            const locked = await this.requests.findOneAndUpdate({ _id: initialQuest._id, status: "completed", paymentConfirmedAt: { $type: "date" }, deletedAt: null }, { $inc: { reviewSubmissionVersion: 1 } }, { session, returnDocument: "after" });
            const quest = locked?.value ?? locked;
            if (!quest) return null;
            const reviewerClause = reviewerId ? { $or: [{ reviewerId }, { reviewerId: null, reviewer: reviewerKerb }] } : { reviewer: reviewerKerb };
            const already = await this.reviews.findOne({ questId: quest._id, ...reviewerClause }, { session });
            if (already) return { duplicate: true };
            const otherReviewer = reviewerIsRequester ? quest.helperId : quest.requesterId;
            const otherKerb = reviewerIsRequester ? quest.helper : quest.requester;
            const otherQuery = otherReviewer ? { $or: [{ reviewerId: otherReviewer }, { reviewerId: null, reviewer: otherKerb }] } : { reviewer: otherKerb, reviewerId: null };
            const otherReview = await this.reviews.findOne({ questId: quest._id, ...otherQuery, publicationStatus: { $in: ["pending", "published", null] } }, { session });
            const publishNow = Boolean(otherReview || (deadline != null && now.getTime() >= deadline));
            if (publishNow) {
                review.publicationStatus = "published";
                review.publishedAt = now;
                if (otherReview) await this.reviews.updateOne({ _id: otherReview._id, publicationStatus: "pending" }, { $set: { publicationStatus: "published", publishedAt: now } }, { session });
            }
            const { insertedId } = await this.reviews.insertOne(review, { session });
            return { ...review, _id: insertedId, duplicate: false };
        }));
        if (result?.publicationStatus === "published") {
            const parties = [[initialQuest.requester, initialQuest.requesterId], [initialQuest.helper, initialQuest.helperId]];
            void Promise.all(parties.filter(([kerb]) => kerb).map(([kerb, userId]) => this.addNotificationOnce(userId ? { kerb, userId: String(userId) } : kerb, { type: "review_published", title: "Quest reviews are now public", message: `Reviews for “${initialQuest.title ?? initialQuest.description}” are now visible.`, requestId: String(initialQuest._id) }, `review-published:${initialQuest._id}:${String(userId ?? kerb)}`))).catch(error => console.error("Could not queue published review notifications:", error.name));
        }
        return result;
    }

    async hasReviewed(id, reviewer) {
        const identity = actorIdentity(reviewer);
        const reviewerQuery = schemas.objectId(identity.userId)
            ? { $or: [{ reviewerId: new ObjectId(identity.userId) }, { reviewerId: { $in: [null] }, reviewer: identity.kerb }] }
            : { reviewer: identity.kerb };
        return Boolean(await this.reviews.findOne({ $and: [{ questId: new ObjectId(id) }, reviewerQuery] }, { projection: { _id: 1 } }));
    }

    async reviewStatus(id, reviewer) {
        const identity = actorIdentity(reviewer);
        const quest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null });
        const eligible = Boolean(quest && normalizeQuestStatus(quest.status) === "completed" && quest.paymentConfirmedAt && (matchesIdentity(quest, reviewer, "requesterId", "requester") || matchesIdentity(quest, reviewer, "helperId", "helper")));
        return { eligible, reviewed: eligible ? await this.hasReviewed(id, reviewer) : false, reviewWindowEndsAt: quest ? reviewWindowEnd(quest) : null };
    }

    async publishDueReviews(now = new Date()) {
        const due = await this.reviews.find({ publicationStatus: "pending", reviewWindowEndsAt: { $lte: now } }).toArray();
        let published = 0;
        for (const review of due) {
            const result = await this.reviews.updateOne({ _id: review._id, publicationStatus: "pending" }, { $set: { publicationStatus: "published", publishedAt: now } });
            published += result.modifiedCount;
            if (result.modifiedCount) {
                const quest = await this.requests.findOne({ _id: review.questId }, { projection: { title: 1, description: 1, requester: 1, requesterId: 1, helper: 1, helperId: 1 } });
                if (quest) for (const [kerb, userId] of [[quest.requester, quest.requesterId], [quest.helper, quest.helperId]]) {
                    if (kerb) await this.addNotificationOnce(userId ? { kerb, userId: String(userId) } : kerb, { type: "review_published", title: "A quest review is now public", message: `A review for “${quest.title ?? quest.description}” is now visible.`, requestId: String(quest._id) }, `review-published:${review.questId}:${String(userId ?? kerb)}`);
                }
            }
        }
        return published;
    }

    async dueReviewReminders(now = new Date()) {
        const reminderWindowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const completionWindowStart = new Date(now.getTime() - REVIEW_WINDOW_MS);
        const completionWindowEnd = new Date(completionWindowStart.getTime() + 24 * 60 * 60 * 1000);
        const quests = await this.requests.find({ status: "completed", deletedAt: null, $or: [
            { completedAt: { $gte: completionWindowStart, $lte: completionWindowEnd } },
            { completedAt: { $in: [null] }, paymentConfirmedAt: { $gte: completionWindowStart, $lte: completionWindowEnd } },
        ] }).toArray();
        let sent = 0;
        for (const quest of quests) {
            const deadline = reviewWindowEnd(quest);
            if (deadline == null || deadline < now.getTime() || deadline > reminderWindowEnd.getTime()) continue;
            for (const [kerb, userId] of [[quest.requester, quest.requesterId], [quest.helper, quest.helperId]]) {
                if (!kerb || await this.hasReviewed(String(quest._id), userId ? { userId: String(userId), kerb } : kerb)) continue;
                const result = await this.addNotificationOnce(userId ? { userId: String(userId), kerb } : kerb, { type: "review_reminder", title: "Share your quest experience", message: `Your review window for “${quest.title ?? quest.description}” closes within 24 hours.`, requestId: String(quest._id) }, `review-reminder:${quest._id}:${String(userId ?? kerb)}`);
                if (result) sent += 1;
            }
        }
        return sent;
    }

    async publicReviews(actor) {
        const identity = actorIdentity(actor);
        const hasId = schemas.objectId(identity.userId);
        const reviews = await this.reviews.find({ $and: [{ publicationStatus: { $in: ["published", null] } }, { moderationStatus: { $nin: ["hidden", "removed"] } }, { $or: [...(hasId ? [{ targetId: new ObjectId(identity.userId) }] : []), ...(identity.kerb ? [{ target: identity.kerb }] : [])] }] }).sort({ createdAt: -1 }).limit(50).toArray();
        return reviews.map(({ _id, questId, role, reviewerRole, reviewedUserRole, rating, ratings, tags, text, createdAt }) => ({ id: String(_id), questId: String(questId), role: reviewerRole ?? role, reviewedUserRole: reviewedUserRole ?? (role === "completer" ? "acceptor" : "requester"), rating: reviewStarValue({ rating, ratings }), tags: tags ?? [], text, createdAt }));
    }

    async createUserReport(reporter, subject, reason, description, evidence) {
        const reporterIdentity = actorIdentity(reporter);
        const subjectUser = await this.users.findOne({ kerb: subject }, { projection: { _id: 1 } });
        if (reporterIdentity.kerb === subject || (reporterIdentity.userId && subjectUser && String(subjectUser._id) === reporterIdentity.userId) || !subjectUser) return null;
        const report = { reporter: reporterIdentity.kerb, reporterId: schemas.objectId(reporterIdentity.userId) ? new ObjectId(reporterIdentity.userId) : null, subject, subjectId: subjectUser._id, reason, description, evidence, status: "open", createdAt: new Date(), resolvedAt: null, resolvedBy: null };
        const { insertedId } = await this.reports.insertOne(report);
        return { ...report, _id: insertedId };
    }

    async moderateUser(target, admin, action, note) {
        const adminKerb = actorKerb(admin);
        const adminId = schemas.objectId(actorIdentity(admin).userId) ? new ObjectId(actorIdentity(admin).userId) : null;
        const targetUser = await this.users.findOne({ kerb: target });
        if (!targetUser) return null;
        const now = new Date();
        const strikesForSuspension = Math.max(0, Number.parseInt(process.env.MODERATION_STRIKES_FOR_SUSPENSION ?? "3", 10) || 0);
        const suspensionHours = Math.max(1, Number.parseInt(process.env.MODERATION_SUSPENSION_HOURS ?? "72", 10) || 72);
        let set = { lastModerationAt: now };
        let increment = {};
        if (action === "warning") set.moderationWarningAt = now;
        else if (action === "strike") {
            increment.strikes = 1;
            if (strikesForSuspension > 0 && (targetUser.strikes ?? 0) + 1 >= strikesForSuspension) {
                set.moderationStatus = "suspended";
                set.suspendedUntil = new Date(now.getTime() + suspensionHours * 3600000);
            }
        } else if (action === "suspend") {
            set.moderationStatus = "suspended";
            set.suspendedUntil = new Date(now.getTime() + suspensionHours * 3600000);
        } else if (action === "permanent_suspend") set.moderationStatus = "permanently_suspended";
        else if (action === "reinstate") {
            set.moderationStatus = "active";
            set.suspendedUntil = null;
        } else return null;
        const update = { $set: set };
        if (Object.keys(increment).length) update.$inc = increment;
        await this.users.updateOne({ kerb: target }, update);
        await this.adminAudit.insertOne({ admin: adminKerb, ...(adminId ? { adminId } : {}), target, targetId: targetUser._id, action, note, createdAt: now });
        return { kerb: target, action, moderationStatus: set.moderationStatus ?? targetUser.moderationStatus ?? "active", strikes: (targetUser.strikes ?? 0) + (increment.strikes ?? 0), suspendedUntil: set.suspendedUntil ?? targetUser.suspendedUntil ?? null };
    }

    async moderateUserFromReport(reportId, admin, target, action, note, decision) {
        const adminKerb = actorKerb(admin);
        const adminId = schemas.objectId(actorIdentity(admin).userId) ? new ObjectId(actorIdentity(admin).userId) : null;
        return this.client.withSession(session => session.withTransaction(async () => {
            const report = await this.reports.findOne({ _id: new ObjectId(reportId), subject: target, status: "open" }, { session });
            if (!report) return null;
            const targetUser = await this.users.findOne({ kerb: target }, { session });
            if (!targetUser) return null;
            const now = new Date();
            const strikesForSuspension = Math.max(0, Number.parseInt(process.env.MODERATION_STRIKES_FOR_SUSPENSION ?? "3", 10) || 0);
            const suspensionHours = Math.max(1, Number.parseInt(process.env.MODERATION_SUSPENSION_HOURS ?? "72", 10) || 72);
            const set = { lastModerationAt: now };
            const update = { $set: set };
            if (action === "warning") set.moderationWarningAt = now;
            else if (action === "strike") {
                update.$inc = { strikes: 1 };
                if (strikesForSuspension && (targetUser.strikes ?? 0) + 1 >= strikesForSuspension) { set.moderationStatus = "suspended"; set.suspendedUntil = new Date(now.getTime() + suspensionHours * 3600000); }
            } else if (action === "suspend") { set.moderationStatus = "suspended"; set.suspendedUntil = new Date(now.getTime() + suspensionHours * 3600000); }
            else if (action === "permanent_suspend") set.moderationStatus = "permanently_suspended";
            else if (action === "reinstate") { set.moderationStatus = "active"; set.suspendedUntil = null; }
            else return null;
            const changed = await this.users.updateOne({ kerb: target }, update, { session });
            if (!changed.modifiedCount) return null;
            await this.reports.updateOne({ _id: report._id, status: "open" }, { $set: { status: "reviewed", decision, resolvedBy: adminKerb, ...(adminId ? { resolvedById: adminId } : {}), resolvedAt: now, moderationAction: action } }, { session });
            await this.adminAudit.insertOne({ admin: adminKerb, ...(adminId ? { adminId } : {}), action, target, targetId: targetUser._id, reportId: report._id, note, createdAt: now }, { session });
            return { kerb: target, action, moderationStatus: set.moderationStatus ?? targetUser.moderationStatus ?? "active", strikes: (targetUser.strikes ?? 0) + (update.$inc?.strikes ?? 0), suspendedUntil: set.suspendedUntil ?? targetUser.suspendedUntil ?? null };
        }));
    }

    async adminQueue() {
        const [disputes, reports, reviewReports, questModerationCases] = await Promise.all([
            this.disputes.find({ status: "open" }).sort({ createdAt: 1 }).limit(100).toArray(),
            this.reports.find({ status: "open" }).sort({ createdAt: 1 }).limit(100).toArray(),
            this.reviewReports.find({ status: "open" }).sort({ createdAt: 1 }).limit(100).toArray(),
            this.questModerationCases.find({ status: "open" }).sort({ createdAt: 1 }).limit(100).toArray(),
        ]);
        const enrichedReviewReports = await Promise.all(reviewReports.map(async report => ({ ...report, review: await this.reviews.findOne({ _id: report.reviewId }) })));
        const enrichedQuestCases = await Promise.all(questModerationCases.map(async item => {
            const quest = await this.requests.findOne({ _id: item.questId, deletedAt: null });
            const requester = await this.users.findOne({ _id: item.requesterId }, { projection: { name: 1 } });
            return { ...item, quest: quest ? { _id: String(quest._id), title: quest.title, description: quest.description, category: quest.category, pay: quest.pay, pickup: quest.pickup, dropoff: quest.dropoff, imageUrl: quest.imageId ? `/api/images/${quest.imageId}` : null } : null, requesterName: requester?.name ?? item.requester };
        }));
        return { disputes, reports, reviewReports: enrichedReviewReports, questModeration: enrichedQuestCases };
    }

    async developmentPendingTestQuests() {
        const candidates = await this.requests.find({
            status: "open", moderationStatus: "pending_review", deletedAt: null,
            removedAt: { $exists: false }, reportedAt: { $exists: false },
        }).sort({ createdAt: 1 }).limit(100).toArray();
        const eligible = [];
        for (const quest of candidates) {
            const previouslyRejected = (quest.moderationHistory ?? []).some(entry => entry.action === "reject")
                || Boolean(await this.questModerationCases.findOne({ questId: quest._id, action: "reject" }, { projection: { _id: 1 } }));
            const reported = Boolean(await this.reports.findOne({ $or: [
                { questId: quest._id }, { targetQuestId: quest._id }, { target: String(quest._id) },
            ], status: { $in: ["open", "reviewed"] } }, { projection: { _id: 1 } }));
            if (previouslyRejected || reported) continue;
            eligible.push({ id: String(quest._id), title: quest.title ?? quest.description, description: quest.description, category: quest.category, requester: quest.requester, createdAt: quest.createdAt });
        }
        return eligible;
    }

    async approveDevelopmentTestQuests(ids, moderator) {
        const questIds = [...new Set(ids)].map(id => new ObjectId(id));
        const identity = actorIdentity(moderator);
        const moderatorId = schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null;
        return this.client.withSession(session => session.withTransaction(async () => {
            let approved = 0;
            const skipped = [];
            for (const questId of questIds) {
                const quest = await this.requests.findOne({
                    _id: questId, status: "open", moderationStatus: "pending_review", deletedAt: null,
                    removedAt: { $exists: false }, reportedAt: { $exists: false },
                }, { session });
                if (!quest) { skipped.push(String(questId)); continue; }
                const previouslyRejected = (quest.moderationHistory ?? []).some(entry => entry.action === "reject")
                    || Boolean(await this.questModerationCases.findOne({ questId, action: "reject" }, { session, projection: { _id: 1 } }));
                const reported = Boolean(await this.reports.findOne({ $or: [
                    { questId }, { targetQuestId: questId }, { target: String(questId) },
                ], status: { $in: ["open", "reviewed"] } }, { session, projection: { _id: 1 } }));
                if (previouslyRejected || reported) { skipped.push(String(questId)); continue; }
                const now = new Date();
                const decision = "Approved by the administrator as a development test quest.";
                const changed = await this.requests.updateOne({ _id: questId, status: "open", moderationStatus: "pending_review", deletedAt: null, removedAt: { $exists: false }, reportedAt: { $exists: false } }, {
                    $set: { moderationStatus: "approved", moderationMessage: null, moderationSource: "development_admin_utility", moderatedAt: now, moderatedBy: identity.kerb, moderationDecision: decision },
                    $push: { moderationHistory: { action: "approve", source: "development_admin_utility", policyVersion: quest.moderationPolicyVersion ?? null, categories: quest.moderationCategories ?? [], decision, at: now, by: identity.kerb, ...(moderatorId ? { byId: moderatorId } : {}) } },
                }, { session });
                if (!changed.modifiedCount) { skipped.push(String(questId)); continue; }
                await this.questModerationCases.updateMany({ questId, status: "open" }, { $set: { status: "reviewed", action: "approve", decision, resolvedAt: now, resolvedBy: identity.kerb, ...(moderatorId ? { resolvedById: moderatorId } : {}) } }, { session });
                await this.adminAudit.insertOne({ admin: identity.kerb, ...(moderatorId ? { adminId: moderatorId } : {}), action: "development_approve_quest", targetId: questId, policyVersion: quest.moderationPolicyVersion ?? null, note: decision, createdAt: now }, { session });
                approved += 1;
            }
            return { approved, skipped };
        }));
    }

    async resolveQuestModeration(caseId, moderator, action, decision) {
        const identity = actorIdentity(moderator);
        const moderatorId = schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null;
        return this.client.withSession(session => session.withTransaction(async () => {
            const item = await this.questModerationCases.findOne({ _id: new ObjectId(caseId), status: "open" }, { session });
            if (!item || !["approve", "reject"].includes(action)) return null;
            const now = new Date();
            const moderationStatus = action === "approve" ? "approved" : "rejected";
            const historyEntry = { action, source: "human_moderator", policyVersion: item.policyVersion ?? null, categories: item.categories ?? [], decision, at: now, by: identity.kerb, ...(moderatorId ? { byId: moderatorId } : {}) };
            const updated = await this.requests.updateOne({ _id: item.questId, moderationStatus: "pending_review", deletedAt: null }, { $set: { moderationStatus, moderationMessage: action === "approve" ? null : `${moderationMessage("rejected")} Moderator note: ${decision}`, moderationSource: "human_moderator", moderatedAt: now, moderatedBy: identity.kerb, moderationDecision: decision }, $push: { moderationHistory: historyEntry } }, { session });
            if (!updated.modifiedCount) return null;
            await this.questModerationCases.updateOne({ _id: item._id, status: "open" }, { $set: { status: "reviewed", action, decision, resolvedAt: now, resolvedBy: identity.kerb, ...(moderatorId ? { resolvedById: moderatorId } : {}) } }, { session });
            await this.adminAudit.insertOne({ admin: identity.kerb, ...(moderatorId ? { adminId: moderatorId } : {}), action: `quest_${action}`, targetId: item.questId, moderationCaseId: item._id, policyVersion: item.policyVersion, categories: item.categories, note: decision, createdAt: now }, { session });
            return { requester: item.requester, requesterId: item.requesterId ? String(item.requesterId) : "", questId: String(item.questId), moderationStatus };
        }));
    }

    async createReviewReport(reporter, reviewId, reason, description) {
        const identity = actorIdentity(reporter);
        const review = await this.reviews.findOne({ _id: new ObjectId(reviewId), publicationStatus: { $in: ["published", null] }, moderationStatus: { $nin: ["hidden", "removed"] } });
        if (!review || matchesIdentity(review, reporter, "reviewerId", "reviewer")) return null;
        const report = { reviewId: review._id, questId: review.questId, reporter: identity.kerb, reporterId: schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null, reason, description, status: "open", createdAt: new Date(), resolvedAt: null };
        const { insertedId } = await this.reviewReports.insertOne(report);
        return { ...report, _id: insertedId };
    }

    async resolveReviewReport(reportId, admin, action, decision) {
        const adminKerb = actorKerb(admin);
        const identity = actorIdentity(admin);
        const adminId = schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null;
        return this.client.withSession(session => session.withTransaction(async () => {
            const report = await this.reviewReports.findOne({ _id: new ObjectId(reportId), status: "open" }, { session });
            if (!report || !["hide", "keep"].includes(action)) return null;
            const now = new Date();
            if (action === "hide") await this.reviews.updateOne({ _id: report.reviewId }, { $set: { moderationStatus: "hidden", moderatedAt: now, moderatedBy: adminKerb } }, { session });
            await this.reviewReports.updateOne({ _id: report._id, status: "open" }, { $set: { status: "reviewed", decision, action, resolvedAt: now, resolvedBy: adminKerb, ...(adminId ? { resolvedById: adminId } : {}) } }, { session });
            await this.adminAudit.insertOne({ admin: adminKerb, ...(adminId ? { adminId } : {}), action: `review_report_${action}`, reportId: report._id, reviewId: report.reviewId, decision, createdAt: now }, { session });
            return { reviewId: String(report.reviewId), action };
        }));
    }

    async hasReviewReported(reviewId, reporter) {
        const identity = actorIdentity(reporter);
        const query = schemas.objectId(identity.userId) ? { reporterId: new ObjectId(identity.userId) } : { reporter: identity.kerb };
        return Boolean(await this.reviewReports.findOne({ reviewId: new ObjectId(reviewId), ...query }, { projection: { _id: 1 } }));
    }

    async resolveUserReport(reportId, admin, decision) {
        const adminKerb = actorKerb(admin);
        const adminId = schemas.objectId(actorIdentity(admin).userId) ? new ObjectId(actorIdentity(admin).userId) : null;
        const now = new Date();
        const result = await this.reports.findOneAndUpdate({ _id: new ObjectId(reportId), status: "open" }, { $set: { status: "reviewed", decision, resolvedBy: adminKerb, ...(adminId ? { resolvedById: adminId } : {}), resolvedAt: now } }, { returnDocument: "after" });
        if (!result) return null;
        await this.adminAudit.insertOne({ admin: adminKerb, ...(adminId ? { adminId } : {}), action: "resolve_user_report", target: reportId, decision, createdAt: now });
        return result;
    }

    async updatePaymentPreference(actor, method, instructions) {
        const identity = actorIdentity(actor);
        const selector = schemas.objectId(identity.userId) ? { _id: new ObjectId(identity.userId) } : { kerb: identity.kerb };
        const update = await this.users.updateOne(selector, { $set: { preferredPaymentMethod: method, paymentInstructions: instructions, paymentPreferenceUpdatedAt: new Date() } });
        return update.matchedCount === 1;
    }

    async acceptTerms(actor, version) {
        const identity = actorIdentity(actor);
        const selector = schemas.objectId(identity.userId) ? { _id: new ObjectId(identity.userId) } : { kerb: identity.kerb };
        const update = await this.users.updateOne({ ...selector, termsAcceptedVersion: { $ne: version } }, {
            $set: { termsAcceptedVersion: version, termsAcceptedAt: new Date() },
        });
        if (update.matchedCount === 1) return true;
        const user = await this.users.findOne(selector, { projection: { termsAcceptedVersion: 1 } });
        return user?.termsAcceptedVersion === version;
    }

    async updateUserProfile(actor, { name, bio, profileImageId, profileBannerId }) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId) || typeof name !== "string" || !name.trim() || name.length > 80
            || typeof bio !== "string" || bio.length > 300
            || (profileImageId !== null && !schemas.objectId(profileImageId))
            || (profileBannerId !== undefined && profileBannerId !== null && !schemas.objectId(profileBannerId))) return false;
        const ownerId = new ObjectId(identity.userId);
        const selector = { _id: ownerId };
        let pfp = null;
        if (profileImageId !== null) {
            const image = await this.images.findOne({ _id: new ObjectId(profileImageId), ownerId, purpose: "profile", requestId: null }, { projection: { _id: 1 } });
            if (!image) return false;
            pfp = image._id;
        }
        const set = { name: name.trim(), namePrefixes: namePrefixes(name), bio: bio.trim(), pfp, profileUpdatedAt: new Date() };
        if (profileBannerId !== undefined) {
            if (profileBannerId === null) set.banner = null;
            else {
                const image = await this.images.findOne({ _id: new ObjectId(profileBannerId), ownerId, purpose: "profile", requestId: null }, { projection: { _id: 1 } });
                if (!image) return false;
                set.banner = image._id;
            }
        }
        const result = await this.users.updateOne(selector, { $set: set });
        return result.matchedCount === 1;
    }

    async signup(kerb, name, password) {
        await this.users.insertOne({ kerb, kerbSearch: normalizeSearchQuery(kerb), name, namePrefixes: namePrefixes(name), bio: "", password, createdAt: new Date(), identityProvider: "local", externalIdentityId: null, verifiedUniversityIdentityId: null, identityVerificationStatus: "unverified", roles: [], strikes: 0, moderationStatus: "active", blocked: [], blockedUserIds: [], pfp: null, banner: null, interests: [], campusRegion: null, personalizedRecommendationsEnabled: true, publicDiscoveryEnabled: true });
    }

    async findUser(kerb) { return this.users.findOne({ kerb }); }
    async findUserById(id) {
        if (typeof id !== "string" || !schemas.objectId(id)) return null;
        return this.users.findOne({ _id: new ObjectId(id) });
    }

    async findUserPublic(kerb) {
        const user = await this.findUser(kerb);
        if (!user) return null;
        delete user.password;
        delete user.blocked;
        delete user.paymentInstructions;
        return user;
    }

    async toggleBlock(actor, dest) {
        const identity = actorIdentity(actor);
        const selfSelector = schemas.objectId(identity.userId) ? { _id: new ObjectId(identity.userId) } : { kerb: identity.kerb };
        const [user, target] = await Promise.all([
            this.users.findOne(selfSelector, { projection: { kerb: 1, blocked: 1, blockedUserIds: 1 } }),
            this.users.findOne({ kerb: dest }, { projection: { _id: 1, kerb: 1 } }),
        ]);
        if (!user || !target || user._id.equals(target._id)) return null;
        const isBlocked = (user.blockedUserIds ?? []).some(id => String(id) === String(target._id)) || (user.blocked ?? []).includes(dest);
        await this.users.updateOne({ _id: user._id }, isBlocked
            ? { $pull: { blocked: dest, blockedUserIds: target._id } }
            : { $addToSet: { blocked: dest, blockedUserIds: target._id } });
        return !isBlocked;
    }

    async getPostedRequests(actor) {
        const quests = await this.requests.find({ $and: [identityClause(actor, "requesterId", "requester"), { deletedAt: null }] }).sort({ createdAt: -1 }).toArray();
        return quests.map(quest => publicQuest(quest, actor, true));
    }

    async getMyQuests(actor) {
        const quests = await this.requests.find({ $or: [identityClause(actor, "requesterId", "requester"), identityClause(actor, "helperId", "helper")], deletedAt: null }).sort({ createdAt: -1 }).toArray();
        return Promise.all(quests.map(async quest => ({ ...publicQuest(quest, actor, true), reviewSubmitted: normalizeQuestStatus(quest.status) === "completed" ? await this.hasReviewed(String(quest._id), actor) : false })));
    }

    async getRequestById(id) { return this.requests.findOne({ _id: new ObjectId(id), deletedAt: null }); }

    async getQuestForViewer(id, viewer) {
        const quest = await this.getRequestById(id);
        if (!quest) return null;
        const party = matchesIdentity(quest, viewer, "requesterId", "requester") || matchesIdentity(quest, viewer, "helperId", "helper");
        if (!party && (quest.moderationStatus ?? "approved") !== "approved") return null;
        const openAndAvailable = normalizeQuestStatus(quest.status) === "open" && requestExpiry(quest) > Date.now();
        if (!party && !openAndAvailable) return null;
        if (!party && quest.requester && await this.isBlockedEitherWay(viewer, { userId: quest.requesterId ? String(quest.requesterId) : "", kerb: quest.requester })) return null;
        return publicQuest(quest, viewer, party);
    }

    async getQuestDirectionsContext(id, viewer, privateOrigin = null, version) {
        const quest = await this.requests.findOne({ _id: new ObjectId(id), deletedAt: null });
        if (!quest) return null;
        const status = normalizeQuestStatus(quest.status);
        const helper = matchesIdentity(quest, viewer, "helperId", "helper");
        if (status !== "in_progress" || (!helper && !matchesIdentity(quest, viewer, "requesterId", "requester"))) return null;
        if (isDelivery(quest) && version !== undefined && String(quest.deliveryVersion ?? 0) !== version) return null;
        if (privateOrigin && !helper) return null;
        if (!privateOrigin && quest.locationSharingEnabled !== true) return null;
        const location = privateOrigin ?? quest.helperLocation;
        const age = privateOrigin ? 0 : location?.updatedAt ? Date.now() - new Date(location.updatedAt).getTime() : Infinity;
        if (!location || !Number.isFinite(Number(location.lat)) || Number(location.lat) < -90 || Number(location.lat) > 90
            || !Number.isFinite(Number(location.lng)) || Number(location.lng) < -180 || Number(location.lng) > 180
            || !Number.isFinite(age) || age < 0 || age >= 120_000) return null;
        const headingToDropoff = isDelivery(quest) ? hasPickup(deliveryStage(quest)) : (quest.questStage ?? 0) >= 2;
        const structuredPickup = quest.pickupLocation;
        const legacyPickup = Number.isFinite(quest.lat) && Number.isFinite(quest.lng)
            ? { lat: quest.lat, lng: quest.lng }
            : null;
        const pickupRecord = structuredPickup
            && Number.isFinite(Number(structuredPickup.lat)) && Number.isFinite(Number(structuredPickup.lng))
            ? structuredPickup
            : legacyPickup;
        const destinationRecord = headingToDropoff ? quest.dropoffLocation : pickupRecord;
        if (!destinationRecord || !Number.isFinite(Number(destinationRecord.lat)) || Number(destinationRecord.lat) < -90 || Number(destinationRecord.lat) > 90
            || !Number.isFinite(Number(destinationRecord.lng)) || Number(destinationRecord.lng) < -180 || Number(destinationRecord.lng) > 180) return null;
        return { origin: [Number(location.lat), Number(location.lng)], destination: [Number(destinationRecord.lat), Number(destinationRecord.lng)] };
    }

    async deleteRequest(id, actor) {
        const quest = await this.requests.findOne({ $and: [{ _id: new ObjectId(id), deletedAt: null }, identityClause(actor, "requesterId", "requester")] });
        const status = normalizeQuestStatus(quest?.status);
        const graceUntil = quest?.expirationGraceUntil ? new Date(quest.expirationGraceUntil).getTime() : expirationGraceDeadline(requestExpiry(quest ?? {}));
        const openAvailable = status === "open" && requestExpiry(quest ?? {}) > Date.now();
        const expiredInGrace = (status === "expired" || (status === "open" && requestExpiry(quest ?? {}) <= Date.now())) && graceUntil > Date.now() && !quest?.helper;
        if (!quest || !(openAvailable || expiredInGrace)) return { modifiedCount: 0 };
        return this.requests.updateOne({ $and: [{ _id: quest._id, status: quest.status, deletedAt: null }, identityClause(actor, "requesterId", "requester")] }, { $set: { deletedAt: new Date(), archivedAt: new Date(), deletionReason: "requester_deleted" } });
    }

    async getQuestMessages(requestId, since = null, assignmentStart = null) {
        const filter = { requestId: new ObjectId(requestId) };
        if (since && Number.isFinite(Date.parse(since))) filter.createdAt = { $gt: new Date(since) };
        if (assignmentStart) filter.createdAt = { ...filter.createdAt, $gte: new Date(assignmentStart) };
        return this.messages.find(filter).sort({ createdAt: 1 }).limit(100).toArray();
    }

    async addQuestMessage(requestId, sender, text, imageIds = []) {
        const identity = actorIdentity(sender);
        if (!schemas.objectId(requestId) || !schemas.objectId(identity.userId) || !Array.isArray(imageIds) || imageIds.length > 3
            || imageIds.some(id => !schemas.objectId(id)) || new Set(imageIds).size !== imageIds.length) throw new Error("Invalid message attachment.");
        const requestObjectId = new ObjectId(requestId);
        const ownerId = new ObjectId(identity.userId);
        const imageObjectIds = imageIds.map(id => new ObjectId(id));
        const message = { requestId: requestObjectId, sender: identity.kerb, senderId: ownerId, text, imageIds: imageObjectIds, createdAt: new Date() };
        return this.client.withSession(session => session.withTransaction(async () => {
            const quest = await this.requests.findOne({ _id: requestObjectId, deletedAt: null }, { session });
            if (!quest?.helper || (!matchesIdentity(quest, sender, "helperId", "helper") && !matchesIdentity(quest, sender, "requesterId", "requester"))) return null;
            // Serialize a message with cancellation or reassignment of this conversation.
            await this.requests.updateOne({ _id: requestObjectId }, { $inc: { messageVersion: 1 } }, { session });
            if (imageObjectIds.length) {
                const ownedImages = await this.images.find({ _id: { $in: imageObjectIds }, ownerId, purpose: "message", requestId: null }, { session, projection: { _id: 1 } }).toArray();
                if (ownedImages.length !== imageObjectIds.length) throw new Error("One or more message photos are no longer available. Please attach them again.");
                const attached = await this.images.updateMany({ _id: { $in: imageObjectIds }, ownerId, purpose: "message", requestId: null }, { $set: { requestId: requestObjectId } }, { session });
                if (attached.modifiedCount !== imageObjectIds.length) throw new Error("One or more message photos could not be attached. Please try again.");
            }
            const { insertedId } = await this.messages.insertOne(message, { session });
            return { ...message, _id: insertedId };
        }));
    }

    async addNotification(recipient, notification) {
        const identity = actorIdentity(recipient);
        if (!identity.userId && !identity.kerb) return;
        const user = !identity.userId && identity.kerb ? await this.users.findOne({ kerb: identity.kerb }, { projection: { _id: 1 } }) : null;
        const userId = identity.userId || (user?._id ? String(user._id) : "");
        if (!schemas.objectId(userId) && !identity.kerb) return;
        await this.notifications.insertOne({ kerb: identity.kerb || undefined, userId: schemas.objectId(userId) ? new ObjectId(userId) : null, ...notification, readAt: null, createdAt: new Date() });
    }

    async addNotificationOnce(recipient, notification, dedupeKey, session) {
        const identity = actorIdentity(recipient);
        if (!identity.userId && !identity.kerb) return;
        const user = !identity.userId && identity.kerb ? await this.users.findOne({ kerb: identity.kerb }, { projection: { _id: 1 }, session }) : null;
        const userId = identity.userId || (user?._id ? String(user._id) : "");
        if (!schemas.objectId(userId) && !identity.kerb) return;
        try {
            const result = await this.notifications.updateOne({ dedupeKey }, { $setOnInsert: {
            dedupeKey,
            kerb: identity.kerb || undefined,
            userId: schemas.objectId(userId) ? new ObjectId(userId) : null,
            ...notification,
            readAt: null,
            createdAt: new Date(),
            } }, { upsert: true, session });
            return result.upsertedCount === 1;
        }
        catch (error) { if (session || error?.code !== 11000) throw error; }
    }

    async getNotifications(actor) {
        const identity = actorIdentity(actor);
        const query = schemas.objectId(identity.userId)
            ? { $or: [{ userId: new ObjectId(identity.userId) }, { userId: { $in: [null] }, kerb: identity.kerb }] }
            : { kerb: identity.kerb };
        return this.notifications.find(query).sort({ createdAt: -1 }).limit(50).toArray();
    }
    async markNotificationRead(id, actor) {
        const identity = actorIdentity(actor);
        const recipient = schemas.objectId(identity.userId)
            ? { $or: [{ userId: new ObjectId(identity.userId) }, { userId: { $in: [null] }, kerb: identity.kerb }] }
            : { kerb: identity.kerb };
        return this.notifications.updateOne({ $and: [{ _id: new ObjectId(id) }, recipient] }, { $set: { readAt: new Date() } });
    }

    async submitFeedback(actor, kind, message) {
        const identity = actorIdentity(actor);
        const feedback = { kerb: identity.kerb, userId: schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null, kind, message, createdAt: new Date() };
        const { insertedId } = await this.feedback.insertOne(feedback);
        return { ...feedback, _id: insertedId };
    }

    async getUserMetrics(actor, includePrivate = false) {
        const identity = actorIdentity(actor);
        const kerb = identity.kerb;
        const hasId = schemas.objectId(identity.userId);
        const userSelector = hasId ? { _id: new ObjectId(identity.userId) } : { kerb };
        const [user, quests, reviews] = await Promise.all([
            this.users.findOne(userSelector, { projection: { password: 0, blocked: 0, blockedUserIds: 0, paymentInstructions: 0, hasReviewed: 0, hasGottenReviewed: 0 } }),
            this.requests.find({ $or: [...(hasId ? [{ requesterId: new ObjectId(identity.userId) }, { helperId: new ObjectId(identity.userId) }] : []), ...(kerb ? [{ requester: kerb }, { helper: kerb }] : [])] }, { projection: { requester: 1, helper: 1, requesterId: 1, helperId: 1, status: 1, rewardCents: 1, pay: 1, paymentSentAt: 1, paymentConfirmedAt: 1, completedAt: 1, deletedAt: 1 } }).toArray(),
            this.reviews.find({ $and: [{ publicationStatus: { $in: ["published", null] } }, { moderationStatus: { $nin: ["hidden", "removed"] } }, { $or: [...(hasId ? [{ targetId: new ObjectId(identity.userId) }] : []), ...(kerb ? [{ target: kerb }] : [])] }] }, { projection: { rating: 1, ratings: 1, tags: 1, text: 1, role: 1, reviewerRole: 1, reviewedUserRole: 1, createdAt: 1, questId: 1 } }).sort({ createdAt: -1 }).toArray(),
        ]);
        if (!user) return null;
        const owns = (quest, role) => hasId && quest[`${role}Id`] ? String(quest[`${role}Id`]) === identity.userId : Boolean(kerb && quest[role] === kerb);
        const confirmed = quests.filter(quest => owns(quest, "helper") && normalizeQuestStatus(quest.status) === "completed" && quest.paymentConfirmedAt);
        const completedQuests = quests.filter(quest => normalizeQuestStatus(quest.status) === "completed" && quest.paymentConfirmedAt && (owns(quest, "requester") || owns(quest, "helper")));
        const paymentSent = quests.filter(quest => owns(quest, "requester") && quest.paymentSentAt);
        const totalRewardCents = confirmed.reduce((sum, quest) => sum + (Number.isSafeInteger(quest.rewardCents) ? quest.rewardCents : Math.round(Number(quest.pay ?? 0) * 100)), 0);
        const summary = ratingSummary(reviews);
        const roleSummary = role => ratingSummary(reviews.filter(review => (review.reviewedUserRole ?? (review.role === "completer" ? "acceptor" : "requester")) === role));
        const tagCounts = {};
        for (const review of reviews.filter(isPublishedReview)) for (const tag of review.tags ?? []) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
        const roleRatings = { asRequester: roleSummary("requester"), asAcceptor: roleSummary("acceptor") };
        const recentReviews = reviews.filter(isPublishedReview).map(review => ({ ...review, role: review.reviewerRole ?? review.role, reviewedUserRole: review.reviewedUserRole ?? (review.role === "completer" ? "acceptor" : "requester"), rating: reviewStarValue(review), tags: review.tags ?? [] }));
        return {
            userId: String(user._id), kerb: user.kerb, name: user.name, bio: user.bio ?? "", pfp: user.pfp ? `/api/images/${user.pfp}` : null, banner: user.banner ? `/api/images/${user.banner}` : null, createdAt: user.createdAt ?? null,
            identityVerificationStatus: user.identityProvider === "mit-touchstone" && user.externalIdentityId && user.verifiedUniversityIdentityId && user.identityVerificationStatus === "verified" ? "verified" : "unverified",
            ...(includePrivate ? {
                moderationStatus: user.moderationStatus ?? "active",
                preferredPaymentMethod: PAYMENT_METHODS.includes(user.preferredPaymentMethod) ? user.preferredPaymentMethod : "Cash",
                paymentInstructions: user.paymentInstructions ?? "",
            } : {}),
            postedQuests: quests.filter(quest => owns(quest, "requester") && !quest.deletedAt).length,
            completedQuests: completedQuests.length,
            confirmedPayments: paymentSent.filter(quest => normalizeQuestStatus(quest.status) === "completed" && quest.paymentConfirmedAt).length,
            paymentConfirmationRate: paymentSent.length ? Math.round(paymentSent.filter(quest => normalizeQuestStatus(quest.status) === "completed" && quest.paymentConfirmedAt).length * 100 / paymentSent.length) : null,
            totalConfirmedEarningsCents: totalRewardCents,
            ...summary,
            ratingAsRequester: roleRatings.asRequester.rating, reviewsAsRequester: roleRatings.asRequester.reviewCount,
            ratingAsAcceptor: roleRatings.asAcceptor.rating, reviewsAsAcceptor: roleRatings.asAcceptor.reviewCount,
            frequentTags: Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([tag, count]) => ({ tag, count })),
            reviews: recentReviews,
        };
    }

    discoveryEligibilityQuery(viewerRecord) {
        const identity = viewerRecord?._id;
        const blockedKerbs = Array.isArray(viewerRecord?.blocked) ? viewerRecord.blocked : [];
        const blockedIds = Array.isArray(viewerRecord?.blockedUserIds) ? viewerRecord.blockedUserIds : [];
        return { $and: [
            { publicDiscoveryEnabled: { $ne: false } },
            { moderationStatus: { $nin: ["suspended", "permanently_suspended", "deactivated", "deleted"] } },
            { deletedAt: null }, { deactivatedAt: null },
            ...(identity ? [{ _id: { $ne: identity } }, { blockedUserIds: { $ne: identity } }] : []),
            ...(blockedIds.length ? [{ _id: { $nin: blockedIds } }] : []),
            ...(blockedKerbs.length ? [{ kerb: { $nin: blockedKerbs } }] : []),
            ...(actorKerb(viewerRecord) ? [{ blocked: { $ne: actorKerb(viewerRecord) } }] : []),
        ] };
    }

    async getPublicDiscoveryMetrics(candidates) {
        if (!candidates.length) return new Map();
        const kerbs = [...new Set(candidates.map(user => user.kerb).filter(Boolean))];
        const ids = candidates.map(user => user._id).filter(Boolean);
        const [users, reviews, quests] = await Promise.all([
            this.users.find({ kerb: { $in: kerbs } }, { projection: { _id: 1, kerb: 1, name: 1, pfp: 1, identityProvider: 1, externalIdentityId: 1, verifiedUniversityIdentityId: 1, identityVerificationStatus: 1 } }).toArray(),
            this.reviews.find({ $and: [
                { publicationStatus: { $in: ["published", null] } },
                { moderationStatus: { $nin: ["hidden", "removed"] } },
                { $or: [...(ids.length ? [{ targetId: { $in: ids } }] : []), { target: { $in: kerbs } }] },
            ] }, { projection: { targetId: 1, target: 1, rating: 1, ratings: 1, publicationStatus: 1, moderationStatus: 1 } }).toArray(),
            this.requests.find({ $and: [
                { deletedAt: null },
                { $or: [...(ids.length ? [{ requesterId: { $in: ids } }, { helperId: { $in: ids } }] : []), { requester: { $in: kerbs } }, { helper: { $in: kerbs } }] },
            ] }, { projection: { requesterId: 1, helperId: 1, requester: 1, helper: 1, status: 1, paymentConfirmedAt: 1 } }).toArray(),
        ]);
        const reviewsByKerb = new Map(kerbs.map(kerb => [kerb, []]));
        for (const user of users) {
            const matches = reviews.filter(review => review.targetId && String(review.targetId) === String(user._id) || review.target === user.kerb);
            reviewsByKerb.set(user.kerb, matches);
        }
        return new Map(users.map(user => {
            const userQuests = quests.filter(quest => quest.requesterId && String(quest.requesterId) === String(user._id)
                || quest.helperId && String(quest.helperId) === String(user._id)
                || !quest.requesterId && quest.requester === user.kerb
                || !quest.helperId && quest.helper === user.kerb);
            const completedQuests = userQuests.filter(quest => normalizeQuestStatus(quest.status) === "completed" && quest.paymentConfirmedAt).length;
            const identityVerificationStatus = user.identityProvider === "mit-touchstone" && user.externalIdentityId && user.verifiedUniversityIdentityId && user.identityVerificationStatus === "verified" ? "verified" : "unverified";
            return [user.kerb, { kerb: user.kerb, name: user.name, pfp: user.pfp ? `/api/images/${user.pfp}` : null, ...ratingSummary(reviewsByKerb.get(user.kerb) ?? []), completedQuests, identityVerificationStatus }];
        }));
    }

    async searchUsers(query, viewer, { page = 1, limit = 10 } = {}) {
        const normalized = normalizeSearchQuery(query);
        if (normalized.length < 2) return { users: [], page: 1, hasMore: false };
        const identity = actorIdentity(viewer);
        const viewerRecord = await this.users.findOne(schemas.objectId(identity.userId) ? { _id: new ObjectId(identity.userId) } : { kerb: identity.kerb }, { projection: { kerb: 1, blocked: 1, blockedUserIds: 1 } });
        if (!viewerRecord) return { users: [], page: 1, hasMore: false };
        const safePage = Math.max(1, Math.min(20, Number.isInteger(page) ? page : 1));
        const safeLimit = Math.max(1, Math.min(20, Number.isInteger(limit) ? limit : 10));
        const terms = normalized.split(" ").filter(term => term.length >= 2);
        const match = [{ kerbSearch: { $regex: `^${escapeRegex(normalized)}` } }, ...(terms.length ? [{ namePrefixes: { $in: terms } }] : [])];
        const eligibility = this.discoveryEligibilityQuery(viewerRecord);
        const projection = { kerb: 1, name: 1, pfp: 1, kerbSearch: 1, moderationStatus: 1, deletedAt: 1, deactivatedAt: 1, blocked: 1, blockedUserIds: 1, publicDiscoveryEnabled: 1 };
        const [exact, matchingCandidates] = await Promise.all([
            this.users.findOne({ $and: [eligibility, { kerbSearch: normalized }] }, { projection }),
            this.users.find({ $and: [eligibility, { $or: match }] }, { projection }).limit(201).toArray(),
        ]);
        const pool = matchingCandidates.filter(candidate => isEligibleForDiscovery(candidate, viewerRecord) && (!exact || String(candidate._id) !== String(exact._id)));
        pool.sort((left, right) => Number(!left.kerbSearch?.startsWith(normalized)) - Number(!right.kerbSearch?.startsWith(normalized)) || (left.name ?? "").localeCompare(right.name ?? "") || left.kerb.localeCompare(right.kerb));
        const candidates = prioritizeExactUsername([...(exact && isEligibleForDiscovery(exact, viewerRecord) ? [exact] : []), ...pool], normalized).slice(0, 200);
        const start = (safePage - 1) * safeLimit;
        const pageCandidates = candidates.slice(start, start + safeLimit);
        const hasMore = safePage < 20 && candidates.length > start + safeLimit;
        const metrics = await this.getPublicDiscoveryMetrics(pageCandidates);
        const users = pageCandidates.map(user => metrics.get(user.kerb)).filter(Boolean);
        return { users, page: safePage, hasMore };
    }

    async getLeaderboard(viewer) {
        const viewerKerb = actorKerb(viewer);
        const users = await this.users.find({}, { projection: { kerb: 1 } }).toArray();
        const profiles = await Promise.all(users.map(user => this.getUserMetrics(user.kerb)));
        return profiles.filter(profile => profile && (!viewerKerb || profile.kerb !== viewerKerb)).map(profile => ({
            kerb: profile.kerb, name: profile.name, quests: profile.completedQuests,
            completedQuests: profile.completedQuests, postedQuests: profile.postedQuests,
            rating: profile.rating, reviewCount: profile.reviewCount,
            identityVerificationStatus: profile.identityVerificationStatus,
        })).sort((a, b) => b.completedQuests - a.completedQuests || (b.rating ?? 0) - (a.rating ?? 0) || a.name.localeCompare(b.name));
    }

    async getRecommendations(viewer) {
        const identity = actorIdentity(viewer);
        const viewerId = schemas.objectId(identity.userId) ? new ObjectId(identity.userId) : null;
        const viewerRecord = await this.users.findOne(viewerId ? { _id: viewerId } : { kerb: identity.kerb }, { projection: { kerb: 1, blocked: 1, blockedUserIds: 1, interests: 1, campusRegion: 1, personalizedRecommendationsEnabled: 1 } });
        if (!viewerRecord) return { recommendations: [] };
        const candidates = (await this.users.find(this.discoveryEligibilityQuery(viewerRecord), { projection: { kerb: 1, name: 1, pfp: 1, interests: 1, campusRegion: 1, createdAt: 1, lastActiveAt: 1, moderationStatus: 1, deletedAt: 1, deactivatedAt: 1, blocked: 1, blockedUserIds: 1, publicDiscoveryEnabled: 1 } }).sort({ lastActiveAt: -1, createdAt: -1 }).limit(40).toArray()).filter(candidate => isEligibleForDiscovery(candidate, viewerRecord));
        if (!candidates.length) return { recommendations: [] };
        const candidateKerbs = candidates.map(candidate => candidate.kerb);
        const historyFilter = { $or: [...(viewerId ? [{ requesterId: viewerId }, { helperId: viewerId }] : []), ...(identity.kerb ? [{ requester: identity.kerb }, { helper: identity.kerb }] : [])] };
        const [viewerQuests, communityQuests, successfulInteractions, metrics, exposures] = await Promise.all([
            this.requests.find({ ...historyFilter, deletedAt: null }, { projection: { category: 1, status: 1 } }).limit(250).toArray(),
            this.requests.find({ deletedAt: null, $or: [{ requester: { $in: candidateKerbs } }, { helper: { $in: candidateKerbs } }] }, { projection: { requester: 1, helper: 1, category: 1, status: 1, paymentConfirmedAt: 1 } }).sort({ createdAt: -1 }).limit(500).toArray(),
            this.requests.find({ deletedAt: null, status: "completed", paymentConfirmedAt: { $type: "date" }, $or: [{ requester: identity.kerb, helper: { $in: candidateKerbs } }, { helper: identity.kerb, requester: { $in: candidateKerbs } }] }, { projection: { requester: 1, helper: 1 } }).limit(250).toArray(),
            this.getPublicDiscoveryMetrics(candidates),
            this.recommendationImpressions.find({ viewerId, shownAt: { $gte: new Date(Date.now() - 7 * 86400000) } }, { projection: { candidateId: 1 } }).toArray(),
        ]);
        const metricByKerb = metrics;
        const recentlyShown = new Set(exposures.map(entry => String(entry.candidateId)));
        const viewerCategories = [...new Set(viewerQuests.map(quest => quest.category).filter(Boolean))];
        const scored = candidates.filter(candidate => metricByKerb.has(candidate.kerb)).map(candidate => {
            const candidateQuests = communityQuests.filter(quest => quest.requester === candidate.kerb || quest.helper === candidate.kerb);
            const candidateCategories = [...new Set(candidateQuests.map(quest => quest.category).filter(Boolean))];
            const interacted = successfulInteractions.some(quest => quest.requester === identity.kerb && quest.helper === candidate.kerb || quest.helper === identity.kerb && quest.requester === candidate.kerb);
            const profile = metricByKerb.get(candidate.kerb);
            const recommendation = viewerRecord.personalizedRecommendationsEnabled === false ? { score: 0, reasons: [] } : scoreRecommendation(viewerRecord, { ...candidate, rating: profile.rating, reviewCount: profile.reviewCount }, { viewerCategories, candidateCategories, interacted });
            return { profile, candidate, ...recommendation, category: candidateCategories[0] ?? "", exposurePenalty: recentlyShown.has(String(candidate._id)) ? 0.15 : 0 };
        });
        scored.sort((a, b) => (b.score - b.exposurePenalty) - (a.score - a.exposurePenalty) || new Date(b.candidate.lastActiveAt ?? b.candidate.createdAt ?? 0) - new Date(a.candidate.lastActiveAt ?? a.candidate.createdAt ?? 0) || a.profile.kerb.localeCompare(b.profile.kerb));
        const selected = [];
        const seenCategories = new Set();
        for (const item of scored) {
            if (selected.length >= 5) break;
            if (item.category && seenCategories.has(item.category) && scored.some(other => !selected.includes(other) && other.category && !seenCategories.has(other.category))) continue;
            selected.push(item); if (item.category) seenCategories.add(item.category);
        }
        for (const item of scored) if (selected.length < 5 && !selected.includes(item)) selected.push(item);
        const newExposures = selected.filter(({ candidate }) => !recentlyShown.has(String(candidate._id)));
        if (newExposures.length) {
            const now = new Date();
            await this.recommendationImpressions.bulkWrite(newExposures.map(({ candidate }) => ({ updateOne: { filter: { viewerId, candidateId: candidate._id }, update: { $set: { shownAt: now, expiresAt: new Date(now.getTime() + 30 * 86400000) }, $setOnInsert: { createdAt: now } }, upsert: true } })), { ordered: false });
        }
        return { recommendations: selected.map(({ profile, candidate, reasons }) => ({ kerb: profile.kerb, name: profile.name, pfp: profile.pfp, rating: profile.rating, reviewCount: profile.reviewCount, completedQuests: profile.completedQuests, explanation: reasons[0] ?? "" })) };
    }

    async saveRecentUserSearch(actor, targetKerb) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId) || typeof targetKerb !== "string") return false;
        const viewerId = new ObjectId(identity.userId);
        const viewer = await this.users.findOne({ _id: viewerId }, { projection: { kerb: 1, blocked: 1, blockedUserIds: 1 } });
        const target = await this.users.findOne({ kerb: targetKerb, ...this.discoveryEligibilityQuery(viewer) }, { projection: { _id: 1, kerb: 1 } });
        if (!viewer || !target || await this.isBlockedEitherWay(viewer, target)) return false;
        const selectedAt = new Date();
        await this.recentUserSearches.updateOne({ viewerId, targetKerb }, { $set: { targetId: target._id, selectedAt, expiresAt: new Date(selectedAt.getTime() + 30 * 86400000) } }, { upsert: true });
        const oldEntries = await this.recentUserSearches.find({ viewerId }).sort({ selectedAt: -1 }).skip(5).project({ _id: 1 }).toArray();
        if (oldEntries.length) await this.recentUserSearches.deleteMany({ viewerId, _id: { $in: oldEntries.map(entry => entry._id) } });
        return true;
    }

    async getRecentUserSearches(actor) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId)) return [];
        const viewerId = new ObjectId(identity.userId);
        const viewer = await this.users.findOne({ _id: viewerId }, { projection: { kerb: 1, blocked: 1, blockedUserIds: 1 } });
        if (!viewer) return [];
        const history = await this.recentUserSearches.find({ viewerId }).sort({ selectedAt: -1 }).limit(5).toArray();
        if (!history.length) return [];
        const targets = await this.users.find({ $and: [this.discoveryEligibilityQuery(viewer), { kerb: { $in: history.map(entry => entry.targetKerb) } }] }, { projection: { _id: 1, kerb: 1 } }).toArray();
        const metrics = await this.getPublicDiscoveryMetrics(targets);
        return history.map(entry => metrics.get(entry.targetKerb)).filter(Boolean).map(metric => ({ ...metric, explanation: "" }));
    }

    async removeRecentUserSearch(actor, targetKerb) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId)) return false;
        await this.recentUserSearches.deleteOne({ viewerId: new ObjectId(identity.userId), targetKerb });
        return true;
    }

    async clearRecentUserSearches(actor) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId)) return false;
        await this.recentUserSearches.deleteMany({ viewerId: new ObjectId(identity.userId) });
        return true;
    }

    async updateDiscoveryPreferences(actor, preferences) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId) || !preferences || typeof preferences !== "object" || Array.isArray(preferences)) return false;
        const userId = new ObjectId(identity.userId);
        const user = await this.users.findOne({ _id: userId }, { projection: {
            interests: 1, campusRegion: 1, personalizedRecommendationsEnabled: 1, publicDiscoveryEnabled: 1,
            preferredQuestCategories: 1, preferredQuestDistanceKm: 1, preferredMinimumRewardCents: 1,
            preferredQuestCampusArea: 1, questRecommendationsEnabled: 1, preferredQuestSort: 1,
            preferredTravelMode: 1, distanceUnit: 1, mapAppearance: 1, followLocation: 1,
            showGpsAccuracy: 1, showRouteOverview: 1, defaultLocationSharingEnabled: 1, notificationsQuestEnabled: 1,
            notificationsMessagesEnabled: 1, notificationsPaymentsEnabled: 1, notificationsReviewsEnabled: 1,
        } });
        if (!user) return false;
        const allowed = [
            "interests", "campusRegion", "personalizedRecommendationsEnabled", "publicDiscoveryEnabled",
            "preferredQuestCategories", "preferredQuestDistanceKm", "preferredMinimumRewardCents",
            "preferredQuestCampusArea", "questRecommendationsEnabled", "preferredQuestSort",
            "preferredTravelMode", "distanceUnit", "mapAppearance", "followLocation",
            "showGpsAccuracy", "showRouteOverview", "defaultLocationSharingEnabled", "notificationsQuestEnabled",
            "notificationsMessagesEnabled", "notificationsPaymentsEnabled", "notificationsReviewsEnabled",
        ];
        if (Object.keys(preferences).some(key => !allowed.includes(key))) return false;
        const value = key => Object.hasOwn(preferences, key) ? preferences[key] : undefined;
        const interests = value("interests");
        const categories = value("preferredQuestCategories");
        const distance = value("preferredQuestDistanceKm");
        const minReward = value("preferredMinimumRewardCents");
        const area = value("preferredQuestCampusArea");
        if ((interests !== undefined && (!Array.isArray(interests) || interests.length > 10 || interests.some(item => !INTERESTS.includes(item))))
            || (Object.hasOwn(preferences, "campusRegion") && !(preferences.campusRegion === null || CAMPUS_REGIONS.includes(preferences.campusRegion)))
            || (categories !== undefined && (!Array.isArray(categories) || categories.length > QUEST_CATEGORIES.length || categories.some(item => !QUEST_CATEGORIES.includes(item))))
            || (distance !== undefined && !(distance === null || [0.804672, 1.609344, 3.218688, 8.04672, 16.09344, 0.5, 1, 2, 5, 10, 25].includes(distance)))
            || (minReward !== undefined && (!Number.isSafeInteger(minReward) || minReward < 0 || minReward > 100_000))
            || (area !== undefined && !(area === null || CAMPUS_REGIONS.includes(area)))
            || (value("preferredQuestSort") !== undefined && !["recommended", "newest", "oldest", "highest-reward", "closest", "ending-soon"].includes(value("preferredQuestSort")))
            || (value("preferredTravelMode") !== undefined && !["foot", "cycling", "driving"].includes(value("preferredTravelMode")))
            || (value("distanceUnit") !== undefined && !["miles", "kilometers"].includes(value("distanceUnit")))
            || (value("mapAppearance") !== undefined && !["match-theme", "standard", "dark", "satellite"].includes(value("mapAppearance")))
            || ["personalizedRecommendationsEnabled", "publicDiscoveryEnabled", "questRecommendationsEnabled", "followLocation", "showGpsAccuracy", "showRouteOverview", "defaultLocationSharingEnabled", "notificationsQuestEnabled", "notificationsMessagesEnabled", "notificationsPaymentsEnabled", "notificationsReviewsEnabled"].some(key => value(key) !== undefined && typeof value(key) !== "boolean")) return false;
        const set = {};
        for (const key of allowed) {
            if (!Object.hasOwn(preferences, key)) continue;
            let next = preferences[key];
            if (key === "interests" || key === "preferredQuestCategories") next = [...new Set(next)];
            const current = user[key] ?? (key === "interests" || key === "preferredQuestCategories" ? [] : undefined);
            if (JSON.stringify(current) !== JSON.stringify(next)) set[key] = next;
        }
        if (!Object.keys(set).length) return true;
        set.discoveryUpdatedAt = new Date();
        const result = await this.users.updateOne({ _id: userId }, { $set: set });
        return result.matchedCount === 1;
    }

    async getDiscoveryPreferences(actor) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId)) return null;
        const user = await this.users.findOne({ _id: new ObjectId(identity.userId) }, { projection: { interests: 1, campusRegion: 1, personalizedRecommendationsEnabled: 1, publicDiscoveryEnabled: 1, preferredQuestCategories: 1, preferredQuestDistanceKm: 1, preferredMinimumRewardCents: 1, preferredQuestCampusArea: 1, questRecommendationsEnabled: 1, preferredQuestSort: 1, preferredTravelMode: 1, distanceUnit: 1, mapAppearance: 1, followLocation: 1, showGpsAccuracy: 1, showRouteOverview: 1, defaultLocationSharingEnabled: 1, notificationsQuestEnabled: 1, notificationsMessagesEnabled: 1, notificationsPaymentsEnabled: 1, notificationsReviewsEnabled: 1 } });
        return user ? {
            interests: user.interests ?? [],
            campusRegion: user.campusRegion ?? null,
            personalizedRecommendationsEnabled: user.personalizedRecommendationsEnabled !== false,
            publicDiscoveryEnabled: user.publicDiscoveryEnabled !== false,
            preferredQuestCategories: Array.isArray(user.preferredQuestCategories) ? user.preferredQuestCategories : [],
            preferredQuestDistanceKm: user.preferredQuestDistanceKm ?? null,
            preferredMinimumRewardCents: Number.isSafeInteger(user.preferredMinimumRewardCents) ? user.preferredMinimumRewardCents : 0,
            preferredQuestCampusArea: user.preferredQuestCampusArea ?? null,
            questRecommendationsEnabled: user.questRecommendationsEnabled !== false,
            preferredQuestSort: ["recommended", "newest", "oldest", "highest-reward", "closest", "ending-soon"].includes(user.preferredQuestSort) ? user.preferredQuestSort : "recommended",
            preferredTravelMode: ["foot", "cycling", "driving"].includes(user.preferredTravelMode) ? user.preferredTravelMode : "foot",
            distanceUnit: user.distanceUnit === "kilometers" ? "kilometers" : "miles",
            mapAppearance: ["match-theme", "standard", "dark", "satellite"].includes(user.mapAppearance) ? user.mapAppearance : "match-theme",
            followLocation: user.followLocation !== false,
            showGpsAccuracy: user.showGpsAccuracy !== false,
            showRouteOverview: user.showRouteOverview !== false,
            defaultLocationSharingEnabled: user.defaultLocationSharingEnabled === true,
            notificationsQuestEnabled: user.notificationsQuestEnabled !== false,
            notificationsMessagesEnabled: user.notificationsMessagesEnabled !== false,
            notificationsPaymentsEnabled: user.notificationsPaymentsEnabled !== false,
            notificationsReviewsEnabled: user.notificationsReviewsEnabled !== false,
        } : null;
    }

    async updateHelperAvailability(actor, availability) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId) || !availability || typeof availability.active !== "boolean") return false;
        const userId = new ObjectId(identity.userId);
        const user = await this.users.findOne({ _id: userId }, { projection: { _id: 1 } });
        if (!user) return false;
        if (!availability.active) {
            await this.users.updateOne({ _id: userId }, { $set: { availableForQuests: false, availabilityExpiresAt: null } });
            return true;
        }
        const categories = availability.categories;
        const region = availability.region;
        const note = availability.note;
        if (!Array.isArray(categories) || categories.length < 1 || categories.length > QUEST_CATEGORIES.length
            || categories.some(category => !QUEST_CATEGORIES.includes(category))
            || !CAMPUS_REGIONS.includes(region) || typeof note !== "string" || note.length > 140) return false;
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 2 * 60 * 60 * 1000);
        const result = await this.users.updateOne({ _id: userId }, { $set: {
            availableForQuests: true,
            availabilityCategories: [...new Set(categories)],
            availabilityCampusRegion: region,
            availabilityNote: sanitizeText(note, 140),
            availabilityExpiresAt: expiresAt,
            availabilityUpdatedAt: now,
        } });
        return result.matchedCount === 1;
    }

    async getHelperAvailability(actor) {
        const identity = actorIdentity(actor);
        if (!schemas.objectId(identity.userId)) return null;
        const user = await this.users.findOne({ _id: new ObjectId(identity.userId) }, { projection: {
            availableForQuests: 1, availabilityCategories: 1, availabilityCampusRegion: 1, availabilityNote: 1, availabilityExpiresAt: 1,
        } });
        if (!user) return null;
        const active = user.availableForQuests === true && user.availabilityExpiresAt instanceof Date && user.availabilityExpiresAt > new Date();
        return {
            active,
            categories: active && Array.isArray(user.availabilityCategories) ? user.availabilityCategories.filter(value => QUEST_CATEGORIES.includes(value)) : [],
            region: active && CAMPUS_REGIONS.includes(user.availabilityCampusRegion) ? user.availabilityCampusRegion : null,
            note: active ? sanitizeText(user.availabilityNote ?? "", 140) : "",
            expiresAt: active ? user.availabilityExpiresAt : null,
        };
    }

    async getAvailableHelpers(viewer) {
        const viewerIdentity = actorIdentity(viewer);
        const viewerId = schemas.objectId(viewerIdentity.userId) ? new ObjectId(viewerIdentity.userId) : null;
        const viewerRecord = await this.users.findOne(viewerId ? { _id: viewerId } : { kerb: viewerIdentity.kerb }, { projection: { _id: 1, kerb: 1, blocked: 1, blockedUserIds: 1 } });
        if (!viewerRecord) return [];
        const now = new Date();
        const candidates = await this.users.find({
            availableForQuests: true,
            availabilityExpiresAt: { $gt: now },
            publicDiscoveryEnabled: { $ne: false },
            moderationStatus: { $nin: ["suspended", "permanently_suspended", "deactivated", "deleted"] },
            deletedAt: null,
            deactivatedAt: null,
        }, { projection: {
            _id: 1, kerb: 1, name: 1, pfp: 1, blocked: 1, blockedUserIds: 1,
            availabilityCategories: 1, availabilityCampusRegion: 1, availabilityNote: 1, availabilityExpiresAt: 1,
        } }).sort({ availabilityUpdatedAt: -1 }).limit(50).toArray();
        return candidates.filter(user => user.kerb && CAMPUS_REGIONS.includes(user.availabilityCampusRegion)
            && !(viewerRecord.blockedUserIds ?? []).some(id => String(id) === String(user._id))
            && !(user.blockedUserIds ?? []).some(id => String(id) === String(viewerRecord._id))
            && !(viewerRecord.blocked ?? []).includes(user.kerb)
            && !(user.blocked ?? []).includes(viewerRecord.kerb)).map(user => ({
                kerb: user.kerb,
                name: user.name ?? user.kerb,
                pfp: user.pfp ? `/api/images/${user.pfp}` : null,
                categories: Array.isArray(user.availabilityCategories) ? user.availabilityCategories.filter(value => QUEST_CATEGORIES.includes(value)) : [],
                region: user.availabilityCampusRegion,
                note: sanitizeText(user.availabilityNote ?? "", 140),
                expiresAt: user.availabilityExpiresAt,
            }));
    }

    static get REVIEW_TAGS() { return REVIEW_TAGS; }
    static get REVIEW_REPORT_REASONS() { return REVIEW_REPORT_REASONS; }
    static get REVIEW_REPORT_ACTIONS() { return ["hide", "keep"]; }
    static get PAYMENT_METHODS() { return PAYMENT_METHODS; }
    static get DISPUTE_REASONS() { return DISPUTE_REASONS; }
    static get USER_REPORT_REASONS() { return USER_REPORT_REASONS; }
}

module.exports = DBController;
module.exports.ratingSummary = ratingSummary;
module.exports.sanitizeText = sanitizeText;
module.exports.publicQuest = publicQuest;
