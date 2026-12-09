import express from "express";
import { httpServerHandler } from "cloudflare:node";
import DBController from "./db-connect.js";
import { ObjectId } from "bson";
import { createHash, timingSafeEqual } from "node:crypto";
import locationService from "./location-service.js";
import auth from "./auth.js";
import { verifyAccessAssertion, localAccessIdentity } from "./access-auth.js";
import inputValidation from "./validation.js";
import { MAX_MESSAGE_IMAGES, receiveImage, sanitizeImage } from "./image-upload.js";
import moderationPolicy from "./moderation-policy.js";
import { resolveModerationMode } from "./moderation-mode.js";
import discovery from "./user-discovery.js";
import deliveryPolicy from "./delivery-policy.js";
import routingProviderPolicy from "./routing-provider-policy.js";
import writeLogging from "./db-write-context.js";

let env = {};
let moderationMode;
let production = false;
let db;
const CURRENT_TERMS_VERSION = "busy-beaver-community-guidelines-2026-12-v1";

const app = express();
const { requireAuthentication, isQuestParticipant, toAuthenticatedUser } = auth;
const { schemas, parseReward } = inputValidation;
const { acquireRouteSlot } = routingProviderPolicy;

app.disable("x-powered-by");
app.get("/health/live", (_req, res) => res.status(200).json({ status: "ok" }));
app.get("/health/ready", async (_req, res) => {
    const missingConfiguration = [];
    if (!env.SIDEQUEST_DB) missingConfiguration.push("SIDEQUEST_DB");
    if (production && (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD)) missingConfiguration.push("Cloudflare Access");
    let database = "unavailable";
    try { await db.ping(); database = "connected"; } catch { /* Keep diagnostics safe and concise. */ }
    const ready = database === "connected" && missingConfiguration.length === 0;
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not_ready", checks: { database, signIn: production ? (env.ACCESS_AUD && env.ACCESS_TEAM_DOMAIN ? "configured" : "not_configured") : "local_demo_identity" }, missingConfiguration });
});
app.use((_req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Frame-Options", "DENY");
    res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
    if (production) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
});

app.use((req, _res, next) => {
    if (!req.path.startsWith("/api/")) return next();
    const endpoint = req.path.replace(/\/[a-f\d]{24}(?=\/|$)/gi, "/:id");
    return writeLogging.runWithDatabaseWriteContext({ endpoint, method: req.method }, next);
});

app.use(express.json({ limit: "256kb" }));
const writeRateLimits = new Map();
function queueNotification(label, recipient, notification, dedupeKey) {
    if (!recipient) return;
    void Promise.resolve().then(() => dedupeKey
        ? db.addNotificationOnce(recipient, notification, dedupeKey)
        : db.addNotification(recipient, notification))
        .catch(error => console.error(`${label}:`, error.name));
}
function rateLimited(req, res, bucket, maxHits, windowMs = 60000) {
    const now = Date.now();
    const key = `${bucket}:${req.get("cf-connecting-ip") || req.ip || "unknown"}`;
    const current = writeRateLimits.get(key) ?? { count: 0, expires: now + windowMs };
    if (current.expires <= now) { current.count = 0; current.expires = now + windowMs; }
    current.count += 1;
    writeRateLimits.set(key, current);
    if (writeRateLimits.size > 5000) for (const [entry, value] of writeRateLimits) if (value.expires <= now) writeRateLimits.delete(entry);
    if (current.count <= maxHits) return false;
    res.set("Retry-After", String(Math.max(1, Math.ceil((current.expires - now) / 1000))))
        .status(429).json({ msg: "Too many requests. Please wait and try again." });
    return true;
}

app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
        const allowedOrigins = new Set();
        for (const value of [env.APP_BASE_URL, env.FRONTEND_URL, env.FRONTEND_ORIGIN]) {
            try { if (value) allowedOrigins.add(new URL(value).origin); } catch { /* Invalid configuration is ignored. */ }
        }
        if (!production) for (const value of ["http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173", "http://localhost:5174", "http://127.0.0.1:5174", "http://[::1]:5174", "http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:8787", "http://127.0.0.1:8787"]) allowedOrigins.add(value);
        const sameOrigin = `${req.protocol}://${req.get("host")}`;
        const originHeader = req.get("origin");
        let sourceOrigin = originHeader;
        if (!sourceOrigin && req.get("referer")) {
            try { sourceOrigin = new URL(req.get("referer")).origin; } catch { sourceOrigin = ""; }
        }
        if (!sourceOrigin || (!allowedOrigins.has(sourceOrigin) && sourceOrigin !== sameOrigin)
            || req.get("sec-fetch-site") === "cross-site") {
            return res.status(403).json({ msg: "Request origin could not be verified." });
        }
    }
    next();
});
const activityWriteTimes = new Map();
const ACTIVITY_WRITE_INTERVAL_MS = 30 * 60 * 1000;
app.use("/api", async (req, res, next) => {
    req.isAuthenticated = () => false;
    req.auth = null;
    try {
        let identity;
        const assertion = req.get("cf-access-jwt-assertion");
        if (assertion) identity = await verifyAccessAssertion(assertion, env);
        else identity = localAccessIdentity(env);
        if (!identity) return next();
        const kerb = identity.email.split("@")[0];
        if (!schemas.kerb(kerb)) return res.status(403).json({ msg: "This MIT email does not map to a valid SideQuest username." });

        const externalIdentityId = identity.subject || identity.email;
        let user = await db.users.findOne({ identityProvider: "cloudflare-access", externalIdentityId });
        // Accounts created before stable provider subjects were stored remain linked
        // through the exact, already-verified MIT email that created the link.
        if (!user && externalIdentityId !== identity.email) {
            user = await db.users.findOne({ identityProvider: "cloudflare-access", externalIdentityId: identity.email });
        }
        if (!user) {
            const usernameAccount = await db.users.findOne({ kerb });
            if (usernameAccount) {
                const alreadyLinkedToThisIdentity = usernameAccount.identityProvider === "cloudflare-access"
                    && [externalIdentityId, identity.email].includes(usernameAccount.externalIdentityId);
                if (!alreadyLinkedToThisIdentity) {
                    return res.status(409).json({ msg: "A SideQuest account already uses this MIT username but is not linked to your verified Touchstone identity. Contact SideQuest support to link it safely." });
                }
                user = usernameAccount;
            }
        }
        if (!user) {
            const now = new Date();
            await db.users.updateOne({ kerb }, { $setOnInsert: {
                kerb, kerbSearch: kerb.toLowerCase(), name: identity.name || kerb, namePrefixes: [identity.name || kerb],
                bio: "", createdAt: now, roles: [], strikes: 0, moderationStatus: "active", blocked: [], blockedUserIds: [],
                pfp: null, banner: null, interests: [], campusRegion: null, personalizedRecommendationsEnabled: true, publicDiscoveryEnabled: true,
                identityProvider: "cloudflare-access", externalIdentityId,
                verifiedUniversityIdentityId: identity.email, identityVerificationStatus: "verified", email: identity.email,
            } }, { upsert: true });
            user = await db.users.findOne({ identityProvider: "cloudflare-access", externalIdentityId });
            if (!user) user = await db.users.findOne({ kerb });
        }
        if (!user) return res.status(503).json({ msg: "Could not prepare your SideQuest account." });
        const legacyEmailLink = user.identityProvider === "cloudflare-access" && user.externalIdentityId === identity.email;
        if (user.identityProvider !== "cloudflare-access"
            || (user.externalIdentityId !== externalIdentityId && !legacyEmailLink)) {
            return res.status(409).json({ msg: "A SideQuest account already uses this MIT username but is not linked to your verified Touchstone identity. Contact SideQuest support to link it safely." });
        }
        if (legacyEmailLink || user.identityVerificationStatus !== "verified" || (identity.name && !user.name)) {
            await db.users.updateOne({ _id: user._id }, {
                $set: {
                    identityProvider: "cloudflare-access", externalIdentityId,
                    verifiedUniversityIdentityId: identity.email, identityVerificationStatus: "verified",
                    email: identity.email, lastSignedInAt: new Date(),
                    ...(identity.name && !user.name ? { name: identity.name, namePrefixes: [identity.name] } : {}),
                },
            });
            user = await db.users.findOne({ _id: user._id });
        }
        req.user = user;
        req.auth = toAuthenticatedUser(user);
        req.isAuthenticated = () => Boolean(req.auth?.userId);
        next();
    } catch (error) {
        console.error("Access identity could not be verified:", error.name);
        res.status(401).json({ msg: "Sign in with your verified MIT email to continue." });
    }
});
app.use("/api", (req, _res, next) => {
    const userId = req.auth?.userId;
    const now = Date.now();
    if (userId && now - (activityWriteTimes.get(userId) ?? 0) > ACTIVITY_WRITE_INTERVAL_MS) {
        activityWriteTimes.set(userId, now);
        if (activityWriteTimes.size > 10000) for (const [id, timestamp] of activityWriteTimes) if (now - timestamp > 24 * 60 * 60 * 1000) activityWriteTimes.delete(id);
        void db.users.updateOne({ _id: new ObjectId(userId) }, { $set: { lastActiveAt: new Date(now) } }).catch(error => console.error("Could not update user activity:", error.name));
    }
    next();
});
app.use("/api", (req, res, next) => {
    const isTermsExempt = (req.method === "GET" && req.path === "/auth-status")
        || (req.method === "GET" && req.path === "/auth-redirect")
        || (req.method === "POST" && req.path === "/terms/accept")
        || (req.method === "DELETE" && req.path === "/logout");
    if (req.isAuthenticated() && req.user?.termsAcceptedVersion !== CURRENT_TERMS_VERSION && !isTermsExempt) {
        return res.status(428).json({ code: "TERMS_ACCEPTANCE_REQUIRED", msg: "Review and accept the current Busy Beaver Community Guidelines to continue." });
    }
    const publicRoute = (req.method === "GET" && ["/auth-status", "/admin/status"].includes(req.path))
        || (req.method === "POST" && req.path === "/internal/background-jobs")
        || (req.method === "DELETE" && req.path === "/logout");
    return publicRoute ? next() : requireAuthentication(req, res, next);
});
const { sanitizeText } = DBController;

