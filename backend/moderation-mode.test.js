const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveModerationMode } = require("./moderation-mode.js");

const localDevelopment = {
    NODE_ENV: "development",
    MONGODB_URI: "mongodb://127.0.0.1:27017/sidequest?replicaSet=sidequest",
    APP_BASE_URL: "http://localhost:5174",
};

test("moderation mode defaults to local auto-approval and production full moderation", () => {
    assert.equal(resolveModerationMode(localDevelopment), "auto_approve");
    assert.equal(resolveModerationMode({ NODE_ENV: "production", MONGODB_URI: "mongodb+srv://cluster.example.test/sidequest" }), "full");
});

test("all supported modes can be selected without changing code", () => {
    for (const mode of ["auto_approve", "basic", "full"]) {
        const config = { ...localDevelopment, MODERATION_MODE: mode };
        if (mode === "auto_approve") assert.equal(resolveModerationMode(config), mode);
        else assert.equal(resolveModerationMode({ ...config, MONGODB_URI: "mongodb+srv://cluster.example.test/sidequest" }), mode);
    }
});

test("auto-approval refuses production, public URLs, hosted runtimes, and remote databases", () => {
    const unsafe = [
        { ...localDevelopment, NODE_ENV: "production", MODERATION_MODE: "auto_approve" },
        { ...localDevelopment, APP_BASE_URL: "https://sidequest.example", MODERATION_MODE: "auto_approve" },
        { ...localDevelopment, RENDER_EXTERNAL_URL: "https://service.example", MODERATION_MODE: "auto_approve" },
        { ...localDevelopment, MONGODB_URI: "mongodb+srv://cluster.example.test/sidequest", MODERATION_MODE: "auto_approve" },
    ];
    for (const config of unsafe) assert.throws(() => resolveModerationMode(config), /restricted to local development/);
});

test("unknown modes fail closed", () => {
    assert.throws(() => resolveModerationMode({ ...localDevelopment, MODERATION_MODE: "off" }), /must be one of/);
});
