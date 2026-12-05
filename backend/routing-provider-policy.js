const ROUTE_PROVIDER_INTERVAL_MS = 1000;
const { logDatabaseWrite } = require("./db-write-context.js");

async function acquireRouteSlot(binding, now = Date.now()) {
    if (!binding) throw new Error("The D1 route provider guard is unavailable.");
    const update = await binding.prepare(
        "UPDATE sidequest_route_provider_guard SET next_allowed_at = ? WHERE id = 1 AND next_allowed_at <= ?",
    ).bind(now + ROUTE_PROVIDER_INTERVAL_MS, now).run();
    const changes = Number(update?.meta?.changes ?? update?.changes ?? 0);
    logDatabaseWrite({ rowsWritten: Number(update?.meta?.rows_written ?? changes), statements: 1, collections: ["route_provider_guard"], records: changes });
    if (changes === 1) return { allowed: true, retryAfterSeconds: 0 };
    const guard = await binding.prepare("SELECT next_allowed_at FROM sidequest_route_provider_guard WHERE id = 1").first();
    const nextAllowed = Number(guard?.next_allowed_at);
    return {
        allowed: false,
        retryAfterSeconds: Number.isFinite(nextAllowed)
            ? Math.max(1, Math.ceil((nextAllowed - now) / 1000))
            : 1,
    };
}

module.exports = { ROUTE_PROVIDER_INTERVAL_MS, acquireRouteSlot };
