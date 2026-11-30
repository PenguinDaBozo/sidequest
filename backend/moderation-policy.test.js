const test = require("node:test");
const assert = require("node:assert/strict");
const { screenBasicQuest, screenQuest } = require("./moderation-policy.js");

test("basic moderation allows ordinary requests but holds suspicious content and public images", () => {
    assert.equal(screenBasicQuest({ title: "Pick up groceries", description: "Please bring groceries to my dorm." }).action, "allow");
    assert.equal(screenBasicQuest({ title: "Help", description: "Buy illegal drugs for me." }).action, "review");
    assert.equal(screenBasicQuest({ title: "Pick up groceries", description: "Please bring groceries.", hasImage: true }).action, "review");
});

test("basic moderation rejects only high-confidence prohibited requests", () => {
    assert.equal(screenBasicQuest({ title: "Take my exam for me", description: "Complete my exam for me." }).action, "reject");
});

test("basic review terms are configurable and only add a manual review signal", () => {
    const previous = process.env.MODERATION_BASIC_REVIEW_TERMS;
    process.env.MODERATION_BASIC_REVIEW_TERMS = "meet outside campus, unusual phrase";
    try {
        const result = screenBasicQuest({ title: "Delivery", description: "Please meet outside campus." });
        assert.equal(result.action, "review");
        assert.ok(result.signals.some(signal => signal.id === "configured-review-term"));
        assert.equal(screenQuest({ title: "Delivery", description: "Please meet outside campus." }).action, "allow");
    } finally {
        if (previous === undefined) delete process.env.MODERATION_BASIC_REVIEW_TERMS;
        else process.env.MODERATION_BASIC_REVIEW_TERMS = previous;
    }
});
