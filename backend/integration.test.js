import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { MongoClient } from "mongodb";

const testMongoUri = process.env.SIDEQUEST_TEST_MONGODB_URI;
const databaseName = `sidequest_integration_${process.pid}_${Date.now()}`;
let apiProcess;
let mongoClient;
let mongoReady = false;

function localOnlyMongoUri(value) {
  if (!value) throw new Error("Set SIDEQUEST_TEST_MONGODB_URI to a local disposable MongoDB URI before running integration tests.");
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("SIDEQUEST_TEST_MONGODB_URI must be a valid MongoDB URI."); }
  if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
    throw new Error("Integration tests only run against a local MongoDB host; production hosts are refused.");
  }
  return value;
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", error => error ? reject(error) : resolve()));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

after(async () => {
  if (apiProcess && apiProcess.exitCode == null) {
    apiProcess.kill("SIGTERM");
    await Promise.race([new Promise(resolve => apiProcess.once("exit", resolve)), delay(5000)]);
    if (apiProcess.exitCode == null) apiProcess.kill("SIGKILL");
  }
  if (mongoClient) {
    try {
      if (mongoReady) await mongoClient.db(databaseName).dropDatabase();
    } finally {
      await mongoClient.close();
    }
  }
});

test("authenticated SideQuest workflows persist in MongoDB", { timeout: 60000 }, async t => {
  const uri = localOnlyMongoUri(testMongoUri);
  mongoClient = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoClient.connect();
  mongoReady = true;
  const port = await unusedPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: "development",
    PORT: String(port),
    MONGODB_URI: uri,
    MONGODB_DB_NAME: databaseName,
    APP_BASE_URL: baseUrl,
    SESSION_SECRET: randomBytes(48).toString("hex"),
  };

  const routeProviderFixture = `
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      if (url.hostname !== "routing.openstreetmap.de") return originalFetch(input, options);
      if (url.pathname.includes("routed-car")) return new Response(null, { status: 503 });
      const coordinates = url.pathname.split("/").at(-1).split(";").map(pair => pair.split(",").map(Number));
      return Response.json({ code: "Ok", routes: [{ geometry: { coordinates }, distance: 120, duration: 90 }] });
    };
  `;
  apiProcess = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(routeProviderFixture)}`, "api.js"], { cwd: new URL(".", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  apiProcess.stdout.on("data", chunk => { logs += chunk.toString(); });
  apiProcess.stderr.on("data", chunk => { logs += chunk.toString(); });

  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (apiProcess.exitCode != null) break;
    try {
      const response = await fetch(`${baseUrl}/health/ready`);
      if (response.ok) { ready = true; break; }
    } catch { /* Wait for the local server to bind. */ }
    await delay(250);
  }
  assert.ok(ready, `API did not become ready. ${logs}`);

  const kerb = `i${randomBytes(4).toString("hex")}`.slice(0, 8);
  const password = `audit-${randomBytes(12).toString("base64url")}-A1!`;
  const request = (path, options = {}) => fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { Origin: baseUrl, ...(options.headers ?? {}) },
  });

  const signup = await request("/api/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kerb, name: "Integration Account", password }) });
  assert.equal(signup.status, 200, await signup.text());

  const login = await request("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kerb, password }) });
  assert.equal(login.status, 200, await login.text());
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "login should establish a session cookie");

  const unauthorized = await request("/api/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Unauthorized", bio: "No session", profileImageId: null }) });
  assert.equal(unauthorized.status, 401, "profile writes should require an authenticated session");

  const saved = await request("/api/profile", { method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Persisted Integration Name", bio: "Persisted profile bio", profileImageId: null }) });
  assert.equal(saved.status, 200, await saved.text());

  const profileResponse = await request("/api/profile", { headers: { Cookie: cookie } });
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  assert.equal(profile.name, "Persisted Integration Name");
  assert.equal(profile.bio, "Persisted profile bio");

  const record = await mongoClient.db(databaseName).collection("users").findOne({ kerb }, { projection: { name: 1, bio: 1 } });
  assert.equal(record?.name, "Persisted Integration Name");
  assert.equal(record?.bio, "Persisted profile bio");

  await t.test("delivery permissions, corrections, notifications, cancellation and payment", async () => {
    async function createParticipant(name) {
      const alias = `i${randomBytes(4).toString("hex")}`.slice(0, 8);
      const credentials = { kerb: alias, password };
      const options = body => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const signupResponse = await request("/api/signup", options({ ...credentials, name }));
      assert.equal(signupResponse.status, 200, await signupResponse.text());
      const loginResponse = await request("/api/login", options(credentials));
      assert.equal(loginResponse.status, 200, await loginResponse.text());
      return { alias, cookie: loginResponse.headers.get("set-cookie")?.split(";")[0] };
    }

    const helper = await createParticipant("Delivery Helper");
    const outsider = await createParticipant("Other Helper");
    const quests = mongoClient.db(databaseName).collection("requests");
    const requesterId = (await mongoClient.db(databaseName).collection("users").findOne({ kerb }))._id;
    const pickupLocation = { lat: 42.359, lng: -71.093, formattedAddress: "Integration Pickup" };
    const dropoffLocation = { lat: 42.361, lng: -71.1, formattedAddress: "Private Integration Drop-off" };
    const { insertedId } = await quests.insertOne({
      requester: kerb, requesterId, title: "Integration Delivery", description: "Carry a test item",
      status: "open", category: "Delivery", rewardCents: 500, helper: null, moderationStatus: "approved",
      pickup: pickupLocation.formattedAddress, dropoff: dropoffLocation.formattedAddress, pickupLocation, dropoffLocation,
      createdAt: new Date(), end: new Date(Date.now() + 3600000).toISOString(),
    });
    const base = `/api/requests/${insertedId}`;
    const detail = `/api/quests/${insertedId}`;
    const read = (path, actor = cookie) => request(path, { headers: { Cookie: actor } });
    const post = (path, actor, body = {}) => request(path, {
      method: "POST", headers: { Cookie: actor, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    async function result(response, status) {
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      return body;
    }
    let quest = (await result(await read(detail, helper.cookie), 200)).data;
    assert.equal(quest.dropoff, undefined);
    assert.equal(quest.dropoffLocation, undefined);
    assert.ok(quest.deliveryPreview.maxMeters > 0);
    for (const path of ["/api/get-all-requests"]) {
      const listing = (await result(await read(path, helper.cookie), 200)).data.find(item => item._id === String(insertedId));
      assert.ok(listing);
      assert.equal(listing.dropoffLocation, undefined);
    }
    const accept = actor => post("/api/connect-request", actor, { _id: String(insertedId) });
    const advance = async (expected, fields = {}, status = 200, actor = helper.cookie) => {
      const body = { action: "advance", version: quest.deliveryVersion, operationId: randomUUID(), ...fields };
      const response = await result(await post(`${base}/delivery`, actor, body), status);
      if (status === 200) {
        quest = response.data;
        assert.equal(quest.deliveryStage, expected);
        assert.equal((await quests.findOne({ _id: insertedId })).deliveryStage, expected);
      }
      return body;
    };
    await result(await accept(helper.cookie), 200);
    quest = (await result(await read(detail, helper.cookie), 200)).data;
    assert.equal(quest.deliveryStage, "accepted");
    assert.equal(quest.agreementSnapshot.dropoff, undefined);
    const acceptedList = (await result(await read("/api/my-quests", helper.cookie), 200)).data.find(item => item._id === String(insertedId));
    assert.equal(acceptedList.dropoffLocation, undefined);
    await result(await read(detail, outsider.cookie), 404);
    await advance(null, {}, 403, outsider.cookie);
    await advance(null, {}, 409, cookie);
    await result(await post(`${base}/progress`, helper.cookie, { stage: "started" }), 409);
    await result(await post(`${base}/completion`, cookie, { evidence: "Cannot skip delivery" }), 409);
    const farRoute = await result(await post(`${base}/directions?mode=foot&deliveryVersion=${quest.deliveryVersion}`, helper.cookie, { origin: { lat: 43, lng: -71.09 } }), 422);
    assert.equal(farRoute.data.code, "OutsideLocalArea");
    const routeOrigin = { lat: 42.358, lng: -71.093 };
    const pickupRoute = await result(await post(`${base}/directions?mode=foot`, helper.cookie, { origin: routeOrigin }), 200);
    assert.deepEqual(pickupRoute.data.points.at(-1), [pickupLocation.lat, pickupLocation.lng]);
    assert.equal((await quests.findOne({ _id: insertedId })).helperLocation, undefined);
    await result(await post(`${base}/directions?mode=driving`, helper.cookie, { origin: routeOrigin }), 502);
    await result(await read(`${base}/directions?mode=foot`), 404);
    const heading = await advance("heading_to_pickup");
    const duplicate = await result(await post(`${base}/delivery`, helper.cookie, heading), 200);
    assert.equal(duplicate.data.deliveryVersion, quest.deliveryVersion);
    await advance("accepted", { action: "undo" });
    await advance("heading_to_pickup");
    await advance("arrived_at_pickup");
    await advance(null, {}, 422);
    const far = { lat: 42.38, lng: -71.093, accuracy: 10 };
    await advance(null, { confirmed: true, location: far }, 422);
    await result(await post(`${base}/cancel`, helper.cookie, { reason: "Before pickup" }), 200);
    quest = (await result(await read(detail, helper.cookie), 200)).data;
    assert.equal(quest.status, "open");
    assert.equal(quest.agreementSnapshot, undefined);
    await result(await accept(helper.cookie), 200);
    quest = (await result(await read(detail, helper.cookie), 200)).data;
    await advance("heading_to_pickup");
    const contenders = await Promise.all([1, 2].map(() => post(`${base}/delivery`, helper.cookie, { action: "advance", version: quest.deliveryVersion, operationId: randomUUID() })));
    assert.deepEqual(contenders.map(item => item.status).sort(), [200, 409]);
    quest = (await result(await read(detail, helper.cookie), 200)).data;
    assert.equal(quest.deliveryStage, "arrived_at_pickup");
    await advance("picked_up", { confirmed: true, location: far, proximityAcknowledged: true });
    assert.equal(quest.dropoffLocation.formattedAddress, dropoffLocation.formattedAddress);
    const dropoffRoute = await result(await post(`${base}/directions?mode=foot`, helper.cookie, { origin: routeOrigin }), 200);
    assert.deepEqual(dropoffRoute.data.points.at(-1), [dropoffLocation.lat, dropoffLocation.lng]);
    await result(await read(`${base}/directions?mode=foot`, outsider.cookie), 404);
    await result(await post(`${base}/cancel`, helper.cookie, { reason: "After pickup" }), 409);
    await advance("picked_up", { action: "request_correction", reason: "Pickup selected by mistake" });
    await advance("arrived_at_pickup", { action: "approve_correction" }, 200, cookie);
    quest = (await result(await read(detail, helper.cookie), 200)).data;
    assert.equal(quest.dropoffLocation, undefined);
    await advance("picked_up", { confirmed: true });
    await advance("heading_to_dropoff");
    await advance("picked_up", { action: "back" });
    await advance("heading_to_dropoff");
    await advance("delivered", { confirmed: true });
    assert.equal(quest.status, "pending_review");
    await advance("delivered", { action: "request_correction", reason: "Not handed over yet" });
    await result(await post(`${base}/approve-completion`, cookie), 409);
    await advance("heading_to_dropoff", { action: "approve_correction" }, 200, cookie);
    await advance("delivered", { confirmed: true });
    const requesterView = (await result(await read(detail), 200)).data;
    assert.equal(requesterView.status, "pending_review");
    assert.ok(requesterView.deliveryMilestones.delivered);
    const notifications = (await result(await read("/api/notifications"), 200)).data.filter(item => item.requestId === String(insertedId));
    assert.equal(notifications.filter(item => item.message === "Heading to pickup.").length, 2, "once per assignment");
    assert.ok(notifications.some(item => item.message.includes("Please confirm completion")));
    assert.ok(notifications.every(item => !item.message.includes(dropoffLocation.formattedAddress)));
    await result(await post(`${base}/payment-sent`, cookie), 409);
    await result(await post(`${base}/approve-completion`, cookie), 200);
    await result(await post(`${base}/payment-sent`, cookie), 200);
    await result(await post(`${base}/confirm-payment`, helper.cookie), 200);
    const persisted = await quests.findOne({ _id: insertedId });
    assert.equal(persisted.status, "completed");
    assert.equal(persisted.locationSharingEnabled, false);
    assert.ok(persisted.deliveryAudit.some(event => event.previousSubmission));
    assert.equal(persisted.deliveryAudit.filter(event => event.operationId === heading.operationId).length, 1);
    assert.equal((await result(await read(`${detail}/review-status`, helper.cookie), 200)).eligible, true);
  });
});
