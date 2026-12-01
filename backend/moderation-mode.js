const VALID_MODES = Object.freeze(["auto_approve", "basic", "full"]);

function isLoopbackHost(hostname) {
    const normalized = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "");
    return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function hasPublicApplicationUrl(env) {
    for (const name of ["APP_BASE_URL", "FRONTEND_URL", "FRONTEND_ORIGIN"]) {
        if (!env[name]) continue;
        let hostname;
        try { hostname = new URL(env[name]).hostname; }
        catch { throw new Error(`${name} must be a valid URL when configured.`); }
        if (!isLoopbackHost(hostname)) return true;
    }
    return false;
}

function resolveModerationMode(env = process.env) {
    const nodeEnv = env.NODE_ENV || "development";
    const configuredMode = env.MODERATION_MODE?.trim().toLowerCase();
    const mode = configuredMode || (nodeEnv === "production" ? "full" : "auto_approve");
    if (!VALID_MODES.includes(mode)) throw new Error(`MODERATION_MODE must be one of: ${VALID_MODES.join(", ")}.`);

    if (mode === "auto_approve") {
        const hostedRuntime = ["RENDER_EXTERNAL_URL", "CF_PAGES_URL", "VERCEL_URL", "FLY_APP_NAME", "K_SERVICE", "WEBSITE_HOSTNAME"]
            .some(name => Boolean(env[name]));
        if (nodeEnv === "production" || hostedRuntime || hasPublicApplicationUrl(env)) {
            throw new Error("MODERATION_MODE=auto_approve is restricted to local development. Use basic or full outside local development.");
        }
    }
    return mode;
}

module.exports = { VALID_MODES, resolveModerationMode };
