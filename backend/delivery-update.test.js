const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { ObjectId } = require("bson");
const DBController = require("./db-connect.js");
const { acquireRouteSlot } = require("./routing-provider-policy.js");

class SQLiteD1Binding {
    constructor() {
        this.database = new DatabaseSync(":memory:");
        const migrations = readdirSync(path.join(__dirname, "migrations")).filter(file => /^\d+_.*\.sql$/.test(file)).sort();
        for (const migration of migrations) this.database.exec(readFileSync(path.join(__dirname, "migrations", migration), "utf8"));
    }
    prepare(sql) {
        const makeStatement = params => ({
            sql,
            params,
            all: async () => ({ results: this.database.prepare(sql).all(...params) }),
            first: async () => this.database.prepare(sql).get(...params) ?? null,
            run: async () => this.database.prepare(sql).run(...params),
        });
        return {
            sql,
            params: [],
            bind: (...params) => makeStatement(params),
            all: async () => ({ results: this.database.prepare(sql).all() }),
            first: async () => this.database.prepare(sql).get() ?? null,
            run: async () => this.database.prepare(sql).run(),
        };
    }
    async batch(statements) {
        this.database.exec("BEGIN IMMEDIATE");
        try {
            const results = statements.map(statement => this.database.prepare(statement.sql).run(...statement.params));
            this.database.exec("COMMIT");
            return results;
        } catch (error) {
            this.database.exec("ROLLBACK");
            throw error;
        }
    }
    close() { this.database.close(); }
}

async function makeQuest() {
    const binding = new SQLiteD1Binding();
    const db = new DBController(binding);
    await db.connect();
    const questId = new ObjectId("64b000000000000000000001");
    const requesterId = new ObjectId("64b000000000000000000002");
    const helperId = new ObjectId("64b000000000000000000003");
    const helper = { userId: String(helperId), kerb: "helper" };
    const requester = { userId: String(requesterId), kerb: "requester" };
    await db.requests.insertOne({
        _id: questId,
        title: "Bring my umbrella",
        category: "Delivery",
        requester: requester.kerb,
        requesterId,
        helper: helper.kerb,
        helperId,
        status: "in_progress",
        acceptedAt: new Date(Date.now() - 60_000),
        deliveryStage: "arrived_at_pickup",
        deliveryVersion: 2,
        deliveryMilestones: { accepted: new Date(Date.now() - 60_000), arrived_at_pickup: new Date() },
        pickupLocation: { lat: 42.3598, lng: -71.0921 },
        dropoffLocation: { lat: 42.3612, lng: -71.0877 },
        pickup: "Lobby",
        dropoff: "Building 7",
        locationSharingEnabled: false,
        deletedAt: null,
    });
    return { binding, db, questId, requester, helper };
}

test("pickup confirmation commits the stage, reveals drop-off, and is idempotent", async t => {
    const { binding, db, questId, requester, helper } = await makeQuest();
    t.after(() => binding.close());
    const before = await db.getQuestForViewer(String(questId), helper);
    assert.equal(before.dropoff, undefined);
    assert.equal(Number.isSafeInteger(before.deliveryVersion), true);
    assert.equal(Number.isFinite(before.pickupLocation.lat), true);

    const operationId = "pickup-operation-0001";
    const tooFar = await db.updateDelivery(String(questId), helper, {
        action: "advance", version: 2, operationId, confirmed: true,
        location: { lat: 42.3701, lng: -71.12, accuracy: 3 },
    });
    assert.equal(tooFar.proximityWarning, true);
    assert.equal((await db.getRequestById(String(questId))).deliveryStage, "arrived_at_pickup");

    const confirmed = await db.updateDelivery(String(questId), helper, {
        action: "advance", version: 2, operationId, confirmed: true, proximityAcknowledged: true,
        location: { lat: 42.3701, lng: -71.12, accuracy: 3 },
    });
    assert.equal(confirmed.quest.deliveryStage, "picked_up");
    assert.equal(confirmed.quest.deliveryMilestones.picked_up instanceof Date, true);
    assert.equal(confirmed.quest.dropoff, "Building 7");
    assert.equal((await db.getRequestById(String(questId))).deliveryVersion, 3);

    const duplicate = await db.updateDelivery(String(questId), helper, {
        action: "advance", version: 2, operationId, confirmed: true,
    });
    assert.equal(duplicate.quest.deliveryStage, "picked_up");
    assert.equal((await db.notifications.find({ requestId: String(questId) }).toArray()).length, 1);

    const route = await db.getQuestDirectionsContext(String(questId), helper, { lat: 42.36, lng: -71.09 }, "3");
    assert.deepEqual(route.destination, [42.3612, -71.0877]);
    assert.equal(await db.getQuestDirectionsContext(String(questId), requester, { lat: 42.36, lng: -71.09 }, "3"), null);
});

