import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BSON, ObjectId } from "mongodb";
import { collections, documentStatements, stagingSchema } from "./export-to-d1.mjs";

test("local D1 staging preserves typed records and large image bytes", () => {
    const database = new DatabaseSync(":memory:");
    try {
        database.exec(stagingSchema);
        const imageId = new ObjectId();
        const quest = { _id: new ObjectId(), title: "Alice’s quest 👋", imageId, createdAt: new Date("2026-11-30T12:00:00Z"), rewardCents: 300 };
        const image = { _id: imageId, requestId: quest._id, bytes: new BSON.Binary(Buffer.alloc(2_100_000, 0xac)) };
        for (const [collection, document] of [["requests", quest], ["images", image]]) {
            for (const statement of documentStatements(collection, document)) {
                assert.ok(Buffer.byteLength(statement) < 100_000);
                database.exec(statement);
            }
            const { document_id, byte_count, sha256 } = database.prepare("SELECT * FROM sidequest_migration_documents WHERE collection = ?").get(collection);
            const chunks = database.prepare("SELECT content FROM sidequest_migration_chunks WHERE collection = ? AND document_id = ? ORDER BY part").all(collection, document_id);
            const payload = Buffer.concat(chunks.map(({ content }) => Buffer.from(content)));
            assert.equal(payload.length, byte_count);
            assert.equal(createHash("sha256").update(payload).digest("hex"), sha256);
            assert.equal(payload.toString(), BSON.EJSON.stringify(document, { relaxed: false }));
        }
        assert.equal(collections.includes("sessions"), false);
    } finally {
        database.close();
    }
});
