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

CREATE INDEX IF NOT EXISTS sidequest_documents_by_collection
    ON sidequest_migration_documents(collection, document_id);

CREATE INDEX IF NOT EXISTS sidequest_chunks_by_document
    ON sidequest_migration_chunks(collection, document_id, part);