test("only active participants can confirm pickup and stale delivery versions cannot advance", async t => {
    const { binding, db, questId, requester, helper } = await makeQuest();
    t.after(() => binding.close());
    const stale = await db.updateDelivery(String(questId), helper, {
        action: "advance", version: 1, operationId: "stale-operation-0001", confirmed: true,
    });
    assert.equal(stale.error, 409);
    assert.equal(stale.quest.deliveryStage, "arrived_at_pickup");

    const requesterAttempt = await db.updateDelivery(String(questId), requester, {
        action: "advance", version: 2, operationId: "requester-operation-01", confirmed: true,
    });
    assert.equal(requesterAttempt.error, 409);
    assert.equal((await db.getRequestById(String(questId))).deliveryStage, "arrived_at_pickup");

    const outsiderAttempt = await db.updateDelivery(String(questId), { userId: "64b000000000000000000004", kerb: "outsider" }, {
        action: "advance", version: 2, operationId: "outsider-operation-001", confirmed: true,
    });
    assert.equal(outsiderAttempt.error, 403);
});

test("location sharing stores only the latest GPS fix and is removed when sharing stops", async t => {
    const { binding, db, questId, requester, helper } = await makeQuest();
    t.after(() => binding.close());
    await db.updateQuestLocationSharing(String(questId), helper, true);
    const updated = await db.updateQuestHelperLocation(String(questId), helper, {
        lat: 42.3599, lng: -71.092, accuracy: 8, heading: 180, speed: 1.4,
    });
    assert.equal(updated.helperLocation.accuracy, 8);
    assert.equal(updated.helperLocation.heading, 180);
    assert.equal(updated.helperLocation.speed, 1.4);

    const requesterQuest = await db.getQuestForViewer(String(questId), requester);
    assert.equal(requesterQuest.helperLocationFresh, true);
    assert.equal(requesterQuest.helperLocation.lat, 42.3599);
    const sharedRoute = await db.getQuestDirectionsContext(String(questId), requester, null, "2");
    assert.deepEqual(sharedRoute.origin, [42.3599, -71.092]);

    await db.updateQuestLocationSharing(String(questId), helper, false);
    const noLongerShared = await db.getQuestForViewer(String(questId), requester);
    assert.equal(noLongerShared.helperLocation, undefined);
    assert.equal(noLongerShared.locationSharingEnabled, false);
});

test("signing out disables every active location share for that helper", async t => {
    const { binding, db, questId, requester, helper } = await makeQuest();
    t.after(() => binding.close());
    await db.updateQuestLocationSharing(String(questId), helper, true);
    await db.updateQuestHelperLocation(String(questId), helper, { lat: 42.3599, lng: -71.092, accuracy: 5 });

    const result = await db.stopQuestLocationSharingForHelper(helper);
    assert.equal(result.modifiedCount, 1);
    const quest = await db.getQuestForViewer(String(questId), requester);
    assert.equal(quest.locationSharingEnabled, false);
    assert.equal(quest.helperLocation, undefined);
});

test("D1 permits at most one routing provider request per second across Workers", async t => {
    const binding = new SQLiteD1Binding();
    t.after(() => binding.close());
    assert.deepEqual(await acquireRouteSlot(binding, 1000), { allowed: true, retryAfterSeconds: 0 });
    assert.deepEqual(await acquireRouteSlot(binding, 1500), { allowed: false, retryAfterSeconds: 1 });
    assert.deepEqual(await acquireRouteSlot(binding, 2000), { allowed: true, retryAfterSeconds: 0 });
});
