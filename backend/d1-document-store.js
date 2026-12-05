const { createHash } = require("node:crypto");
const { EJSON, ObjectId } = require("bson");
const { logDatabaseWrite } = require("./db-write-context.js");

// App validation and JSON APIs expect BSON numeric values to be plain JS numbers.
// Strict Extended JSON deserializes $numberInt/$numberDouble into BSON wrapper
// objects, which makes Number.isSafeInteger(deliveryVersion) and coordinate
// validation fail after a D1 round trip. Relaxed EJSON still preserves dates,
// ObjectIds, binary values, and other BSON types while returning numbers as
// ordinary primitives.
const ejson = value => EJSON.stringify(value, { relaxed: true });
const parseEjson = value => EJSON.parse(value, { relaxed: true });
const CHUNK_BYTES = 32 * 1024;

function documentKey(id) { return ejson(id); }
function clone(value) { return parseEjson(ejson(value)); }

function getPath(value, path) {
    let current = value;
    for (const part of path.split(".")) {
        if (current == null || !Object.hasOwn(current, part)) return undefined;
        current = current[part];
    }
    return current;
}

function pathValues(value, path) {
    let values = [value];
    for (const part of path.split(".")) {
        values = values.flatMap(item => {
            if (Array.isArray(item)) return item.flatMap(entry => entry != null && Object.hasOwn(entry, part) ? [entry[part]] : []);
            return item != null && Object.hasOwn(item, part) ? [item[part]] : [];
        });
    }
    return values;
}

function setPath(value, path, next) {
    const parts = path.split(".");
    let current = value;
    for (const part of parts.slice(0, -1)) {
        if (!current[part] || typeof current[part] !== "object") current[part] = {};
        current = current[part];
    }
    current[parts.at(-1)] = clone(next);
}

function unsetPath(value, path) {
    const parts = path.split(".");
    let current = value;
    for (const part of parts.slice(0, -1)) {
        current = current?.[part];
        if (!current || typeof current !== "object") return;
    }
    if (current) delete current[parts.at(-1)];
}

function comparable(value) {
    if (value instanceof Date) return value.getTime();
    if (value instanceof ObjectId) return value.toHexString();
    if (value && typeof value === "object") return ejson(value);
    return value;
}

function equal(left, right) {
    if (left instanceof RegExp) return typeof right === "string" && left.test(right);
    if (Array.isArray(left)) return left.some(item => equal(item, right));
    if (Array.isArray(right)) return right.some(item => equal(left, item));
    return comparable(left) === comparable(right);
}

function bsonType(value) {
    if (value === undefined) return "missing";
    if (value === null) return "null";
    if (value instanceof Date) return "date";
    if (value instanceof ObjectId) return "objectId";
    if (typeof value === "string") return "string";
    if (typeof value === "boolean") return "bool";
    if (typeof value === "number") return Number.isInteger(value) ? "int" : "double";
    if (Array.isArray(value)) return "array";
    return "object";
}

function compareValue(actual, operator, expected) {
    const values = Array.isArray(actual) ? actual : [actual];
    if (operator === "$exists") return Boolean(expected) === (actual !== undefined);
    if (operator === "$ne") return !values.some(value => equal(value, expected));
    if (operator === "$nin") return !values.some(value => (expected ?? []).some(item => equal(value, item)));
    if (operator === "$in") return values.some(value => (expected ?? []).some(item => equal(value, item)));
    if (operator === "$type") return values.some(value => bsonType(value) === expected);
    if (operator === "$regex") {
        const expression = expected instanceof RegExp ? expected : new RegExp(String(expected), "i");
        return values.some(value => typeof value === "string" && expression.test(value));
    }
    if (["$lt", "$lte", "$gt", "$gte"].includes(operator)) return values.some(value => {
        const left = comparable(value);
        const right = comparable(expected);
        if (left == null || right == null) return false;
        if (operator === "$lt") return left < right;
        if (operator === "$lte") return left <= right;
        if (operator === "$gt") return left > right;
        return left >= right;
    });
    return false;
}

function expressionValue(expression, document) {
    if (typeof expression === "string" && expression.startsWith("$")) return getPath(document, expression.slice(1));
    if (Array.isArray(expression)) return expression.map(item => expressionValue(item, document));
    if (expression && typeof expression === "object") {
        if (Object.hasOwn(expression, "$ifNull")) {
            const [value, fallback] = expressionValue(expression.$ifNull, document);
            return value == null ? fallback : value;
        }
        if (Object.hasOwn(expression, "$add")) return expressionValue(expression.$add, document).reduce((sum, value) => sum + Number(value ?? 0), 0);
    }
    return expression;
}

