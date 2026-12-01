import { createHash } from "node:crypto";
import { open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BSON, MongoClient } from "mongodb";
import dotenv from "dotenv";

// This one-time tool reads the legacy source; the deployed app runs only on D1.
// Browser sessions are deliberately excluded so users reauthenticate through Access.
export const collections = [
    "users", "requests", "messages", "notifications", "feedback", "questReviews",
    "reviewReports", "disputes", "userReports", "adminAudit", "questModerationCases",
    "images", "imageStorage", "recentUserSearches", "recommendationImpressions",
];

const chunkBytes = 32 * 1024;
export const stagingSchema = `
CREATE TABLE IF NOT EXISTS sidequest_migration_documents (
    collection TEXT NOT NULL,
    document_id TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    byte_count INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (collection, document_id)
);
CREATE TABLE IF NOT EXISTS sidequest_migration_chunks (
    collection TEXT NOT NULL,
    document_id TEXT NOT NULL,
    part INTEGER NOT NULL,
    content BLOB NOT NULL,
    PRIMARY KEY (collection, document_id, part),
    FOREIGN KEY (collection, document_id)
        REFERENCES sidequest_migration_documents(collection, document_id)
);
CREATE TABLE IF NOT EXISTS sidequest_unique_keys (
    collection TEXT NOT NULL,
    index_name TEXT NOT NULL,
    key TEXT NOT NULL,
    document_id TEXT NOT NULL,
    PRIMARY KEY (collection, index_name, key),
    UNIQUE (collection, index_name, document_id)
);
CREATE TABLE IF NOT EXISTS sidequest_write_guards (
    ok INTEGER NOT NULL CHECK (ok = 1)
);
`;

function literal(value) {
    return "'" + value.replaceAll("'", "''") + "'";
}

function isLoopbackHost(hostname) {
    const normalized = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "");
    return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function isLocalMongoUri(value) {
    if (!value) return false;
    try {
        const url = new URL(value);
        const hosts = url.host.split(",").map(part => part.split(":")[0]);
        return hosts.length > 0 && hosts.every(isLoopbackHost);
    } catch { return false; }
}

export function* documentStatements(collection, document) {
    if (!collections.includes(collection) || document._id == null) throw new Error("Invalid migration record.");
    // Canonical Extended JSON preserves ObjectIds, dates, numbers, and binary.
    const id = literal(BSON.EJSON.stringify(document._id, { relaxed: false }));
    const table = literal(collection);
    const payload = Buffer.from(BSON.EJSON.stringify(document, { relaxed: false }), "utf8");
    const hash = createHash("sha256").update(payload).digest("hex");
    yield "INSERT INTO sidequest_migration_documents (collection,document_id,version,byte_count,sha256) VALUES (" + table + "," + id + ",0," + payload.length + ",'" + hash + "');\n";
    for (let offset = 0; offset < payload.length; offset += chunkBytes) {
        const hex = payload.subarray(offset, offset + chunkBytes).toString("hex");
        yield "INSERT INTO sidequest_migration_chunks VALUES (" + table + "," + id + "," + offset / chunkBytes + ",X'" + hex + "');\n";
    }
    for (const item of uniqueKeys(collection, document)) {
        yield "INSERT INTO sidequest_unique_keys VALUES (" + table + ",'" + item.name + "'," + literal(item.key) + "," + id + ");\n";
    }
}

function uniqueKeys(collection, document) {
    const keys = [];
    const add = (name, values) => {
        if (values.some(value => value == null)) return;
        keys.push({ name, key: BSON.EJSON.stringify(values, { relaxed: false }) });
    };
    if (collection === "users") {
        add("kerb", [document.kerb]);
        if (typeof document.externalIdentityId === "string") add("external_identity", [document.identityProvider, document.externalIdentityId]);
    } else if (collection === "requests" && typeof document.idempotencyKey === "string") {
        add("request_idempotency", [document.requester, document.idempotencyKey]);
        if (document.requesterId) add("request_idempotency_by_user", [document.requesterId, document.idempotencyKey]);
    } else if (collection === "recentUserSearches") {
        add("recent_user_search_unique", [document.viewerId, document.targetKerb]);
    } else if (collection === "recommendationImpressions") {
        add("recommendation_impression_unique", [document.viewerId, document.candidateId]);
    } else if (collection === "questReviews") {
        add("quest_reviewer", [document.questId, document.reviewer]);
        if (document.reviewerId) add("review_once_by_user", [document.questId, document.reviewerId]);
    } else if (collection === "reviewReports" && document.reporterId) {
        add("review_report_once_by_user", [document.reviewId, document.reporterId]);
    } else if (collection === "notifications" && typeof document.dedupeKey === "string") {
        add("notification_dedupe", [document.dedupeKey]);
    }
    return keys;
}

async function exportLocalMongo(outputPath) {
    const repo = await realpath(fileURLToPath(new URL("../../", import.meta.url)));
    const destinationDirectory = await realpath(dirname(resolve(outputPath)));
    const relativeDirectory = relative(repo, destinationDirectory);
    if (!isAbsolute(relativeDirectory) && relativeDirectory !== ".." && !relativeDirectory.startsWith(".." + sep)) {
        throw new Error("Store the export in a private directory outside the repository.");
    }
    outputPath = resolve(destinationDirectory, basename(outputPath));
    dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)), quiet: true });
    const uri = process.env.MONGODB_URI;
    if (!uri || !isLocalMongoUri(uri)) throw new Error("Set MONGODB_URI to the local SideQuest MongoDB instance.");
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    const db = client.db(process.env.MONGODB_DB_NAME || "sidequest");
    let output;
    let complete = false;
    try {
        await client.connect();
        output = await open(outputPath, "wx", 0o600);
        await output.writeFile(stagingSchema);
        for (const name of collections) {
            let count = 0;
            for await (const document of db.collection(name).find({}, { promoteValues: false })) {
                const migratedDocument = { ...document };
                if (name === "users") delete migratedDocument.password;
                for (const statement of documentStatements(name, migratedDocument)) await output.writeFile(statement);
                count++;
            }
            console.log(`${name}: ${count}`);
        }
        await output.sync();
        complete = true;
    } finally {
        try {
            if (output) {
                await output.close();
                if (!complete) await unlink(outputPath);
            }
        } finally {
            await client.close();
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const output = process.argv[2];
    if (!output || process.argv.length !== 3) {
        console.error("Usage: node export-to-d1.mjs <new SQL file in a private directory outside the repository>");
        process.exitCode = 1;
    } else {
        try {
            await exportLocalMongo(output);
        } catch (error) {
            console.error(`Local migration export failed (${error.code ?? error.name}).`);
            process.exitCode = 1;
        }
    }
}