function backgroundJobAuthorized(req) {
    const secret = env.BACKGROUND_JOB_SECRET;
    const supplied = req.get("authorization") ?? "";
    const expected = secret ? `Bearer ${secret}` : "";
    const suppliedBuffer = Buffer.from(supplied);
    const expectedBuffer = Buffer.from(expected);
    return Boolean(secret && suppliedBuffer.length === expectedBuffer.length && timingSafeEqual(suppliedBuffer, expectedBuffer));
}

function adminKerbs() {
    return new Set((env.ADMIN_KERBS ?? "").split(",").map(value => value.trim()).filter(Boolean));
}

function moderatorKerbs() {
    return new Set([...(env.MODERATOR_KERBS ?? "").split(","), ...adminKerbs()].map(value => value.trim()).filter(Boolean));
}

function requireAdmin(req, res) {
    if (!req.auth) return false; // Authentication is enforced by the API middleware.
    if (!req.auth.roles.some(role => ["admin", "moderator"].includes(role)) && !moderatorKerbs().has(req.auth.kerb)) {
        res.status(403).json({ msg: "Moderator access is required." });
        return false;
    }
    return true;
}

function screenQuestForCurrentMode(details) {
    if (moderationMode === "auto_approve") {
        return { action: "allow", policyVersion: moderationPolicy.MODERATION_POLICY_VERSION, categories: [], signals: [], source: "development_auto_approve" };
    }
    const screening = moderationMode === "basic"
        ? moderationPolicy.screenBasicQuest(details)
        : moderationPolicy.screenQuest(details);
    return { ...screening, source: moderationMode === "basic" ? "basic_policy" : "full_policy" };
}

function moderationHistoryEntry(screening) {
    return {
        action: screening.action === "allow" ? "approved" : "submitted_for_review",
        source: screening.source,
        policyVersion: screening.policyVersion,
        categories: screening.categories,
        signals: screening.signals.map(({ id, category, confidence }) => ({ id, category, confidence })),
        at: new Date(),
    };
}

function summarizeQuestTitle(description) {
    const firstSentence = description.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/)[0]
        .replace(/[.!?]+$/, "")
        .replace(/^(?:please\s+)?(?:can|could) someone\s+/i, "")
        .replace(/^(?:please\s+)?(?:i need help with|need help with|help me with)\s+/i, "");
    const words = firstSentence.split(" ");
    let title = "";
    for (const word of words) {
        const next = title ? `${title} ${word}` : word;
        if (next.length > 54) break;
        title = next;
    }
    if (!title) title = firstSentence.slice(0, 54).trimEnd();
    return `${title.charAt(0).toLocaleUpperCase()}${title.slice(1)}${title.length < firstSentence.length ? "…" : ""}`;
}

