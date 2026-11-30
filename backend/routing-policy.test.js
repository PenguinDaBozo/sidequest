const test = require("node:test");
const assert = require("node:assert/strict");

let routing;
test.before(async () => { routing = await import("../frontend/src/data/routingPolicy.mjs"); });

const config = { autoRouteKm: 2, localAreaKm: 5, hysteresisKm: 0.1 };
const origin = [42.36, -71.09];
const destinationAtKm = km => [origin[0], origin[1] + km / (111.195 * Math.cos(origin[0] * Math.PI / 180))];

test("Haversine distance classifies near, local, distant, and international locations", () => {
    for (const km of [0.1, 1]) assert.equal(routing.classifyRoutingDistance(routing.haversineDistanceKm(origin, destinationAtKm(km)), null, config), "automatic");
    assert.equal(routing.classifyRoutingDistance(routing.haversineDistanceKm(origin, destinationAtKm(5)), null, config), "explicit");
    assert.equal(routing.classifyRoutingDistance(routing.haversineDistanceKm(origin, destinationAtKm(100)), null, config), "outside");
    assert.equal(routing.classifyRoutingDistance(routing.haversineDistanceKm(origin, [48.8566, 2.3522]), null, config), "outside");
});

test("invalid and unavailable locations never produce a routing distance", () => {
    assert.equal(routing.haversineDistanceKm(origin, null), null);
    assert.equal(routing.haversineDistanceKm(origin, [91, 0]), null);
    assert.equal(routing.classifyRoutingDistance(null, null, config), "unavailable");
});

test("distance hysteresis prevents GPS fluctuations from switching bands repeatedly", () => {
    assert.equal(routing.classifyRoutingDistance(2.05, "automatic", config), "automatic");
    assert.equal(routing.classifyRoutingDistance(1.95, "explicit", config), "explicit");
    assert.equal(routing.classifyRoutingDistance(4.95, "outside", config), "outside");
    assert.equal(routing.classifyRoutingDistance(5.05, "explicit", config), "explicit");
    assert.equal(routing.classifyRoutingDistance(1.8, "explicit", config), "automatic");
    assert.equal(routing.classifyRoutingDistance(4.8, "outside", config), "explicit");
});
