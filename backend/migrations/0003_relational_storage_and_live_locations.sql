-- Core SideQuest entities have relational columns for common filters, uniqueness,
-- and joins. The JSON payload retains compatibility with the existing model while
-- the remaining API moves off the document-store interface incrementally.
CREATE TABLE IF NOT EXISTS sidequest_users (
    id TEXT PRIMARY KEY,
    kerb TEXT,
    identity_provider TEXT,
    external_identity_id TEXT,
    email TEXT,
    username TEXT,
    display_name TEXT,
    created_at INTEGER,
    last_active_at INTEGER,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS sidequest_users_kerb_unique
    ON sidequest_users(kerb) WHERE kerb IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sidequest_users_external_identity_unique
    ON sidequest_users(identity_provider, external_identity_id)
    WHERE external_identity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS sidequest_quests (
    id TEXT PRIMARY KEY,
    status TEXT,
    requester_id TEXT,
    requester TEXT,
    helper_id TEXT,
    helper TEXT,
    created_at INTEGER,
    expires_at INTEGER,
    reward_cents INTEGER,
    idempotency_key TEXT,
    location_sharing_enabled INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS sidequest_quests_by_status_created
    ON sidequest_quests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS sidequest_quests_by_requester
    ON sidequest_quests(requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sidequest_quests_by_helper_status
    ON sidequest_quests(helper_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS sidequest_quests_idempotency_by_kerb
    ON sidequest_quests(requester, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sidequest_quests_idempotency_by_user
    ON sidequest_quests(requester_id, idempotency_key)
    WHERE requester_id IS NOT NULL AND idempotency_key IS NOT NULL;

-- Smaller entities keep one row per record instead of document/chunk/index rows.
CREATE TABLE IF NOT EXISTS sidequest_records (
    collection TEXT NOT NULL,
    record_id TEXT NOT NULL,
    unique_one TEXT,
    unique_two TEXT,
    created_at INTEGER,
    expires_at INTEGER,
    owner_id TEXT,
    request_id TEXT,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (collection, record_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS sidequest_records_unique_one
    ON sidequest_records(collection, unique_one) WHERE unique_one IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sidequest_records_unique_two
    ON sidequest_records(collection, unique_two) WHERE unique_two IS NOT NULL;
CREATE INDEX IF NOT EXISTS sidequest_records_by_collection_created
    ON sidequest_records(collection, created_at DESC);
CREATE INDEX IF NOT EXISTS sidequest_records_by_collection_expiry
    ON sidequest_records(collection, expires_at);

-- GPS is short-lived delivery state and is never stored in a user or quest row.
CREATE TABLE IF NOT EXISTS sidequest_live_locations (
    quest_id TEXT PRIMARY KEY,
    helper_id TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy REAL,
    heading REAL,
    speed REAL,
    updated_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sidequest_live_locations_by_helper
    ON sidequest_live_locations(helper_id, updated_at DESC);
