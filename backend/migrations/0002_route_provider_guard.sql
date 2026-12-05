-- The public FOSSGIS routing service asks clients to stay at or below one
-- request per second. A single D1 row coordinates that limit across Workers.
CREATE TABLE IF NOT EXISTS sidequest_route_provider_guard (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_allowed_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO sidequest_route_provider_guard (id, next_allowed_at)
VALUES (1, 0);
