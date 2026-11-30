const STAGES = ["accepted", "heading_to_pickup", "arrived_at_pickup", "picked_up", "heading_to_dropoff", "delivered"];
const BACK = { heading_to_pickup: "accepted", arrived_at_pickup: "heading_to_pickup", heading_to_dropoff: "picked_up" };
const LABELS = ["Quest accepted", "Heading to pickup", "Arrived at pickup", "Item picked up", "Heading to drop-off", "Item delivered"];
const UNDO_MS = 10_000;

function isDelivery(quest) {
    return quest?.category === "Delivery";
}

function deliveryStage(quest) {
    if (!isDelivery(quest) || !quest.helper) return null;
    if (STAGES.includes(quest.deliveryStage)) return quest.deliveryStage;
    if ([2, "pending_review", "awaiting_payment", "payment_sent", "completed"].includes(quest.disputedFromStatus ?? quest.status)) return "delivered";
    return quest.questStage >= 2 ? "picked_up" : quest.questStage >= 1 ? "heading_to_pickup" : "accepted";
}

function hasPickup(stage) {
    return STAGES.indexOf(stage) >= STAGES.indexOf("picked_up");
}

function pickupRadius() {
    const value = Number(process.env.DELIVERY_PICKUP_RADIUS_METERS);
    return Number.isFinite(value) && value > 0 ? value : 100;
}

function distanceMeters(from, to) {
    if (![from?.lat, from?.lng, to?.lat, to?.lng].every(Number.isFinite)) return null;
    const radians = Math.PI / 180;
    const a = Math.sin((to.lat - from.lat) * radians / 2) ** 2
        + Math.cos(from.lat * radians) * Math.cos(to.lat * radians) * Math.sin((to.lng - from.lng) * radians / 2) ** 2;
    return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, a)));
}

function deliveryPreview(quest) {
    const from = quest.pickupLocation;
    const to = quest.dropoffLocation;
    const meters = distanceMeters(from, to);
    if (meters == null) return null;
    // Quantize the estimate so the preview does not expose a destination pin.
    const band = Math.floor(meters / 500);
    const area = meters < 500 ? "Near pickup" : `In the area ${Math.abs(to.lat - from.lat) >= Math.abs(to.lng - from.lng) ? (to.lat >= from.lat ? "north" : "south") : (to.lng >= from.lng ? "east" : "west")} of pickup`;
    return { area, minMeters: band * 500, maxMeters: (band + 1) * 500 };
}

module.exports = { STAGES, BACK, LABELS, UNDO_MS, isDelivery, deliveryStage, hasPickup, pickupRadius, distanceMeters, deliveryPreview };