function matches(document, filter = {}) {
    for (const [key, expected] of Object.entries(filter)) {
        if (key === "$and") {
            if (!expected.every(item => matches(document, item))) return false;
            continue;
        }
        if (key === "$or") {
            if (!expected.some(item => matches(document, item))) return false;
            continue;
        }
        if (key === "$expr") {
            if (expected.$lte) {
                const [left, right] = expressionValue(expected.$lte, document);
                if (!(left <= right)) return false;
            }
            continue;
        }
        const values = pathValues(document, key);
        const actual = values.length ? values : [undefined];
        if (expected instanceof RegExp) {
            if (!actual.some(value => typeof value === "string" && expected.test(value))) return false;
            continue;
        }
        if (expected && typeof expected === "object" && !Array.isArray(expected) && !(expected instanceof Date) && !(expected instanceof ObjectId)) {
            const operators = Object.keys(expected).some(name => name.startsWith("$"));
            if (!operators) {
                if (!actual.some(value => equal(value, expected))) return false;
                continue;
            }
            let valid = true;
            const options = String(expected.$options ?? "");
            for (const [operator, operand] of Object.entries(expected)) {
                if (operator === "$options") continue;
                const result = operator === "$regex"
                    ? actual.some(value => typeof value === "string" && new RegExp(String(operand), options).test(value))
                    : actual.some(value => compareValue(value, operator, operand));
                if (!result) { valid = false; break; }
            }
            if (!valid) return false;
            continue;
        }
        if (expected === null) {
            if (!actual.some(value => value == null)) return false;
        } else if (!actual.some(value => equal(value, expected))) {
            return false;
        }
    }
    return true;
}

function applyUpdate(document, update, inserting = false) {
    const result = clone(document);
    for (const [operator, fields] of Object.entries(update ?? {})) {
        if (operator === "$set" || (operator === "$setOnInsert" && inserting)) {
            for (const [path, value] of Object.entries(fields)) setPath(result, path, value);
        } else if (operator === "$unset") {
            for (const path of Object.keys(fields)) unsetPath(result, path);
        } else if (operator === "$inc") {
            for (const [path, amount] of Object.entries(fields)) setPath(result, path, Number(getPath(result, path) ?? 0) + Number(amount));
        } else if (operator === "$push" || operator === "$addToSet") {
            for (const [path, value] of Object.entries(fields)) {
                const array = getPath(result, path) ?? [];
                const additions = value && typeof value === "object" && Array.isArray(value.$each) ? value.$each : [value];
                const next = [...array];
                for (const item of additions) if (operator === "$push" || !next.some(existing => equal(existing, item))) next.push(clone(item));
                if (operator === "$push" && Number.isInteger(value?.$slice)) {
                    if (value.$slice < 0) next.splice(0, Math.max(0, next.length - Math.abs(value.$slice)));
                    else next.splice(value.$slice);
                }
                setPath(result, path, next);
            }
        } else if (operator === "$pull") {
            for (const [path, selector] of Object.entries(fields)) {
                const array = getPath(result, path) ?? [];
                setPath(result, path, array.filter(item => {
                    if (selector && typeof selector === "object" && !Array.isArray(selector) && !Object.keys(selector).some(name => name.startsWith("$"))) return !matches(item, selector);
                    return !equal(item, selector);
                }));
            }
        }
    }
    return result;
}

function equalitySeed(filter) {
    const seed = {};
    for (const [path, value] of Object.entries(filter ?? {})) {
        if (path.startsWith("$") || (value && typeof value === "object" && Object.keys(value).some(name => name.startsWith("$")))) continue;
        setPath(seed, path, value);
    }
    return seed;
}

function project(document, projection) {
    if (!projection || !Object.keys(projection).length) return clone(document);
    const entries = Object.entries(projection);
    const include = entries.some(([, value]) => Boolean(value));
    if (!include) {
        const result = clone(document);
        for (const [path, value] of entries) if (!value) unsetPath(result, path);
        return result;
    }
    const result = {};
    for (const [path, value] of entries) if (value) {
        const found = getPath(document, path);
        if (found !== undefined) setPath(result, path, found);
    }
    if (projection._id !== 0 && document._id !== undefined && result._id === undefined) result._id = clone(document._id);
    return result;
}

function sortDocuments(documents, sort) {
    const keys = Object.entries(sort ?? {});
    if (!keys.length) return documents;
    return [...documents].sort((left, right) => {
        for (const [path, direction] of keys) {
            const a = comparable(getPath(left, path));
            const b = comparable(getPath(right, path));
            if (a === b) continue;
            if (a == null) return direction < 0 ? 1 : -1;
            if (b == null) return direction < 0 ? -1 : 1;
            if (a < b) return direction < 0 ? 1 : -1;
            if (a > b) return direction < 0 ? -1 : 1;
        }
        return 0;
    });
}

