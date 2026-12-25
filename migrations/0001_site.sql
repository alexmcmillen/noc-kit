-- Used by the live site (SQLite) and the archive (Cloudflare D1).
CREATE TABLE IF NOT EXISTS scores (
  handle TEXT PRIMARY KEY,
  points INTEGER NOT NULL,
  solved INTEGER NOT NULL,
  ids    TEXT NOT NULL,
  ts     TEXT NOT NULL,
  -- Hash of a random string in the player's browser. Only that browser can raise the score.
  owner  TEXT
);
CREATE TABLE IF NOT EXISTS spent (
  id         TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  since          TEXT NOT NULL,
  downloads      INTEGER NOT NULL DEFAULT 0,
  download_bytes INTEGER NOT NULL DEFAULT 0,
  hunt_queries   INTEGER NOT NULL DEFAULT 0,
  hunt_bytes     INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO usage (id, since) VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