let apiReadyPromise;
let startupFailure = null;
let apiReadyRetryAfter = 0;
function initializeApi(runtimeEnv = {}) {
    if (apiReadyPromise) return apiReadyPromise;
    if (Date.now() < apiReadyRetryAfter) return Promise.resolve(false);
    if (!runtimeEnv.SIDEQUEST_DB) return Promise.resolve(false);
    env = runtimeEnv;
    production = env.NODE_ENV === "production";
    moderationMode = resolveModerationMode(env);
    db = new DBController(env.SIDEQUEST_DB);
    app.set("trust proxy", production ? 1 : false);
    apiReadyPromise = (async () => {
    await db.connect();

    app.get("/api/auth-status", async (req, res, next) => {
        try {
            const isLoggedIn = req.isAuthenticated();
            const accountSuspended = isLoggedIn ? await db.userIsSuspended(req.auth) : false;
            return res.json({
                isLoggedIn,
                accountSuspended,
                name: req.user?.name ?? "",
                kerb: req.user?.kerb ?? "",
                termsAcceptedVersion: req.user?.termsAcceptedVersion ?? null,
                identityVerificationStatus: req.auth?.identityVerificationStatus ?? "unverified",
            });
        } catch (error) { return next(error); }
    });

    app.post("/api/terms/accept", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "Sign in before accepting the Busy Beaver Community Guidelines." });
        if (rateLimited(req, res, "terms-acceptance", 6)) return;
        if (req.body?.accepted !== true || req.body?.version !== CURRENT_TERMS_VERSION) return res.status(400).json({ msg: "Review and accept the current Community Guidelines before continuing." });
        try {
            if (!await db.acceptTerms(req.auth, CURRENT_TERMS_VERSION)) return res.status(404).json({ msg: "Your Busy Beaver account could not be found." });
            return res.json({ result: "success", version: CURRENT_TERMS_VERSION });
        } catch (error) { return next(error); }
    });

    app.get("/api/auth-redirect", (req, res) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "Sign in with your verified MIT email to continue." });
        return res.redirect(302, "/app?page=map");
    });

    app.post("/api/internal/background-jobs", async (req, res, next) => {
        if (!env.BACKGROUND_JOB_SECRET) return res.status(503).json({ msg: "Background job authentication is not configured." });
        if (!backgroundJobAuthorized(req)) return res.status(401).json({ msg: "Unauthorized." });
        try {
            return res.json({ status: "completed", ...(await runBackgroundJobs()) });
        } catch (error) { return next(error); }
    });

    app.post("/api/images", (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (rateLimited(req, res, "image-upload", 12, 10 * 60 * 1000)) return;
        const purpose = req.query.purpose;
        if (!["quest", "completion", "message", "profile"].includes(purpose)) return res.status(400).json({ msg: "Choose a valid image purpose." });
        receiveImage(req, res, async () => {
            try {
                if (!req.file) return res.status(400).json({ msg: "Choose an image to upload." });
                const sanitized = await sanitizeImage(req.file);
                const stored = await db.storeSanitizedImage(req.auth, purpose, sanitized);
                return res.status(201).json({ data: stored });
            } catch (error) {
                if (error?.statusCode) return res.status(error.statusCode).json({ msg: error.message });
                if (error?.code === "IMAGE_STORAGE_LIMIT") return res.status(413).json({ msg: error.message });
                return next(error);
            }
        });
    });

    app.get("/api/images/:id", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).end();
        if (!schemas.objectId(req.params.id)) return res.status(404).end();
        try {
            const image = await db.getImageForViewer(req.params.id, req.auth);
            if (!image) return res.status(404).end();
            const bytes = Buffer.isBuffer(image.bytes) ? image.bytes : Buffer.from(image.bytes?.value?.(true) ?? []);
            if (!bytes.length) return res.status(404).end();
            res.set({
                "Content-Type": "image/webp",
                "Content-Length": String(bytes.length),
                "Content-Disposition": `inline; filename="${image._id}.webp"`,
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
                "Cache-Control": "private, no-store",
            });
            return res.send(bytes);
        } catch (error) { return next(error); }
    });


    app.post("/api/resolve-address", async (req, res) => {
        if (rateLimited(req, res, "resolve-address", 10, 60 * 1000)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const text = typeof req.body?.address === "string" ? req.body.address : "";
        const roomNumber = typeof req.body?.roomNumber === "string" ? req.body.roomNumber : "";
        try {
            const result = await locationService.geocodeLegacyAddress(text, roomNumber);
            if (result.error) return res.status(422).json({ msg: result.error });
            if (result.needsConfirmation) return res.status(409).json({ needsConfirmation: true, suggestions: result.suggestions });
            return res.json({ data: result.location });
        } catch (error) { return res.status(502).json({ msg: error.message || "The location service is temporarily unavailable." }); }
    });

    app.post("/api/post-request", async (req, res, next) => {
        if (rateLimited(req, res, "post-request", 8, 60 * 60 * 1000)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ result: "fail", msg: "You need to log in first" });
        const idempotencyKey = req.get("Idempotency-Key");
        if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) return res.status(400).json({ msg: "A valid request key is required. Refresh the form and try again." });
        const body = req.body ?? {};
        const { title: rawTitle, description, category, pay, start, end, paymentMethod } = body;
        const rewardCents = parseReward(pay) ?? NaN;
        if (!schemas.category(category)) return res.status(400).json({ result: "fail", msg: "Choose a quest category." });
        if (!schemas.paymentMethod(paymentMethod)) return res.status(400).json({ result: "fail", msg: "Choose a payment method." });
        if ((rawTitle != null && !schemas.boundedText(rawTitle, 80)) || !schemas.boundedText(description, 1000)
            || !Number.isFinite(pay) || !Number.isSafeInteger(rewardCents) || rewardCents < 300 || rewardCents / 100 !== pay) {
            return res.status(400).json({ result: "fail", msg: `Enter a quest title (up to 80 characters), description (up to 1,000 characters), and reward from $3.00 through $${(inputValidation.MAX_REWARD_CENTS / 100).toFixed(2)}.` });
        }
        const questStart = start == null ? new Date().toISOString() : start;
        const startMs = schemas.isoDateTime(questStart) ? Date.parse(questStart) : NaN;
        const endMs = schemas.isoDateTime(end) ? Date.parse(end) : NaN;
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs) || endMs <= Date.now()) return res.status(400).json({ result: "fail", msg: "Choose a future deadline." });
        if (Object.prototype.hasOwnProperty.call(body, "imageUrl")) return res.status(400).json({ msg: "Upload the quest image first, then submit its image ID." });
        const imageIds = Array.isArray(body.imageIds) ? body.imageIds.map(String) : body.imageId ? [String(body.imageId)] : [];
        if ((body.imageIds != null && (!Array.isArray(body.imageIds) || body.imageIds.length > 4))
            || new Set(imageIds).size !== imageIds.length || imageIds.some(id => !schemas.objectId(id))) return res.status(400).json({ msg: "Choose up to 4 valid quest photos." });
        if (imageIds.length) {
            const ownedImages = await Promise.all(imageIds.map(id => db.getOwnedImage(id, req.auth, "quest")));
            if (ownedImages.some(image => !image)) return res.status(400).json({ msg: "Upload valid quest photos before posting." });
        }
        const imageId = imageIds[0] ?? "";

        let suspended, pickupResult, dropoffResult;
        const singleLocationQuest = category !== "Delivery" && body.location != null
            && body.pickupLocation == null && body.dropoffLocation == null && body.pickup == null && body.dropoff == null;
        try {
            if (singleLocationQuest) {
                [suspended, pickupResult] = await Promise.all([
                    db.userIsSuspended(req.auth),
                    locationService.resolveLocation(body.location),
                ]);
                dropoffResult = pickupResult;
            } else {
                [suspended, pickupResult, dropoffResult] = await Promise.all([
                    db.userIsSuspended(req.auth),
                    locationService.resolveLocation(body.pickupLocation ?? body.pickup),
                    locationService.resolveLocation(body.dropoffLocation ?? body.dropoff),
                ]);
            }
        } catch (error) {
            if (error?.name === "TimeoutError" || error?.name === "AbortError") return res.status(502).json({ msg: "The location service timed out. Please try again." });
            if (error instanceof TypeError) return res.status(502).json({ msg: "The location service is unavailable. Please try again." });
            return next(error);
        }
        if (suspended) return res.status(403).json({ result: "fail", msg: "Your account is suspended and cannot post quests." });
        if (pickupResult.needsConfirmation || dropoffResult.needsConfirmation) {
            return res.status(409).json({ needsConfirmation: true, msg: singleLocationQuest ? "Confirm the quest location from the suggestions." : "Confirm the pickup and drop-off locations from the suggestions.", pickupSuggestions: pickupResult.suggestions ?? [], dropoffSuggestions: dropoffResult.suggestions ?? [] });
        }
        if (pickupResult.error || dropoffResult.error) return res.status(422).json({ msg: pickupResult.error || dropoffResult.error });
        const pickupLocation = pickupResult.location;
        const dropoffLocation = dropoffResult.location;
        const policyError = [pickupLocation, dropoffLocation].some(location => /\b(steam tunnels?|hvac|rooftops?|domes?|construction sites?|locked (?:office|lab|laboratory|room|building|area)|private (?:area|building|residence))\b/i.test(`${location.formattedAddress} ${location.roomNumber ?? ""} ${location.additionalInstructions ?? ""}`));
        if (policyError) return res.status(400).json({ msg: "Choose an accessible public address. Restricted or locked locations cannot be used." });
        if ([pickupLocation, dropoffLocation].some(location => /\bresidence hall\b/i.test(`${location.formattedAddress} ${location.buildingName ?? ""}`) && !/\b(front desk|lobby|authorized entrance)\b/i.test(`${location.formattedAddress} ${location.roomNumber ?? ""} ${location.additionalInstructions ?? ""}`))) return res.status(400).json({ msg: "For residence halls, meet at the lobby or front desk unless you have authorization to enter." });
        const cleanTitle = sanitizeText(rawTitle ?? summarizeQuestTitle(description), 80);
        const cleanDescription = sanitizeText(description, 1000);
        if (!cleanTitle || !cleanDescription) return res.status(400).json({ msg: "Enter a quest title and description." });
        const payload = {
            requester: req.user.kerb,
            requesterId: req.auth.userId,
            description: cleanDescription,
            title: cleanTitle,
            category,
            rewardCents,
            paymentMethod,
            start: new Date(startMs).toISOString(),
            end: new Date(endMs).toISOString(),
            pickup: [pickupLocation.formattedAddress, pickupLocation.roomNumber ? `Room ${pickupLocation.roomNumber}` : "", pickupLocation.additionalInstructions ? `Instructions: ${pickupLocation.additionalInstructions}` : ""].filter(Boolean).join(", "),
            dropoff: [dropoffLocation.formattedAddress, dropoffLocation.roomNumber ? `Room ${dropoffLocation.roomNumber}` : "", dropoffLocation.additionalInstructions ? `Instructions: ${dropoffLocation.additionalInstructions}` : ""].filter(Boolean).join(", "),
            pickupLocation,
            dropoffLocation,
            lat: pickupLocation.lat,
            lng: pickupLocation.lng,
            ...(imageId ? { imageId } : {}),
            ...(imageIds.length ? { imageIds } : {}),
            idempotencyKey,
            payloadFingerprint: createHash("sha256").update(JSON.stringify({ cleanTitle, cleanDescription, category, rewardCents, paymentMethod, startMs, endMs, pickupLocation, dropoffLocation, imageIds })).digest("hex"),
        };
        const screening = screenQuestForCurrentMode({ title: payload.title, description: payload.description, category, pickup: payload.pickup, dropoff: payload.dropoff, hasImage: Boolean(imageIds.length) });
        if (screening.action === "reject") return res.status(422).json({ msg: "This quest request conflicts with SideQuest’s safety policy. Edit the request to remove the prohibited activity.", categories: screening.categories });
        payload.moderationStatus = screening.action === "review" ? "pending_review" : "approved";
        payload.moderationPolicyVersion = screening.policyVersion;
        payload.moderationSource = screening.source;
        payload.moderationHistoryEntry = moderationHistoryEntry(screening);
        payload.moderationCategories = screening.categories;
        payload.moderationSignals = screening.signals.map(({ id, category: signalCategory, confidence }) => ({ id, category: signalCategory, confidence }));
        let request;
        try { request = await db.postRequest(payload); }
        catch (error) { return next(error); }
        if (request?.conflict) return res.status(409).json({ msg: "This request key was already used for a different quest. Refresh the form before submitting again." });
        if (!request) return res.status(403).json({ result: "fail", msg: "Your account is suspended and cannot post quests." });
        const created = request.data ?? request;
        const { idempotencyKey: _idempotencyKey, payloadFingerprint: _payloadFingerprint, requesterId: _requesterId, helperId: _helperId, ...publicRequest } = created;
        return res.status(request.duplicate ? 200 : 201).json({ result: "success", msg: publicRequest.moderationStatus === "pending_review" ? "Quest submitted for moderator review" : "Created quest", data: publicRequest });
    });

    app.put("/api/requests/:id", async (req, res, next) => {
        if (rateLimited(req, res, "edit-request", 30)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid request ID" });
        const { description, category, pay, start, end } = req.body ?? {};
        const rewardCents = parseReward(pay) ?? NaN;
        if (!schemas.category(category)) return res.status(400).json({ msg: "Choose a quest category." });
        if (!schemas.boundedText(description, 150)
            || !Number.isFinite(pay) || !Number.isSafeInteger(rewardCents) || rewardCents < 300 || rewardCents / 100 !== pay) {
            return res.status(400).json({ msg: `Enter a description and a reward from $3.00 through $${(inputValidation.MAX_REWARD_CENTS / 100).toFixed(2)}.` });
        }
        const startMs = schemas.isoDateTime(start) ? Date.parse(start) : NaN;
        const endMs = schemas.isoDateTime(end) ? Date.parse(end) : NaN;
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs) || endMs <= Date.now()) return res.status(400).json({ msg: "Choose a future deadline after the start time." });
        try {
            const cleanDescription = sanitizeText(description, 150);
            const currentQuest = await db.getRequestById(req.params.id);
            if (!currentQuest || !isQuestParticipant(currentQuest, req.auth)) return res.status(404).json({ msg: "Quest not found." });
            const screening = screenQuestForCurrentMode({ title: summarizeQuestTitle(cleanDescription), description: cleanDescription, category, pickup: currentQuest.pickup, dropoff: currentQuest.dropoff, hasImage: Boolean(currentQuest.imageId) });
            if (screening.action === "reject") return res.status(422).json({ msg: "This quest request conflicts with SideQuest’s safety policy. Edit the request to remove the prohibited activity.", categories: screening.categories });
            const request = await db.updateOpenRequest(req.params.id, req.auth, {
                description: cleanDescription, title: summarizeQuestTitle(cleanDescription), category,
                rewardCents, pay, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), expiresAt: new Date(endMs),
                moderationStatus: screening.action === "review" ? "pending_review" : "approved",
                moderationPolicyVersion: screening.policyVersion, moderationSource: screening.source,
                moderationHistoryEntry: moderationHistoryEntry(screening), moderationCategories: screening.categories,
                moderationSignals: screening.signals.map(({ id, category: signalCategory, confidence }) => ({ id, category: signalCategory, confidence })),
            });
            if (!request) return res.status(409).json({ msg: "This quest can no longer be edited, or its 24-hour extension window has ended." });
            res.json({ result: "success", data: request });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/extend", async (req, res, next) => {
        if (rateLimited(req, res, "extend-expired-quest", 20)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid request ID." });
        const endMs = schemas.isoDateTime(req.body?.end) ? Date.parse(req.body.end) : NaN;
        if (!Number.isFinite(endMs) || endMs <= Date.now()) return res.status(400).json({ msg: "Choose a future deadline." });
        try {
            const request = await db.extendExpiredQuest(req.params.id, req.auth, new Date(endMs).toISOString());
            if (!request) return res.status(409).json({ msg: "Only your expired, unaccepted quest can be extended within its 24-hour grace period." });
            res.json({ result: "success", data: request });
        } catch (error) { next(error); }
    });

    app.post("/api/toggle-block", async (req, res) => {
        if (rateLimited(req, res, "toggle-block", 30)) return;
        if (!req.isAuthenticated()) {
            res.status(401).json({
                result: "fail",
                msg: "You need to log in first"
            })
            return;
        }
        const dest = req.body?.dest;
        if (typeof dest !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(dest) || dest === req.user.kerb) return res.status(400).json({ msg: "Choose another valid user." });
        const blocked = await db.toggleBlock(req.auth, dest);
        if (blocked == null) return res.status(404).json({ msg: "User not found." });
        res.status(200).json({
            result: "success",
            blocked,
            msg: blocked ? "User blocked." : "User unblocked."
        })
    })

    app.post("/api/signup", async (req, res) => {
        if (rateLimited(req, res, "signup", 5, 60 * 60 * 1000)) return;
        const { kerb, name, password } = req.body ?? {};
        return res.status(410).json({ result: "fail", msg: "SideQuest sign-in now uses verified MIT email through Cloudflare Access." });
    });

    app.post("/api/login", (_req, res) => {
        return res.status(410).json({ result: "fail", msg: "SideQuest sign-in now uses verified MIT email through Cloudflare Access." });
    });

    app.delete("/api/logout", async (req, res, next) => {
        try {
            if (req.isAuthenticated()) await db.stopQuestLocationSharingForHelper(req.auth);
            res.json({ result: "success", logoutUrl: "/cdn-cgi/access/logout" });
        } catch (error) { next(error); }
    });

    app.get("/api/get-all-requests", async (req, res) => {
        if (!req.isAuthenticated()) {
            res.status(401).json({
                result: "fail",
                msg: "You need to log in first"
            })
            return;
        }
        const requests = await db.getAllRequests(req.auth);
        const kerbs = [...new Set(requests.map(request => request.requester).filter(Boolean))];
        const owners = await Promise.all(kerbs.map(async kerb => {
            const profile = await db.getUserMetrics(kerb);
            return profile ? [kerb, profile] : null;
        }));
        const profiles = new Map(owners.filter(Boolean));
        res.status(200).json({
            result: "success",
            data: requests.map(request => {
                const profile = profiles.get(request.requester);
                return { ...request, requesterName: profile?.name ?? request.requester, requesterRating: profile?.rating ?? null, requesterReviewCount: profile?.reviewCount ?? 0 };
            })
        })
    })

    app.get("/api/quests/:id", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID" });
        try {
            const quest = await db.getQuestForViewer(req.params.id, req.auth);
            if (!quest) return res.status(404).json({ msg: "Quest not found or no longer available." });
            const kerbs = [quest.requester, quest.helper].filter(Boolean);
            const [users, requesterMetrics] = await Promise.all([
                db.users.find({ kerb: { $in: kerbs } }, { projection: { kerb: 1, name: 1 } }).toArray(),
                quest.requester ? db.getUserMetrics(quest.requester) : null,
            ]);
            const names = new Map(users.map(user => [user.kerb, user.name]));
            res.json({ data: { ...quest, requesterName: names.get(quest.requester) ?? quest.requester, requesterRating: requesterMetrics?.rating ?? null, helperName: quest.helper ? names.get(quest.helper) ?? quest.helper : null } });
        } catch (error) { next(error); }
    });

    async function getDirections(req, res, next) {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (rateLimited(req, res, "quest-directions", 10)) return;
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        const mode = req.query.mode;
        if (!['foot', 'cycling', 'driving'].includes(mode)) return res.status(400).json({ msg: "Choose a supported directions mode." });
        try {
            const origin = req.method === "POST" ? req.body?.origin : null;
            if (req.method === "POST" && (!schemas.latitude(origin?.lat) || !schemas.longitude(origin?.lng))) return res.status(400).json({ msg: "Provide a valid route origin." });
            const context = await db.getQuestDirectionsContext(req.params.id, req.auth, origin, req.query.deliveryVersion);
            if (!context) return res.status(404).json({ msg: "Directions require a visible quest and a current route location." });
            const toRadians = degrees => degrees * Math.PI / 180;
            const latitudeDelta = toRadians(context.destination[0] - context.origin[0]);
            const longitudeDelta = toRadians(context.destination[1] - context.origin[1]);
            const latitude1 = toRadians(context.origin[0]);
            const latitude2 = toRadians(context.destination[0]);
            const haversineA = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2;
            const distanceKm = 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, haversineA)));
        const localAreaLimitKm = Number(env.ROUTE_LOCAL_DELIVERY_MAX_KM ?? 80.4672);
            if (!Number.isFinite(distanceKm) || !Number.isFinite(localAreaLimitKm) || localAreaLimitKm <= 0) return res.status(503).json({ msg: "Directions are temporarily unavailable." });
            if (distanceKm > localAreaLimitKm + 0.1) return res.status(422).json({ data: { code: "OutsideLocalArea" } });
            const routeSlot = await acquireRouteSlot(env.SIDEQUEST_DB);
            if (!routeSlot.allowed) return res.set("Retry-After", String(routeSlot.retryAfterSeconds)).status(429).json({ msg: "The routing service is busy. Please wait before trying again." });
            const router = mode === "foot" ? "routed-foot" : mode === "cycling" ? "routed-bike" : "routed-car";
            const coordinates = `${context.origin[1]},${context.origin[0]};${context.destination[1]},${context.destination[0]}`;
            const endpoint = `https://routing.openstreetmap.de/${router}/route/v1/driving/${coordinates}?overview=simplified&geometries=geojson&steps=false`;
            const providerResponse = await fetch(endpoint, {
                headers: {
                    Accept: "application/json",
                    "User-Agent": `SideQuest (+${env.APP_BASE_URL || "https://sidequest.pengen0427.workers.dev"})`,
                },
                signal: AbortSignal.timeout(8_000),
            });
            const providerData = await providerResponse.json().catch(() => null);
            if (providerResponse.status === 429) return res.set("Retry-After", providerResponse.headers.get("Retry-After") ?? "1").status(429).json({ msg: "The routing service is busy. Please wait before trying again." });
            if (providerData?.code === "NoRoute" || providerData?.code === "NoSegment" || (providerResponse.ok && !providerData?.routes?.[0]?.geometry?.coordinates?.length)) {
                return res.json({ data: { code: "NoRoute" } });
            }
            if (!providerResponse.ok) return res.status(502).json({ msg: "Directions are temporarily unavailable." });
            const route = providerData?.routes?.[0];
            const coordinatesOut = route?.geometry?.coordinates;
            if (!Array.isArray(coordinatesOut) || coordinatesOut.length < 2 || coordinatesOut.length > 5000) return res.status(502).json({ msg: "Directions are temporarily unavailable." });
            const points = coordinatesOut.map(([lng, lat]) => [lat, lng]);
            if (points.some(([lat, lng]) => !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180)) return res.status(502).json({ msg: "Directions are temporarily unavailable." });
            if (!Number.isFinite(route.duration) || route.duration < 0 || !Number.isFinite(route.distance) || route.distance < 0) return res.status(502).json({ msg: "Directions are temporarily unavailable." });
            return res.json({ data: { code: "Ok", points, duration: route.duration, distance: route.distance } });
        } catch (error) {
            if (error?.name === "TimeoutError" || error?.name === "AbortError") return res.status(504).json({ msg: "Directions are temporarily unavailable." });
            return next(error);
        }
    }
    app.get("/api/requests/:id/directions", getDirections);
    app.post("/api/requests/:id/directions", getDirections);

     app.get("/api/profile", async (req, res) => {
        if (!req.isAuthenticated()) {
            return res.status(401).json({
                msg: "You need to log in first"
            });
        }

        const [profile, leaderboard] = await Promise.all([db.getUserMetrics(req.auth, true), db.getLeaderboard(null)]);
        if (!profile) return res.status(404).json({ msg: "Profile not found." });
        const { userId: _userId, ...publicProfile } = profile;
        res.json({
            ...publicProfile,
            rank: leaderboard.findIndex(user => user.kerb === req.user.kerb) + 1,
            reviews: await db.publicReviews(profile.userId),
        });
    });

    app.get("/api/user-profiles/:kerb", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(req.params.kerb)) return res.status(400).json({ msg: "Invalid username." });
        try {
            if (await db.isBlockedEitherWay(req.auth, req.params.kerb)) return res.status(404).json({ msg: "Profile not found." });
            const [profile, leaderboard] = await Promise.all([
                db.getUserMetrics(req.params.kerb, req.params.kerb === req.user.kerb),
                db.getLeaderboard(null),
            ]);
            if (!profile) return res.status(404).json({ msg: "Profile not found." });
        const { kerb, name, bio, pfp, banner, createdAt, identityVerificationStatus, postedQuests, completedQuests, confirmedPayments, paymentConfirmationRate, totalConfirmedEarningsCents, rating, reviewCount, ratingAsRequester, reviewsAsRequester, ratingAsAcceptor, reviewsAsAcceptor, frequentTags, reviews, preferredPaymentMethod, paymentInstructions, moderationStatus, strikes } = profile;
            res.json({ kerb, name, bio, pfp, banner, createdAt, rank: leaderboard.findIndex(user => user.kerb === kerb) + 1, identityVerificationStatus, postedQuests, completedQuests, confirmedPayments, paymentConfirmationRate, totalConfirmedEarningsCents, rating, reviewCount, ratingAsRequester, reviewsAsRequester, ratingAsAcceptor, reviewsAsAcceptor, frequentTags, ...(req.params.kerb === req.user.kerb ? { preferredPaymentMethod, paymentInstructions, moderationStatus, strikes, reviews } : { reviews: await db.publicReviews(profile.userId) }) });
        } catch (error) { next(error); }
    });

    app.patch("/api/profile", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const name = sanitizeText(req.body?.name, 80);
        const bio = sanitizeText(req.body?.bio, 300);
        const profileImageId = req.body?.profileImageId;
        const profileBannerId = req.body?.profileBannerId;
        if (!name || typeof req.body?.bio !== "string" || req.body.bio.length > 300
            || !(profileImageId === null || schemas.objectId(profileImageId))
            || !(profileBannerId === undefined || profileBannerId === null || schemas.objectId(profileBannerId))) {
            return res.status(400).json({ msg: "Enter a name, keep your bio under 300 characters, and choose a valid profile photo." });
        }
        try {
            const updated = await db.updateUserProfile(req.auth, { name, bio, profileImageId, profileBannerId });
            if (!updated) return res.status(400).json({ msg: "That profile photo is invalid or your account could not be found." });
            return res.json({ result: "success" });
        } catch (error) { return next(error); }
    });

    app.get("/api/recommendations", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (rateLimited(req, res, "recommendations", 30)) return;
        try { res.json({ data: await db.getRecommendations(req.auth) }); }
        catch (error) { next(error); }
    });

    app.post("/api/payment-preference", async (req, res, next) => {
        if (rateLimited(req, res, "payment-preference", 20)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const { method, instructions } = req.body ?? {};
        if (!DBController.PAYMENT_METHODS.includes(method) || typeof instructions !== "string" || instructions.length > 160) {
            return res.status(400).json({ msg: "Choose a supported external payment method and keep instructions under 160 characters." });
        }
        try {
            const saved = await db.updatePaymentPreference(req.auth, method, sanitizeText(instructions, 160));
            if (!saved) return res.status(404).json({ msg: "Your SideQuest account could not be found. Sign in again and retry." });
            return res.json({ result: "success", msg: "Payment preference saved. It will be shared only with an accepted quest requester." });
        } catch (error) { return next(error); }
    });

    app.get("/api/admin/status", (req, res) => {
        res.json({ isAdmin: Boolean(req.auth && (req.auth.roles.some(role => ["admin", "moderator"].includes(role)) || moderatorKerbs().has(req.auth.kerb))) });
    });

    app.get("/api/admin/queue", async (req, res, next) => {
        if (!requireAdmin(req, res)) return;
        try { res.json(await db.adminQueue()); }
        catch (error) { next(error); }
    });

    app.get("/api/admin/dev/pending-test-quests", async (req, res, next) => {
        if (!requireAdmin(req, res)) return;
        if (production || env.ALLOW_LOCAL_DEMO_IDENTITY !== "true") return res.status(404).json({ msg: "Development moderation tools are unavailable." });
        try { return res.json({ quests: await db.developmentPendingTestQuests() }); }
        catch (error) { return next(error); }
    });

    app.post("/api/admin/dev/pending-test-quests/approve", async (req, res, next) => {
        if (rateLimited(req, res, "admin-dev-approve-test-quests", 5)) return;
        if (!requireAdmin(req, res)) return;
        if (production || env.ALLOW_LOCAL_DEMO_IDENTITY !== "true") return res.status(404).json({ msg: "Development moderation tools are unavailable." });
        const ids = req.body?.questIds;
        if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || ids.some(id => !schemas.objectId(id))) {
            return res.status(400).json({ msg: "Choose between 1 and 50 valid pending quest IDs." });
        }
        try { return res.json({ result: "success", ...(await db.approveDevelopmentTestQuests(ids, req.auth)) }); }
        catch (error) { return next(error); }
    });

    app.post("/api/admin/quest-moderation/:id/resolve", async (req, res, next) => {
        if (rateLimited(req, res, "admin-quest-moderation", 30)) return;
        if (!requireAdmin(req, res)) return;
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid moderation case ID." });
        const { action, decision } = req.body ?? {};
        const cleanDecision = sanitizeText(decision, 2000);
        if (!["approve", "reject"].includes(action) || !cleanDecision) return res.status(400).json({ msg: "Choose approve or reject and record a moderation reason." });
        try {
            const result = await db.resolveQuestModeration(req.params.id, req.auth, action, cleanDecision);
            if (!result) return res.status(409).json({ msg: "This moderation case has already been resolved or the quest is no longer pending." });
            void db.addNotificationOnce(result.requesterId ? { userId: result.requesterId, kerb: result.requester } : result.requester, { type: "quest_moderation", title: action === "approve" ? "Quest approved" : "Quest needs changes", message: action === "approve" ? "Your quest passed moderator review and is now visible." : `Your quest was not approved. ${cleanDecision}`, requestId: result.questId }, `quest-moderation:${result.questId}:${result.moderationStatus}`).catch(error => console.error("Could not queue moderation notification:", error.name));
            return res.json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.post("/api/admin/disputes/:id/resolve", async (req, res, next) => {
        if (rateLimited(req, res, "admin-dispute", 30)) return;
        if (!requireAdmin(req, res)) return;
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid dispute ID." });
        const { outcome, decision } = req.body ?? {};
        const cleanDecision = sanitizeText(decision, 2000);
        if (!["restore", "cancel"].includes(outcome) || !cleanDecision) return res.status(400).json({ msg: "Choose an outcome and record an administrative decision." });
        try {
            const result = await db.resolveDispute(req.params.id, req.auth, outcome, cleanDecision);
            if (!result) return res.status(409).json({ msg: "This dispute can no longer be resolved." });
            res.json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.post("/api/admin/reports/:id/resolve", async (req, res, next) => {
        if (rateLimited(req, res, "admin-report", 30)) return;
        if (!requireAdmin(req, res)) return;
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid report ID." });
        const decision = sanitizeText(req.body?.decision, 2000);
        if (!decision) return res.status(400).json({ msg: "Record a review decision." });
        try {
            const report = await db.resolveUserReport(req.params.id, req.auth, decision);
            if (!report) return res.status(409).json({ msg: "This report was already reviewed." });
            res.json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.post("/api/admin/review-reports/:id/resolve", async (req, res, next) => {
        if (rateLimited(req, res, "admin-review-report", 30)) return;
        if (!requireAdmin(req, res)) return;
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid review report ID." });
        const { action } = req.body ?? {};
        const decision = sanitizeText(req.body?.decision, 2000);
        if (!DBController.REVIEW_REPORT_ACTIONS.includes(action) || !decision) return res.status(400).json({ msg: "Choose an action and record an administrative decision." });
        try {
            const result = await db.resolveReviewReport(req.params.id, req.auth, action, decision);
            if (!result) return res.status(409).json({ msg: "This review report is no longer open." });
            res.json({ result: "success", data: result });
        } catch (error) { next(error); }
    });

    app.post("/api/admin/users/:kerb/moderate", async (req, res, next) => {
        if (rateLimited(req, res, "admin-moderation", 30)) return;
        if (!requireAdmin(req, res)) return;
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(req.params.kerb)) return res.status(400).json({ msg: "Invalid username." });
        const note = sanitizeText(req.body?.note, 1000);
        try {
            const result = await db.moderateUser(req.params.kerb, req.auth, req.body?.action, note);
            if (!result) return res.status(404).json({ msg: "User not found or moderation action is invalid." });
            res.json({ result: "success", data: result });
        } catch (error) { next(error); }
    });

    app.post("/api/admin/reports/:id/moderate", async (req, res, next) => {
        if (rateLimited(req, res, "admin-report-moderation", 30)) return;
        if (!requireAdmin(req, res)) return;
        if (!schemas.objectId(req.params.id) || !/^[a-zA-Z0-9_-]{1,64}$/.test(req.body?.target ?? "")) return res.status(400).json({ msg: "Invalid report or user." });
        const note = sanitizeText(req.body?.note, 1000);
        const decision = sanitizeText(req.body?.decision, 2000);
        if (!note || !decision) return res.status(400).json({ msg: "Record an administrative note and decision." });
        try {
            const result = await db.moderateUserFromReport(req.params.id, req.auth, req.body.target, req.body.action, note, decision);
            if (!result) return res.status(409).json({ msg: "This report was already reviewed or the action is invalid." });
            res.json({ result: "success", data: result });
        } catch (error) { next(error); }
    });

    app.get("/api/users/search", async (req, res, next) => {
        if (rateLimited(req, res, "user-search", 60)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        const query = discovery.normalizeSearchQuery(req.query.q);
        if (typeof req.query.q !== "string" || req.query.q.length > 80 || query.length < 2) return res.status(400).json({ msg: "Enter between two and 80 characters." });
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        if (!Number.isInteger(page) || page < 1 || page > 20) return res.status(400).json({ msg: "Invalid result page." });
        try {
            res.json({ data: await db.searchUsers(query, req.auth, { page, limit: 10 }) });
        } catch (error) { next(error); }
    });

    app.get("/api/users/recent", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        try { res.json({ data: await db.getRecentUserSearches(req.auth) }); }
        catch (error) { next(error); }
    });

    app.post("/api/users/recent", async (req, res, next) => {
        if (rateLimited(req, res, "user-recent-select", 60)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const kerb = typeof req.body?.kerb === "string" ? req.body.kerb : "";
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(kerb)) return res.status(400).json({ msg: "Choose a valid user." });
        try {
            if (!await db.saveRecentUserSearch(req.auth, kerb)) return res.status(404).json({ msg: "That profile is not available." });
            return res.json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.delete("/api/users/recent", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        try { await db.clearRecentUserSearches(req.auth); res.json({ result: "success" }); }
        catch (error) { next(error); }
    });

    app.delete("/api/users/recent/:kerb", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(req.params.kerb)) return res.status(400).json({ msg: "Invalid username." });
        try { await db.removeRecentUserSearch(req.auth, req.params.kerb); res.json({ result: "success" }); }
        catch (error) { next(error); }
    });

    app.get("/api/profile/discovery", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        try { res.json({ data: await db.getDiscoveryPreferences(req.auth) }); }
        catch (error) { next(error); }
    });

    app.get("/api/profile/availability", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        try {
            const availability = await db.getHelperAvailability(req.auth);
            if (!availability) return res.status(404).json({ msg: "Your profile could not be found." });
            return res.json({ data: availability });
        } catch (error) { next(error); }
    });

    app.patch("/api/profile/availability", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const body = req.body ?? {};
        if (typeof body.active !== "boolean"
            || (body.active && (!Array.isArray(body.categories) || body.categories.length < 1 || body.categories.length > discovery.QUEST_CATEGORIES.length
                || body.categories.some(value => !discovery.QUEST_CATEGORIES.includes(value))
                || typeof body.region !== "string" || !discovery.CAMPUS_REGIONS.includes(body.region)
                || typeof body.note !== "string" || body.note.length > 140))) {
            return res.status(400).json({ msg: "Choose at least one quest type, a campus area, and a note under 140 characters." });
        }
        try {
            if (!await db.updateHelperAvailability(req.auth, body)) return res.status(404).json({ msg: "Your profile could not be found." });
            const availability = await db.getHelperAvailability(req.auth);
            return res.json({ result: "success", data: availability });
        } catch (error) { next(error); }
    });

    app.get("/api/helpers/available", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        try { return res.json({ data: await db.getAvailableHelpers(req.auth) }); }
        catch (error) { next(error); }
    });

    app.patch("/api/profile/discovery", async (req, res, next) => {
        if (rateLimited(req, res, "discovery-preferences", 20)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const body = req.body ?? {};
        if (Object.hasOwn(body, "interests") && (!Array.isArray(body.interests) || body.interests.length > 10 || body.interests.some(value => !discovery.INTERESTS.includes(value)))) return res.status(400).json({ msg: "Choose up to 10 supported interests." });
        if (Object.hasOwn(body, "campusRegion") && !(body.campusRegion === null || discovery.CAMPUS_REGIONS.includes(body.campusRegion))) return res.status(400).json({ msg: "Choose a supported people suggestion area." });
        for (const key of ["personalizedRecommendationsEnabled", "publicDiscoveryEnabled", "questRecommendationsEnabled", "followLocation", "showGpsAccuracy", "showRouteOverview", "defaultLocationSharingEnabled", "notificationsQuestEnabled", "notificationsMessagesEnabled", "notificationsPaymentsEnabled", "notificationsReviewsEnabled"]) {
            if (Object.hasOwn(body, key) && typeof body[key] !== "boolean") return res.status(400).json({ msg: "Review your discovery settings and try again." });
        }
        if (Object.hasOwn(body, "preferredQuestCategories") && (!Array.isArray(body.preferredQuestCategories) || body.preferredQuestCategories.length > discovery.QUEST_CATEGORIES.length || body.preferredQuestCategories.some(value => !discovery.QUEST_CATEGORIES.includes(value)))) return res.status(400).json({ msg: "Choose valid quest categories." });
        if (Object.hasOwn(body, "preferredQuestDistanceKm") && !(body.preferredQuestDistanceKm === null || [0.804672, 1.609344, 3.218688, 8.04672, 16.09344, 0.5, 1, 2, 5, 10, 25].includes(body.preferredQuestDistanceKm))) return res.status(400).json({ msg: "Choose a supported quest distance." });
        if (Object.hasOwn(body, "preferredMinimumRewardCents") && (!Number.isSafeInteger(body.preferredMinimumRewardCents) || body.preferredMinimumRewardCents < 0 || body.preferredMinimumRewardCents > 100_000)) return res.status(400).json({ msg: "Enter a minimum reward from $0 to $1,000." });
        if (Object.hasOwn(body, "preferredQuestCampusArea") && !(body.preferredQuestCampusArea === null || discovery.CAMPUS_REGIONS.includes(body.preferredQuestCampusArea))) return res.status(400).json({ msg: "Choose a supported quest campus area." });
        if (Object.hasOwn(body, "preferredQuestSort") && !["recommended", "newest", "oldest", "highest-reward", "closest", "ending-soon"].includes(body.preferredQuestSort)) return res.status(400).json({ msg: "Choose a supported default quest sort." });
        if (Object.hasOwn(body, "preferredTravelMode") && !["foot", "cycling", "driving"].includes(body.preferredTravelMode)) return res.status(400).json({ msg: "Choose a supported travel mode." });
        if (Object.hasOwn(body, "distanceUnit") && !["miles", "kilometers"].includes(body.distanceUnit)) return res.status(400).json({ msg: "Choose miles or kilometers." });
        if (Object.hasOwn(body, "mapAppearance") && !["match-theme", "standard", "dark", "satellite"].includes(body.mapAppearance)) return res.status(400).json({ msg: "Choose a supported map appearance." });
        for (const key of ["followLocation", "showGpsAccuracy", "defaultLocationSharingEnabled"]) {
            if (Object.hasOwn(body, key) && typeof body[key] !== "boolean") return res.status(400).json({ msg: "Review your navigation preferences and try again." });
        }
        try {
            if (!await db.updateDiscoveryPreferences(req.auth, body)) return res.status(404).json({ msg: "Your account could not be found." });
            return res.json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.get("/api/notifications", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        try { res.json({ data: await db.getNotifications(req.auth) }); }
        catch (error) { next(error); }
    });

    app.patch("/api/notifications/:id/read", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid notification ID" });
        try { await db.markNotificationRead(req.params.id, req.auth); res.json({ result: "success" }); }
        catch (error) { next(error); }
    });

    app.post("/api/feedback", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (rateLimited(req, res, "feedback", 10, 60 * 60 * 1000)) return;
        const kind = req.body?.kind;
        const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
        if (!["idea", "bug", "other"].includes(kind) || !message || message.length > 2000) {
            return res.status(400).json({ msg: "Choose a feedback type and enter a message under 2,000 characters." });
        }
        try {
            await db.submitFeedback(req.auth, kind, message);
            res.status(201).json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.get("/api/leaderboard", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        try { res.json({ data: (await db.getLeaderboard(req.user.kerb)).slice(0, 5) }); }
        catch (error) { next(error); }
    });

    app.get("/api/requests/:id/messages", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid request ID" });
        try {
            const request = await db.getRequestById(req.params.id);
            if (!request?.helper || !isQuestParticipant(request, req.auth)) return res.status(403).json({ msg: "Chat is available after a quest has been accepted, to the requester and assigned completer." });
            if (await db.isBlockedEitherWay({ userId: request.requesterId ? String(request.requesterId) : "", kerb: request.requester }, { userId: request.helperId ? String(request.helperId) : "", kerb: request.helper })) return res.status(403).json({ msg: "Messaging is unavailable between these users." });
            const messages = await db.getQuestMessages(req.params.id, typeof req.query.since === "string" ? req.query.since : null,
                deliveryPolicy.isDelivery(request) ? request.acceptedAt : null);
            res.json({ data: messages.map(message => ({ sender: message.sender, text: message.text, images: (message.imageIds ?? []).map(imageId => `/api/images/${imageId}`), createdAt: message.createdAt, own: message.senderId ? String(message.senderId) === req.auth.userId : message.sender === req.user.kerb })) });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/messages", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid request ID" });
        if (rateLimited(req, res, "quest-message", 60, 60 * 1000)) return;
        const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
        const imageIds = req.body?.imageIds ?? [];
        if ((text && !schemas.boundedText(text, 2000)) || (!text && (!Array.isArray(imageIds) || imageIds.length === 0))
            || !Array.isArray(imageIds) || imageIds.length > MAX_MESSAGE_IMAGES || imageIds.some(id => !schemas.objectId(id))
            || new Set(imageIds).size !== imageIds.length) return res.status(400).json({ msg: `Enter a message under 2,000 characters or attach up to ${MAX_MESSAGE_IMAGES} photos.` });
        try {
            const request = await db.getRequestById(req.params.id);
            if (!request?.helper || !isQuestParticipant(request, req.auth)) return res.status(403).json({ msg: "Chat is available after a quest has been accepted, to the requester and assigned completer." });
            if (await db.isBlockedEitherWay({ userId: request.requesterId ? String(request.requesterId) : "", kerb: request.requester }, { userId: request.helperId ? String(request.helperId) : "", kerb: request.helper })) return res.status(403).json({ msg: "Messaging is unavailable between these users." });
            const message = await db.addQuestMessage(req.params.id, req.auth, text, imageIds);
            if (!message) return res.status(409).json({ msg: "This quest conversation is no longer available." });
            const recipient = request.requester === req.user.kerb ? request.helper : request.requester;
            queueNotification("Could not save message notification", recipient, {
                type: "message", title: `Message from ${req.user.name || req.user.kerb}`, message: (text || "Sent a photo.").slice(0, 180), requestId: req.params.id,
            });
            res.status(201).json({ data: { sender: message.sender, text: message.text, images: (message.imageIds ?? []).map(imageId => `/api/images/${imageId}`), createdAt: message.createdAt, own: true } });
        } catch (error) { next(error); }
    });

    app.get("/api/my-requests", async (req, res, next) => {
        if (!req.isAuthenticated()) {
            return res.status(401).json({
                msg: "You need to log in first"
            });
        }

        try {
            const requests = await db.getPostedRequests(req.auth);
            res.json(requests);
        } catch (error) {
            next(error);
        }
    });

    app.get("/api/my-quests", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        try { res.json({ data: await db.getMyQuests(req.auth) }); }
        catch (error) { next(error); }
    });

    app.delete("/api/requests/:id", async (req, res, next) => {
        if (!req.isAuthenticated()) {
            return res.status(401).json({
                msg: "You need to log in first"
            });
        }

        const { id } = req.params;

        if (!schemas.objectId(id)) {
            return res.status(400).json({ msg: "Invalid request ID" });
        }

        try {
            const oldRequest = await db.getRequestById(id);
            const result = await db.deleteRequest(id, req.auth);

            if (result.modifiedCount === 0) {
                return res.status(404).json({
                    msg: "Request not found or not owned by you"
                });
            }

            queueNotification("Could not save quest removal notification", oldRequest?.helper, {
                type: "quest_removed", title: "Quest removed", message: "The quest you accepted was removed by its poster.", requestId: id,
            });

            res.json({ msg: "Request deleted" });
        } catch (error) {
            next(error);
        }
    });

    app.post("/api/connect-request", async (req, res, next) => {
        if (rateLimited(req, res, "accept-quest", 20)) return;
        if (!req.isAuthenticated()) {
            res.status(401).json({
                result: "fail",
                msg: "You need to log in first"
            })
            return;
        }
        if (await db.userIsSuspended(req.auth)) return res.status(403).json({ result: "fail", msg: "Your account is suspended and cannot accept quests." });
        try {
            const _id = req.body._id;
            if (typeof _id !== "string" || !schemas.objectId(_id)) return res.status(400).json({ result: "fail", msg: "Invalid request ID" });
            const request = await db.getRequestById(_id);
            const connected = await db.connectRequest(_id, req.auth);
            if (connected?.limitReached) return res.status(409).json({
                result: "fail",
                code: "ACTIVE_QUEST_LIMIT",
                msg: `You can have up to ${connected.limit} active accepted quests at a time. Finish or resolve one before accepting another.`,
                activeQuestCount: connected.limit,
                activeQuestLimit: connected.limit,
            });
            if (!connected) return res.status(409).json({ result: "fail", msg: "This quest is unavailable, expired, or blocked between these users." });
            if (!deliveryPolicy.isDelivery(connected)) queueNotification("Could not save quest acceptance notification", request?.requester, {
                type: "accepted", title: "Quest accepted", message: `${req.user.name || req.user.kerb} accepted “${request.description}”.`, requestId: _id,
            });
            res.status(200).json({
                result: "success", msg: "Quest accepted", data: { acceptedAt: connected.acceptedAt }
            })
        } catch (error) {
            next(error);
        }
    })
    app.post("/api/requests/:id/delivery", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (rateLimited(req, res, "delivery-progress", 30)) return;
        const { action, version, operationId } = req.body ?? {};
        if (!schemas.objectId(req.params.id) || !Number.isSafeInteger(version) || version < 0
            || typeof operationId !== "string" || !/^[a-zA-Z0-9-]{16,64}$/.test(operationId)
            || !["advance", "back", "undo", "request_correction", "approve_correction", "decline_correction"].includes(action)) {
            return res.status(400).json({ msg: "Invalid delivery update." });
        }
        try {
            const result = await db.updateDelivery(req.params.id, req.auth, { ...req.body, reason: sanitizeText(req.body.reason, 500) });
            if (result.error) return res.status(result.error).json({ msg: result.message ?? (result.error === 403 ? "Delivery updates are available to assigned participants." : "This delivery action is no longer available. Check the current status."), ...(result.quest ? { data: result.quest } : {}), proximityWarning: result.proximityWarning });
            return res.json({ data: result.quest });
        } catch (error) { return next(error); }
    });

    app.post("/api/requests/:id/progress", async (req, res, next) => {
        if (rateLimited(req, res, "quest-progress", 30)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid request ID" });
        const stage = req.body.stage;
        if (stage !== "started" && stage !== "picked_up") return res.status(400).json({ msg: "Invalid quest stage" });
        try {
            const request = await db.updateQuestStage(req.params.id, req.auth, stage);
            if (!request) return res.status(409).json({ msg: "Could not update this quest stage." });
            queueNotification("Could not save quest progress notification", request.requester, {
                type: stage, title: stage === "started" ? "Quest in progress" : "Pickup complete",
                message: stage === "started" ? `${req.user.name || req.user.kerb} started “${request.description}”.` : `Pickup is complete for “${request.description}”. It is ready for delivery.`, requestId: req.params.id,
            });
            res.json({ result: "success" });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/location", async (req, res, next) => {
        if (rateLimited(req, res, "quest-location", 3, 60 * 1000)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        const { lat, lng, accuracy = null, heading = null, speed = null } = req.body ?? {};
        if (!schemas.latitude(lat) || !schemas.longitude(lng)
            || (accuracy !== null && (typeof accuracy !== "number" || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 10_000))
            || (heading !== null && (typeof heading !== "number" || !Number.isFinite(heading) || heading < 0 || heading >= 360))
            || (speed !== null && (typeof speed !== "number" || !Number.isFinite(speed) || speed < 0 || speed > 100))) return res.status(400).json({ msg: "Provide a valid current location and GPS measurements." });
        try {
            const quest = await db.updateQuestHelperLocation(req.params.id, req.auth, { lat, lng, accuracy, heading, speed });
            if (!quest) return res.status(409).json({ msg: "Only the assigned acceptor can share a location while the quest is in progress." });
            res.json({ result: "success", updatedAt: quest.helperLocation.updatedAt });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/location-sharing", async (req, res, next) => {
        if (rateLimited(req, res, "quest-location-sharing", 20)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ msg: "Choose whether to share your current location." });
        try {
            const quest = await db.updateQuestLocationSharing(req.params.id, req.auth, req.body.enabled);
            if (!quest) return res.status(409).json({ msg: "Location sharing is available only to the assigned acceptor during an active quest." });
            return res.json({ result: "success", enabled: quest.locationSharingEnabled === true });
        } catch (error) { return next(error); }
    });

    app.post("/api/requests/:id/cancel", async (req, res, next) => {
        if (rateLimited(req, res, "quest-cancel", 15)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first" });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid request ID" });
        const reason = sanitizeText(req.body?.reason, 500) || "No reason provided";
        try {
            const request = await db.cancelQuest(req.params.id, req.auth, reason);
            if (!request) return res.status(409).json({ msg: "This quest can no longer be cancelled. If pickup has occurred, report a problem and coordinate with the other participant." });
            const cancellation = request.lastCancellation;
            const isHelperCancellation = cancellation?.role === "acceptor";
            const recipient = isHelperCancellation
                ? { userId: request.requesterId ? String(request.requesterId) : "", kerb: request.requester }
                : { userId: request.helperId ? String(request.helperId) : "", kerb: request.helper ?? "" };
            if (!deliveryPolicy.isDelivery(request)) queueNotification("Could not save quest cancellation notification", recipient, {
                type: isHelperCancellation && request.status === "open" ? "quest_reopened" : isHelperCancellation && request.status === "expired" ? "expired" : "cancelled",
                title: isHelperCancellation && request.status === "open" ? "Quest available again" : isHelperCancellation && request.status === "expired" ? "Quest expired" : "Quest cancelled",
                message: isHelperCancellation
                    ? request.status === "open" ? `The acceptor cancelled. Your quest has been reopened: “${request.title ?? request.description}”.`
                        : request.status === "expired" ? `The acceptor cancelled after the deadline. Your quest has expired: “${request.title ?? request.description}”.`
                            : `The acceptor cancelled “${request.title ?? request.description}”. Since work or a payment obligation exists, the quest was not automatically reopened.`
                    : `${req.user.name || req.user.kerb} cancelled “${request.title ?? request.description}”.`,
                requestId: req.params.id,
            }, `quest-cancel:${req.params.id}:${new Date(cancellation.at).getTime()}`);
            res.json({ result: "success", status: request.status, cancellation });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/completion", async (req, res, next) => {
        if (rateLimited(req, res, "quest-completion", 15)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        const rawEvidence = req.body?.evidence;
        if (typeof rawEvidence !== "string" || rawEvidence.length > 150 || !rawEvidence.trim()) return res.status(400).json({ msg: "Describe the completed work in 150 characters or fewer." });
        const evidence = sanitizeText(rawEvidence, 150);
        if (Object.prototype.hasOwnProperty.call(req.body ?? {}, "imageUrl")) return res.status(400).json({ msg: "Upload the receipt image first, then submit its image ID." });
        const imageId = req.body?.imageId == null || req.body.imageId === "" ? "" : String(req.body.imageId);
        if (imageId && (!schemas.objectId(imageId) || !await db.getOwnedImage(imageId, req.auth, "completion"))) return res.status(400).json({ msg: "Upload a valid receipt image before submitting completion." });
        if (!evidence) return res.status(400).json({ msg: "Describe the completed work in 150 characters or fewer." });
        try {
            const quest = await db.submitRequesterCompletion(req.params.id, req.auth, evidence, imageId);
            if (!quest) return res.status(409).json({ msg: "Only the requester can mark an in-progress quest complete." });
            queueNotification("Could not save completion notification", quest.helper, { type: "awaiting_payment", title: "Quest marked complete", message: `The requester marked “${quest.title ?? quest.description}” complete. Arrange the external reward payment.`, requestId: req.params.id });
            res.json({ result: "success", status: quest.status });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/approve-completion", async (req, res, next) => {
        if (rateLimited(req, res, "quest-approval", 15)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        try {
            const quest = await db.approveCompletion(req.params.id, req.auth);
            if (!quest) return res.status(409).json({ msg: "Only the requester can approve a submitted completion." });
            queueNotification("Could not save completion approval notification", quest.helper, { type: "awaiting_payment", title: "Completion approved", message: `The requester approved “${quest.title ?? quest.description}”. Arrange the external reward payment.`, requestId: req.params.id });
            res.json({ result: "success", status: quest.status });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/payment-sent", async (req, res, next) => {
        if (rateLimited(req, res, "payment-sent", 15)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        try {
            const quest = await db.markPaymentSent(req.params.id, req.auth);
            if (!quest) return res.status(409).json({ msg: "Only the requester can mark payment sent after approving completion." });
            queueNotification("Could not save payment notification", quest.helper, { type: "payment_sent", title: "Requester says payment was sent", message: `The requester marked the reward as sent for “${quest.title ?? quest.description}”. Confirm only after you receive it.`, requestId: req.params.id });
            res.json({ result: "success", status: quest.status, verified: false });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/confirm-payment", async (req, res, next) => {
        if (rateLimited(req, res, "payment-confirmation", 15)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        try {
            const quest = await db.confirmPaymentReceived(req.params.id, req.auth);
            if (!quest) return res.status(409).json({ msg: "Only the assigned completer can confirm receipt after payment was marked sent." });
            queueNotification("Could not save review eligibility notification", quest.requesterId ? { kerb: quest.requester, userId: String(quest.requesterId) } : quest.requester, { type: "completed", title: "Payment receipt confirmed", message: `The completer confirmed receiving the external reward for “${quest.title ?? quest.description}”. You can now leave a review.`, requestId: req.params.id }, `review-eligible:${req.params.id}:${String(quest.requesterId ?? quest.requester)}`);
            queueNotification("Could not save review eligibility notification", quest.helperId ? { kerb: quest.helper, userId: String(quest.helperId) } : quest.helper, { type: "review_eligible", title: "Share your quest experience", message: `Your quest “${quest.title ?? quest.description}” is complete. You can leave a review.`, requestId: req.params.id }, `review-eligible:${req.params.id}:${String(quest.helperId ?? quest.helper)}`);
            res.json({ result: "success", status: quest.status, selfReportedByCompleter: true });
        } catch (error) { next(error); }
    });

    app.post("/api/requests/:id/disputes", async (req, res, next) => {
        if (rateLimited(req, res, "quest-dispute", 10, 60 * 60 * 1000)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        const { reason } = req.body ?? {};
        const description = sanitizeText(req.body?.description, 2000);
        const evidence = sanitizeText(req.body?.evidence, 4000);
        if (!DBController.DISPUTE_REASONS.includes(reason) || !description) return res.status(400).json({ msg: "Choose a dispute reason and explain the issue." });
        try {
            const dispute = await db.openDispute(req.params.id, req.auth, reason, description, evidence);
            if (!dispute) return res.status(409).json({ msg: "Only quest participants can dispute an active transaction." });
            const other = dispute.reporter === dispute.requester ? dispute.completer : dispute.requester;
            queueNotification("Could not save dispute notification", other, { type: "disputed", title: "Quest disputed", message: `A participant opened a dispute for quest ${req.params.id}.`, requestId: req.params.id });
            res.status(201).json({ result: "success", disputeId: String(dispute._id) });
        } catch (error) { next(error); }
    });

    app.post("/api/quests/:id/reviews", async (req, res, next) => {
        if (rateLimited(req, res, "quest-review", 20)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        const { rating, tags } = req.body ?? {};
        const text = req.body?.text ?? "";
        if (!Number.isInteger(rating) || rating < 1 || rating > 5 || typeof text !== "string" || text.length > 500 || !Array.isArray(tags) || tags.some(tag => typeof tag !== "string")) return res.status(400).json({ msg: "Choose a 1–5 star rating, valid tags, and a review under 500 characters." });
        try {
            const review = await db.submitReview(req.params.id, req.auth, rating, tags, text);
            if (!review) return res.status(403).json({ msg: "Reviews are available only to the two participants after payment receipt is confirmed." });
            if (review.duplicate) return res.status(409).json({ msg: "You have already reviewed this quest." });
            res.status(201).json({ result: "success", data: { id: String(review._id), createdAt: review.createdAt, published: review.publicationStatus === "published" } });
        } catch (error) {
            if (error.code === 11000) return res.status(409).json({ msg: "You have already reviewed this quest." });
            next(error);
        }
    });

    app.get("/api/quests/:id/review-status", async (req, res, next) => {
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid quest ID." });
        try {
            const quest = await db.getRequestById(req.params.id);
            if (!quest || ![quest.requester, quest.helper].includes(req.user.kerb)) return res.status(403).json({ msg: "Only quest participants can view review status." });
            res.json(await db.reviewStatus(req.params.id, req.auth));
        } catch (error) { next(error); }
    });

    app.post("/api/reviews/:id/reports", async (req, res, next) => {
        if (rateLimited(req, res, "review-report", 10, 60 * 60 * 1000)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        if (!schemas.objectId(req.params.id)) return res.status(400).json({ msg: "Invalid review ID." });
        const { reason } = req.body ?? {};
        const description = sanitizeText(req.body?.description, 1000);
        if (!DBController.REVIEW_REPORT_REASONS.includes(reason) || !description) return res.status(400).json({ msg: "Choose a report reason and describe the concern." });
        try {
            const report = await db.createReviewReport(req.auth, req.params.id, reason, description);
            if (!report) return res.status(403).json({ msg: "You cannot report your own review or a review that is not publicly visible." });
            res.status(201).json({ result: "success", msg: "Review report submitted for moderator review." });
        } catch (error) { if (error.code === 11000) return res.status(409).json({ msg: "You have already reported this review." }); next(error); }
    });

    app.post("/api/user-reports", async (req, res, next) => {
        if (rateLimited(req, res, "user-report", 10, 60 * 60 * 1000)) return;
        if (!req.isAuthenticated()) return res.status(401).json({ msg: "You need to log in first." });
        const subject = req.body?.subject;
        const reason = req.body?.reason;
        const description = sanitizeText(req.body?.description, 2000);
        const evidence = sanitizeText(req.body?.evidence, 4000);
        if (typeof subject !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(subject) || !DBController.USER_REPORT_REASONS.includes(reason) || !description) return res.status(400).json({ msg: "Choose a reason and describe the report." });
        try {
            const report = await db.createUserReport(req.auth, subject, reason, description, evidence);
            if (!report) return res.status(400).json({ msg: "You cannot report yourself or an unknown user." });
            res.status(201).json({ result: "success", msg: "Report submitted for review. A report alone does not result in an automatic penalty." });
        } catch (error) { next(error); }
    });

    app.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        if (error.type === "entity.parse.failed") {
            return res.status(400).json({ result: "fail", msg: "Invalid JSON request." });
        }
        console.error("API request failed:", req.method, req.path, error.name);
        res.status(500).json({ result: "fail", msg: "The server could not complete the request." });
    });

    app.listen(3000);
    return true;
    })().catch(error => {
        startupFailure = error;
        apiReadyPromise = null;
        apiReadyRetryAfter = Date.now() + 1000;
        console.error("SideQuest Worker startup failed:", error.name, error.code ?? "", error.message);
        return false;
    });
    return apiReadyPromise;
}

const handleExpressRequest = httpServerHandler({ port: 3000 });
export async function runBackgroundJobs(runtimeEnv = {}) {
    if (!await initializeApi(runtimeEnv)) throw new Error("SideQuest API is not ready.");
    return writeLogging.runWithDatabaseWriteContext({ endpoint: "scheduled", method: "CRON" }, async () => {
        const relationalRecordsMigrated = await db.client.migrateLegacyBatch(10);
        const lifecycle = await db.reconcileQuestLifecycle();
        const publishedReviews = await db.publishDueReviews();
        const reviewReminders = await db.dueReviewReminders();
        const removedImages = await db.cleanupUnattachedImages();
        return { lifecycle, publishedReviews, reviewReminders, removedImages, relationalRecordsMigrated };
    });
}

export default {
    async fetch(request, runtimeEnv, context) {
        if (!await initializeApi(runtimeEnv)) return Response.json({
            msg: "SideQuest API is not ready.",
            ...(env.NODE_ENV === "development" && startupFailure ? { startupError: startupFailure.message } : {}),
        }, { status: 503 });
        return handleExpressRequest.fetch(request, runtimeEnv, context);
    },
};