function uniqueKeys(collection, document) {
    const keys = [];
    const add = (name, values) => {
        if (values.some(value => value == null)) return;
        keys.push({ name, key: ejson(values) });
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

function epoch(value) {
    if (value == null) return null;
    const timestamp = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(timestamp) ? timestamp : null;
}

function textId(value) {
    if (value == null) return null;
    return value instanceof ObjectId ? value.toHexString() : String(value);
}

function relationalRow(collection, source) {
    const document = clone(source);
    // Old records may still carry an embedded coordinate snapshot. New quest
    // payloads only store the sharing switch; coordinates live in their own table.
    if (collection === "requests") delete document.helperLocation;
    const payload = ejson(document);
    if (collection === "users") return {
        table: "sidequest_users", key: "id", id: documentKey(document._id),
        columns: ["kerb", "identity_provider", "external_identity_id", "email", "username", "display_name", "created_at", "last_active_at", "payload"],
        values: [document.kerb ?? null, document.identityProvider ?? null, document.externalIdentityId ?? null,
            document.email ?? null, document.username ?? null, document.username ?? null,
            epoch(document.createdAt), epoch(document.lastActiveAt), payload],
    };
    if (collection === "requests") {
        const values = uniqueKeys(collection, document);
        const idempotency = typeof document.idempotencyKey === "string" ? document.idempotencyKey : null;
        return {
            table: "sidequest_quests", key: "id", id: documentKey(document._id),
            columns: ["status", "requester_id", "requester", "helper_id", "helper", "created_at", "expires_at", "reward_cents", "idempotency_key", "location_sharing_enabled", "payload"],
            values: [document.status == null ? null : String(document.status), textId(document.requesterId), document.requester ?? null,
                textId(document.helperId), document.helper ?? null, epoch(document.createdAt), epoch(document.end ?? document.expiresAt),
                Number.isSafeInteger(document.rewardCents) ? document.rewardCents : Number.isFinite(Number(document.pay)) ? Math.round(Number(document.pay) * 100) : null,
                idempotency, document.locationSharingEnabled === true ? 1 : 0, payload],
            uniqueKeys: values,
        };
    }
    const keys = uniqueKeys(collection, document).map(key => ejson([key.name, key.key]));
    return {
        table: "sidequest_records", key: "record_id", id: documentKey(document._id),
        collection,
        columns: ["unique_one", "unique_two", "created_at", "expires_at", "owner_id", "request_id", "payload"],
        values: [keys[0] ?? null, keys[1] ?? null, epoch(document.createdAt), epoch(document.expiresAt), textId(document.ownerId), textId(document.requestId), payload],
    };
}

function relationalInsert(statement, row, version = 0) {
    const columns = row.collection
        ? ["collection", "record_id", ...row.columns, "version"]
        : [row.key, ...row.columns, "version"];
    const values = row.collection ? [row.collection, row.id, ...row.values, version] : [row.id, ...row.values, version];
    return statement.prepare(`INSERT INTO ${row.table} (${columns.join(", ")}) VALUES (${values.map(() => "?").join(", ")})`).bind(...values);
}

function relationalUpdate(statement, row, previousRow, version) {
    const changed = row.columns.map((column, index) => ({ column, value: row.values[index], previous: previousRow.values[index] }))
        .filter(item => !Object.is(item.value, item.previous));
    if (!changed.length) return null;
    const where = row.collection ? "collection = ? AND record_id = ? AND version = ?" : `${row.key} = ? AND version = ?`;
    const bindings = row.collection ? [row.collection, row.id, version] : [row.id, version];
    return statement.prepare(`UPDATE ${row.table} SET ${changed.map(({ column }) => `${column} = ?`).join(", ")}, version = version + 1 WHERE ${where}`)
        .bind(...changed.map(({ value }) => value), ...bindings);
}

function relationalDelete(statement, row, version) {
    const where = row.collection ? "collection = ? AND record_id = ? AND version = ?" : `${row.key} = ? AND version = ?`;
    const bindings = row.collection ? [row.collection, row.id, version] : [row.id, version];
    return statement.prepare(`DELETE FROM ${row.table} WHERE ${where}`).bind(...bindings);
}

function duplicateKey(error) {
    if (/UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(String(error?.message ?? ""))) {
        const duplicate = new Error("Duplicate key.");
        duplicate.code = 11000;
        return duplicate;
    }
    return error;
}

function isConcurrentWriteConflict(error) {
    return /CHECK constraint failed:\s*ok\s*=\s*1/i.test(String(error?.message ?? ""));
}

class D1Session {
    constructor(client) {
        this.client = client;
        this.active = false;
        this.collections = new Map();
    }
    async withTransaction(callback) {
        if (this.active) throw new Error("Nested D1 transactions are not supported.");
        this.active = true;
        try {
            const result = await callback();
            await this.client.commit(this);
            return result;
        } finally {
            this.active = false;
            this.collections.clear();
        }
    }
    async endSession() { this.collections.clear(); }
}

class D1Cursor {
    constructor(collection, filter, options = {}) {
        this.collection = collection;
        this.filter = filter;
        this.options = { ...options };
        this.skipCount = 0;
        this.limitCount = 0;
    }
    sort(value) { this.options.sort = value; return this; }
    limit(value) { this.limitCount = Math.max(0, Number(value) || 0); return this; }
    skip(value) { this.skipCount = Math.max(0, Number(value) || 0); return this; }
    project(value) { this.options.projection = value; return this; }
    async toArray() {
        let documents = (await this.collection._all(this.options.session)).filter(document => matches(document, this.filter));
        documents = sortDocuments(documents, this.options.sort);
        if (this.skipCount) documents = documents.slice(this.skipCount);
        if (this.limitCount) documents = documents.slice(0, this.limitCount);
        return documents.map(document => project(document, this.options.projection));
    }
    async *[Symbol.asyncIterator]() {
        for (const document of await this.toArray()) yield document;
    }
}

class D1Collection {
    constructor(database, name) { this.database = database; this.name = name; }
    createIndex() { return Promise.resolve("d1_document_index"); }
    find(filter = {}, options = {}) { return new D1Cursor(this, filter, options); }
    async _all(session) {
        if (session?.active) {
            if (!session.collections.has(this.name)) session.collections.set(this.name, await this.database.loadCollection(this.name));
            return [...session.collections.get(this.name).values()].filter(entry => !entry.deleted).map(entry => entry.document);
        }
        return [...(await this.database.loadCollection(this.name)).values()].map(entry => entry.document);
    }
    async findOne(filter = {}, options = {}) {
        return (await this.find(filter, options).limit(1).toArray())[0] ?? null;
    }
    async insertOne(document, options = {}) {
        const work = async session => {
            const next = clone(document);
            next._id ??= new ObjectId();
            return this.database.stageInsert(this.name, next, session);
        };
        return options.session ? work(options.session) : this.database.atomic(work);
    }
    async insertMany(documents, options = {}) {
        const work = async session => {
            const insertedIds = {};
            for (let index = 0; index < documents.length; index++) insertedIds[index] = (await this.insertOne(documents[index], { session })).insertedId;
            return { acknowledged: true, insertedCount: documents.length, insertedIds };
        };
        return options.session ? work(options.session) : this.database.atomic(work);
    }
    async updateOne(filter, update, options = {}) { return this._update(filter, update, options, false); }
    async updateMany(filter, update, options = {}) { return this._update(filter, update, options, true); }
    async _update(filter, update, options, many) {
        const work = async session => {
            const found = (await this.database.records(this.name, session)).filter(entry => !entry.deleted && matches(entry.document, filter));
            const targets = many ? found : found.slice(0, 1);
            if (!targets.length && options.upsert) {
                const inserted = applyUpdate(equalitySeed(filter), update, true);
                inserted._id ??= new ObjectId();
                await this.database.stageInsert(this.name, inserted, session);
                return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted._id };
            }
            let modifiedCount = 0;
            for (const entry of targets) {
                const next = applyUpdate(entry.document, update);
                if (ejson(next) !== ejson(entry.document)) {
                    await this.database.stageUpdate(this.name, entry, next, session);
                    modifiedCount++;
                }
            }
            return { acknowledged: true, matchedCount: targets.length, modifiedCount, upsertedCount: 0, upsertedId: null };
        };
        return options.session ? work(options.session) : this.database.atomic(work);
    }
    async findOneAndUpdate(filter, update, options = {}) {
        const work = async session => {
            const entry = (await this.database.records(this.name, session)).find(item => !item.deleted && matches(item.document, filter));
            if (!entry && options.upsert) {
                const inserted = applyUpdate(equalitySeed(filter), update, true);
                inserted._id ??= new ObjectId();
                await this.database.stageInsert(this.name, inserted, session);
                return inserted;
            }
            if (!entry) return null;
            const before = clone(entry.document);
            const after = applyUpdate(entry.document, update);
            await this.database.stageUpdate(this.name, entry, after, session);
            return options.returnDocument === "before" ? before : after;
        };
        return options.session ? work(options.session) : this.database.atomic(work);
    }
    async deleteOne(filter, options = {}) { return this._delete(filter, options, false); }
    async deleteMany(filter, options = {}) { return this._delete(filter, options, true); }
    async _delete(filter, options, many) {
        const work = async session => {
            const found = (await this.database.records(this.name, session)).filter(entry => !entry.deleted && matches(entry.document, filter));
            const targets = many ? found : found.slice(0, 1);
            for (const entry of targets) await this.database.stageDelete(this.name, entry, session);
            return { acknowledged: true, deletedCount: targets.length };
        };
        return options.session ? work(options.session) : this.database.atomic(work);
    }
    async bulkWrite(operations, options = {}) {
        const work = async session => {
            let matchedCount = 0, modifiedCount = 0, insertedCount = 0, deletedCount = 0;
            for (const operation of operations) {
                try {
                    if (operation.updateOne) {
                        const result = await this.updateOne(operation.updateOne.filter, operation.updateOne.update, { ...operation.updateOne, session });
                        matchedCount += result.matchedCount; modifiedCount += result.modifiedCount; insertedCount += result.upsertedCount ?? 0;
                    } else if (operation.updateMany) {
                        const result = await this.updateMany(operation.updateMany.filter, operation.updateMany.update, { ...operation.updateMany, session });
                        matchedCount += result.matchedCount; modifiedCount += result.modifiedCount;
                    } else if (operation.insertOne) {
                        await this.insertOne(operation.insertOne.document, { session }); insertedCount++;
                    } else if (operation.deleteOne) {
                        deletedCount += (await this.deleteOne(operation.deleteOne.filter, { session })).deletedCount;
                    } else if (operation.deleteMany) {
                        deletedCount += (await this.deleteMany(operation.deleteMany.filter, { session })).deletedCount;
                    } else throw new Error("Unsupported bulk write operation.");
                } catch (error) {
                    if (options.ordered !== false) throw error;
                }
            }
            return { acknowledged: true, matchedCount, modifiedCount, insertedCount, deletedCount };
        };
        return options.session ? work(options.session) : this.database.atomic(work);
    }
}

class D1Database {
    constructor(binding) {
        if (!binding) throw new Error("The Cloudflare D1 binding is missing.");
        this.binding = binding;
        this.collections = new Map();
    }
    collection(name) {
        if (!this.collections.has(name)) this.collections.set(name, new D1Collection(this, name));
        return this.collections.get(name);
    }
    async command() { await this.binding.prepare("SELECT 1 AS ping").first(); return { ok: 1 }; }
    async loadCollection(collection) {
        const documents = new Map();
        if (collection !== "images") {
            let rows;
            if (collection === "users") {
                rows = await this.binding.prepare("SELECT id AS record_id, payload, version FROM sidequest_users").all();
            } else if (collection === "requests") {
                rows = await this.binding.prepare("SELECT id AS record_id, payload, version FROM sidequest_quests").all();
            } else {
                rows = await this.binding.prepare("SELECT record_id, payload, version FROM sidequest_records WHERE collection = ?").bind(collection).all();
            }
            for (const row of rows.results ?? []) {
                const document = parseEjson(row.payload);
                documents.set(row.record_id, {
                    document,
                    originalDocument: clone(document),
                    version: row.version ?? 0,
                    originalVersion: row.version ?? 0,
                    originalKey: row.record_id,
                    originalChunks: [],
                    originalUniqueKeys: uniqueKeys(collection, document),
                    storage: "relational",
                    deleted: false,
                });
            }
        }

        const result = await this.binding.prepare(
            "SELECT d.document_id, d.byte_count, d.sha256, d.version, c.part, c.content " +
            "FROM sidequest_migration_documents d LEFT JOIN sidequest_migration_chunks c " +
            "ON c.collection = d.collection AND c.document_id = d.document_id " +
            "WHERE d.collection = ? ORDER BY d.document_id, c.part",
        ).bind(collection).all();
        const grouped = new Map();
        for (const row of result.results ?? []) {
            let entry = grouped.get(row.document_id);
            if (!entry) {
                entry = { byteCount: row.byte_count, sha256: row.sha256, version: row.version ?? 0, chunks: [] };
                grouped.set(row.document_id, entry);
            }
            if (row.content != null) entry.chunks.push(Buffer.from(row.content));
        }
        for (const [key, entry] of grouped) {
            if (documents.has(key)) continue;
            const payload = Buffer.concat(entry.chunks);
            if (payload.length !== entry.byteCount || createHash("sha256").update(payload).digest("hex") !== entry.sha256) {
                throw new Error("A D1 quest record failed its integrity check.");
            }
            const document = parseEjson(payload.toString("utf8"));
            documents.set(key, {
                document,
                originalDocument: clone(document),
                version: entry.version,
                originalVersion: entry.version,
                originalKey: key,
                originalChunks: entry.chunks,
                originalUniqueKeys: uniqueKeys(collection, document),
                storage: "legacy",
                deleted: false,
            });
        }

        if (collection === "requests" && documents.size) {
            const live = await this.binding.prepare(
                "SELECT quest_id, helper_id, lat, lng, accuracy, heading, speed, updated_at FROM sidequest_live_locations",
            ).all();
            const locations = new Map((live.results ?? []).map(row => [row.quest_id, row]));
            for (const [key, entry] of documents) {
                const request = entry.document;
                const location = locations.get(key);
                if (location && request.status === "in_progress" && request.locationSharingEnabled === true) {
                    request.helperLocation = {
                        lat: Number(location.lat), lng: Number(location.lng),
                        accuracy: location.accuracy == null ? null : Number(location.accuracy),
                        heading: location.heading == null ? null : Number(location.heading),
                        speed: location.speed == null ? null : Number(location.speed),
                        updatedAt: new Date(Number(location.updated_at)),
                    };
                }
            }
        }
        return documents;
    }
    async records(collection, session) {
        if (!session?.active) return [...(await this.loadCollection(collection)).values()];
        if (!session.collections.has(collection)) session.collections.set(collection, await this.loadCollection(collection));
        return [...session.collections.get(collection).values()];
    }
    async stageInsert(collection, document, session) {
        const key = documentKey(document._id);
        const records = await this.records(collection, session);
        if (records.some(entry => !entry.deleted && entry.originalKey === key)) throw duplicateKey(new Error("PRIMARY KEY constraint failed"));
        this.assertUnique(collection, document, session);
        session.collections.get(collection).set(key, {
            document: clone(document), originalDocument: null, version: 0, originalVersion: null, originalKey: key,
            originalChunks: [], originalUniqueKeys: [], storage: "relational", deleted: false,
        });
        return { acknowledged: true, insertedId: document._id };
    }
    async stageUpdate(collection, entry, document, session) {
        this.assertUnique(collection, document, session, entry);
        const state = session.collections.get(collection);
        const key = documentKey(document._id);
        state.delete(entry.originalKey);
        state.set(key, {
            document: clone(document),
            originalDocument: entry.originalDocument ?? clone(entry.document),
            version: entry.version,
            originalVersion: entry.originalVersion,
            originalKey: entry.originalKey,
            originalChunks: entry.originalChunks ?? [],
            originalUniqueKeys: entry.originalUniqueKeys ?? [],
            storage: entry.storage ?? "relational",
            deleted: false,
        });
    }
    async stageDelete(collection, entry, session) {
        session.collections.get(collection).set(entry.originalKey, { ...entry, deleted: true });
    }
    assertUnique(collection, document, session, ignored) {
        const state = session.collections.get(collection);
        for (const candidate of uniqueKeys(collection, document)) {
            for (const entry of state.values()) {
                if (entry.deleted || entry === ignored) continue;
                if (uniqueKeys(collection, entry.document).some(existing => existing.name === candidate.name && existing.key === candidate.key)) {
                    throw duplicateKey(new Error("UNIQUE constraint failed"));
                }
            }
        }
    }
    async atomic(callback) {
        const maxConflictRetries = 10;
        for (let attempt = 0; ; attempt++) {
            const session = new D1Session(this);
            try { return await session.withTransaction(() => callback(session)); }
            catch (error) {
                if (isConcurrentWriteConflict(error) && attempt < maxConflictRetries) {
                    const backoff = Math.min(10 * (2 ** attempt), 80) + Math.floor(Math.random() * 20);
                    await new Promise(resolve => setTimeout(resolve, backoff));
                    continue;
                }
                throw duplicateKey(error);
            }
        }
    }
    async commit(session) {
        const statements = [];
        const changedCollections = new Set();
        let changedRecords = 0;
        const appendConflictGuard = () => statements.push(this.binding.prepare(
            // Successful CAS updates add no guard row. A stale write attempts to
            // insert 0 and fails the CHECK constraint, rolling back the batch.
            "INSERT INTO sidequest_write_guards (ok) SELECT 0 WHERE changes() = 0",
        ));
        for (const [collection, records] of session.collections) for (const entry of records.values()) {
            const oldKey = entry.originalKey;
            const oldVersion = entry.originalVersion;
            if (oldVersion == null && entry.deleted) continue;
            const statementStart = statements.length;

            // Keep oversized uploaded images chunked. All normal API records now
            // use a single relational row per record.
            if (collection === "images") {
                const id = documentKey(entry.document._id);
                const encoded = entry.deleted ? null : Buffer.from(ejson(entry.document), "utf8");
                const digest = encoded ? createHash("sha256").update(encoded).digest("hex") : null;
                const nextChunks = encoded
                    ? Array.from({ length: Math.ceil(encoded.length / CHUNK_BYTES) }, (_, part) => encoded.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES))
                    : [];
                if (oldVersion != null && !entry.deleted && entry.storage === "legacy" && id === oldKey) {
                    statements.push(this.binding.prepare(
                        "UPDATE sidequest_migration_documents SET version = ?, byte_count = ?, sha256 = ? WHERE collection = ? AND document_id = ? AND version = ?",
                    ).bind(oldVersion + 1, encoded.length, digest, collection, oldKey, oldVersion));
                    appendConflictGuard();
                    const oldChunks = entry.originalChunks ?? [];
                    const sharedChunkCount = Math.min(oldChunks.length, nextChunks.length);
                    for (let part = 0; part < sharedChunkCount; part++) if (Buffer.compare(oldChunks[part], nextChunks[part]) !== 0) {
                        statements.push(this.binding.prepare("UPDATE sidequest_migration_chunks SET content = ? WHERE collection = ? AND document_id = ? AND part = ?")
                            .bind(nextChunks[part], collection, id, part));
                    }
                    if (oldChunks.length > nextChunks.length) statements.push(this.binding.prepare(
                        "DELETE FROM sidequest_migration_chunks WHERE collection = ? AND document_id = ? AND part >= ?",
                    ).bind(collection, id, nextChunks.length));
                    for (let part = oldChunks.length; part < nextChunks.length; part++) statements.push(this.binding.prepare(
                        "INSERT INTO sidequest_migration_chunks (collection, document_id, part, content) VALUES (?, ?, ?, ?)",
                    ).bind(collection, id, part, nextChunks[part]));
                    if (statements.length > statementStart) {
                        changedCollections.add(collection);
                        changedRecords++;
                    }
                    continue;
                }
                if (oldVersion != null) {
                    statements.push(this.binding.prepare("DELETE FROM sidequest_migration_chunks WHERE collection = ? AND document_id = ?").bind(collection, oldKey));
                    statements.push(this.binding.prepare("DELETE FROM sidequest_unique_keys WHERE collection = ? AND document_id = ?").bind(collection, oldKey));
                    statements.push(this.binding.prepare("DELETE FROM sidequest_migration_documents WHERE collection = ? AND document_id = ? AND version = ?").bind(collection, oldKey, oldVersion));
                    appendConflictGuard();
                }
                if (!entry.deleted) {
                    statements.push(this.binding.prepare("INSERT INTO sidequest_migration_documents (collection, document_id, version, byte_count, sha256) VALUES (?, ?, ?, ?, ?)")
                        .bind(collection, id, oldVersion == null ? 0 : oldVersion + 1, encoded.length, digest));
                    for (let part = 0; part < nextChunks.length; part++) statements.push(this.binding.prepare(
                        "INSERT INTO sidequest_migration_chunks (collection, document_id, part, content) VALUES (?, ?, ?, ?)",
                    ).bind(collection, id, part, nextChunks[part]));
                }
                if (statements.length > statementStart) {
                    changedCollections.add(collection);
                    changedRecords++;
                }
                continue;
            }

            const row = relationalRow(collection, entry.document);
            if (oldVersion != null && entry.storage === "relational") {
                if (entry.deleted) {
                    statements.push(relationalDelete(this.binding, row, oldVersion));
                    appendConflictGuard();
                } else {
                    const previousRow = relationalRow(collection, entry.originalDocument ?? entry.document);
                    const update = relationalUpdate(this.binding, row, previousRow, oldVersion);
                    if (!update) continue;
                    statements.push(update);
                    appendConflictGuard();
                }
            } else {
                if (oldVersion != null) {
                    statements.push(this.binding.prepare("DELETE FROM sidequest_migration_chunks WHERE collection = ? AND document_id = ?").bind(collection, oldKey));
                    statements.push(this.binding.prepare("DELETE FROM sidequest_unique_keys WHERE collection = ? AND document_id = ?").bind(collection, oldKey));
                    statements.push(this.binding.prepare("DELETE FROM sidequest_migration_documents WHERE collection = ? AND document_id = ? AND version = ?").bind(collection, oldKey, oldVersion));
                    appendConflictGuard();
                }
                if (!entry.deleted) {
                    statements.push(relationalInsert(this.binding, row, oldVersion == null ? 0 : oldVersion + 1));
                    if (collection === "requests" && entry.document.status === "in_progress" && entry.document.locationSharingEnabled === true
                        && entry.document.category === "Delivery" && entry.document.helperLocation) {
                        const location = entry.document.helperLocation;
                        const updatedAt = epoch(location.updatedAt);
                        if (Number.isFinite(Number(location.lat)) && Number(location.lat) >= -90 && Number(location.lat) <= 90
                            && Number.isFinite(Number(location.lng)) && Number(location.lng) >= -180 && Number(location.lng) <= 180
                            && updatedAt != null && Date.now() - updatedAt >= 0 && Date.now() - updatedAt < 10 * 60 * 1000) {
                            statements.push(this.binding.prepare(
                                "INSERT OR IGNORE INTO sidequest_live_locations (quest_id, helper_id, lat, lng, accuracy, heading, speed, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
                            ).bind(row.id, String(entry.document.helperId ?? ""), Number(location.lat), Number(location.lng), location.accuracy ?? null,
                                location.heading ?? null, location.speed ?? null, updatedAt));
                        }
                    }
                }
            }
            if (collection === "requests" && (entry.deleted || entry.document.status !== "in_progress" || entry.document.locationSharingEnabled !== true)) {
                statements.push(this.binding.prepare("DELETE FROM sidequest_live_locations WHERE quest_id = ?").bind(row.id));
            }
            if (statements.length > statementStart) {
                changedCollections.add(collection);
                changedRecords++;
            }
        }
        if (statements.length) {
            const results = await this.binding.batch(statements);
            const rowsWritten = (results ?? []).reduce((sum, result) => sum + Number(result?.meta?.rows_written ?? result?.meta?.changes ?? 0), 0);
            logDatabaseWrite({ rowsWritten, statements: statements.length, collections: [...changedCollections], records: changedRecords });
        }
    }
    async getLiveLocation(questId) {
        const row = await this.binding.prepare("SELECT * FROM sidequest_live_locations WHERE quest_id = ?").bind(questId).first();
        if (!row) return null;
        return {
            questId: row.quest_id, helperId: row.helper_id,
            lat: Number(row.lat), lng: Number(row.lng),
            accuracy: row.accuracy == null ? null : Number(row.accuracy),
            heading: row.heading == null ? null : Number(row.heading),
            speed: row.speed == null ? null : Number(row.speed),
            updatedAt: Number(row.updated_at), version: Number(row.version ?? 0),
        };
    }
    async storeLiveLocation(location, expectedVersion = null) {
        const insert = this.binding.prepare(
            "INSERT INTO sidequest_live_locations (quest_id, helper_id, lat, lng, accuracy, heading, speed, updated_at, version) " +
            "SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1 WHERE EXISTS (SELECT 1 FROM sidequest_quests q WHERE q.id = ? AND q.status = 'in_progress' AND q.location_sharing_enabled = 1 AND q.helper_id = ? AND json_extract(q.payload, '$.category') = 'Delivery') " +
            "ON CONFLICT(quest_id) DO UPDATE SET helper_id = excluded.helper_id, lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy, heading = excluded.heading, speed = excluded.speed, updated_at = excluded.updated_at, version = sidequest_live_locations.version + 1 " +
            "WHERE sidequest_live_locations.version = ? AND EXISTS (SELECT 1 FROM sidequest_quests q WHERE q.id = ? AND q.status = 'in_progress' AND q.location_sharing_enabled = 1 AND q.helper_id = ? AND json_extract(q.payload, '$.category') = 'Delivery')",
        ).bind(location.questId, location.helperId, location.lat, location.lng, location.accuracy, location.heading, location.speed,
            location.updatedAt, location.questId, location.helperId, expectedVersion ?? -1, location.questId, location.helperId);
        const results = await this.binding.batch([insert]);
        const result = results?.[0];
        const rowsWritten = Number(result?.meta?.rows_written ?? result?.meta?.changes ?? 0);
        logDatabaseWrite({ rowsWritten, statements: 1, collections: ["live_locations"], records: rowsWritten ? 1 : 0 });
        return rowsWritten > 0;
    }
    async deleteLiveLocation(questId) {
        const result = await this.binding.prepare("DELETE FROM sidequest_live_locations WHERE quest_id = ?").bind(questId).run();
        const rowsWritten = Number(result?.meta?.rows_written ?? result?.meta?.changes ?? 0);
        logDatabaseWrite({ rowsWritten, statements: 1, collections: ["live_locations"], records: rowsWritten });
        return rowsWritten;
    }
    async cleanupLiveLocations(updatedBefore) {
        const result = await this.binding.prepare("DELETE FROM sidequest_live_locations WHERE updated_at < ?").bind(updatedBefore).run();
        const rowsWritten = Number(result?.meta?.rows_written ?? result?.meta?.changes ?? 0);
        logDatabaseWrite({ rowsWritten, statements: 1, collections: ["live_locations"], records: rowsWritten });
        return rowsWritten;
    }
    async migrateLegacyBatch(limit = 10) {
        const legacyCount = await this.binding.prepare(
            "SELECT COUNT(*) AS remaining FROM sidequest_migration_documents WHERE collection != 'images'",
        ).first();
        let remaining = Number(legacyCount?.remaining ?? 0);
        if (!remaining) return 0;
        const collections = ["users", "requests", "messages", "notifications", "feedback", "questReviews", "reviewReports", "disputes", "userReports", "adminAudit", "questModerationCases", "imageStorage", "recentUserSearches", "recommendationImpressions"];
        let migrated = 0;
        for (const collection of collections) {
            if (migrated >= limit) break;
            const records = await this.loadCollection(collection);
            const legacy = [...records].filter(([, entry]) => entry.storage === "legacy").slice(0, limit - migrated);
            if (!legacy.length) continue;
            const session = new D1Session(this);
            session.collections.set(collection, new Map(legacy));
            await session.withTransaction(async () => {});
            migrated += legacy.length;
        }
        return migrated;
    }
}

class D1DocumentClient {
    constructor(binding) { this.database = new D1Database(binding); }
    db() { return this.database; }
    async connect() { return this; }
    async close() {}
    startSession() { return new D1Session(this.database); }
    async migrateLegacyBatch(limit) { return this.database.migrateLegacyBatch(limit); }
    async withSession(callback) {
        const session = this.startSession();
        try { return await callback(session); }
        finally { await session.endSession(); }
    }
}

module.exports = { D1DocumentClient, documentKey, matches, uniqueKeys };
