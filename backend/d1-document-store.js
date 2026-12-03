const { createHash } = require("node:crypto");
const { EJSON, ObjectId } = require("bson");

const ejson = value => EJSON.stringify(value, { relaxed: false });
const parseEjson = value => EJSON.parse(value, { relaxed: false });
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
        const documents = new Map();
        for (const [key, entry] of grouped) {
            const payload = Buffer.concat(entry.chunks);
            if (payload.length !== entry.byteCount || createHash("sha256").update(payload).digest("hex") !== entry.sha256) {
                throw new Error("A D1 quest record failed its integrity check.");
            }
            const document = parseEjson(payload.toString("utf8"));
            documents.set(key, { document, version: entry.version, originalVersion: entry.version, originalKey: key, deleted: false });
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
        session.collections.get(collection).set(key, { document: clone(document), version: 0, originalVersion: null, originalKey: key, deleted: false });
        return { acknowledged: true, insertedId: document._id };
    }
    async stageUpdate(collection, entry, document, session) {
        this.assertUnique(collection, document, session, entry);
        const state = session.collections.get(collection);
        const key = documentKey(document._id);
        state.delete(entry.originalKey);
        state.set(key, { document: clone(document), version: entry.version, originalVersion: entry.originalVersion, originalKey: entry.originalKey, deleted: false });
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
        const statements = [this.binding.prepare("DELETE FROM sidequest_write_guards")];
        for (const [collection, records] of session.collections) for (const entry of records.values()) {
            const oldKey = entry.originalKey;
            const oldVersion = entry.originalVersion;
            if (oldVersion == null && entry.deleted) continue;
            if (oldVersion != null) {
                statements.push(this.binding.prepare(
                    "DELETE FROM sidequest_migration_chunks WHERE collection = ? AND document_id = ?",
                ).bind(collection, oldKey));
                statements.push(this.binding.prepare(
                    "DELETE FROM sidequest_unique_keys WHERE collection = ? AND document_id = ?",
                ).bind(collection, oldKey));
                statements.push(this.binding.prepare(
                    "DELETE FROM sidequest_migration_documents WHERE collection = ? AND document_id = ? AND version = ?",
                ).bind(collection, oldKey, oldVersion));
                statements.push(this.binding.prepare("INSERT INTO sidequest_write_guards (ok) VALUES (changes())"));
            }
            if (entry.deleted) continue;
            const encoded = Buffer.from(ejson(entry.document), "utf8");
            const id = documentKey(entry.document._id);
            const version = oldVersion == null ? 0 : oldVersion + 1;
            const digest = createHash("sha256").update(encoded).digest("hex");
            statements.push(this.binding.prepare(
                "INSERT INTO sidequest_migration_documents (collection, document_id, version, byte_count, sha256) VALUES (?, ?, ?, ?, ?)",
            ).bind(collection, id, version, encoded.length, digest));
            for (let offset = 0; offset < encoded.length; offset += CHUNK_BYTES) {
                statements.push(this.binding.prepare(
                    "INSERT INTO sidequest_migration_chunks (collection, document_id, part, content) VALUES (?, ?, ?, ?)",
                ).bind(collection, id, offset / CHUNK_BYTES, encoded.subarray(offset, offset + CHUNK_BYTES)));
            }
            for (const key of uniqueKeys(collection, entry.document)) {
                statements.push(this.binding.prepare(
                    "INSERT INTO sidequest_unique_keys (collection, index_name, key, document_id) VALUES (?, ?, ?, ?)",
                ).bind(collection, key.name, key.key, id));
            }
        }
        if (statements.length > 1) await this.binding.batch(statements);
    }
}

class D1DocumentClient {
    constructor(binding) { this.database = new D1Database(binding); }
    db() { return this.database; }
    async connect() { return this; }
    async close() {}
    startSession() { return new D1Session(this.database); }
    async withSession(callback) {
        const session = this.startSession();
        try { return await callback(session); }
        finally { await session.endSession(); }
    }
}

module.exports = { D1DocumentClient, documentKey, matches, uniqueKeys };
