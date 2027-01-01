-- rooms: one row per watch room. The live playback state lives in the Durable Object.
CREATE TABLE IF NOT EXISTS rooms (
  id           TEXT PRIMARY KEY,           -- 10 chars base32
  title        TEXT NOT NULL,
  item_id      TEXT,                       -- "archive:<identifier>" when it came from the catalog
  kind         TEXT NOT NULL,              -- file | hls | youtube
  url          TEXT NOT NULL,              -- resolved playback URL (for youtube: the 11-char id)
  poster       TEXT,
  token_hash   TEXT NOT NULL,              -- sha256(roomToken), hex
  created_by   TEXT NOT NULL DEFAULT 'host',
  created_at   INTEGER NOT NULL,           -- epoch ms
  revoked_at   INTEGER,
  last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_rooms_url  ON rooms(url, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rooms_item ON rooms(item_id, created_at DESC);

-- catalog_cache: every upstream response, with a TTL. See Stage 3.4.
CREATE TABLE IF NOT EXISTS catalog_cache (
  key        TEXT PRIMARY KEY,
  body       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_expiry ON catalog_cache(expires_at);

-- saved_links: the owner's own shortcuts (a pasted URL kept for later).
CREATE TABLE IF NOT EXISTS saved_links (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL,
  url        TEXT NOT NULL,
  poster     TEXT,
  created_at INTEGER NOT NULL
);

-- auth_attempts: the only rate limiting available on the Free plan.
CREATE TABLE IF NOT EXISTS auth_attempts (
  ip           TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0
);

-- watchlist: "قائمتي" — films the user wants to watch later (one shared list behind the access code).
CREATE TABLE IF NOT EXISTS watchlist (
  item_id    TEXT PRIMARY KEY,             -- "archive:<identifier>" or "tmdb:movie/<id>"
  title      TEXT NOT NULL,
  year       INTEGER,
  poster     TEXT,
  kind       TEXT NOT NULL DEFAULT 'movie',
  playable   INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

-- progress: "كمّل مشاهدة" — per-title playback position + finished flag.
CREATE TABLE IF NOT EXISTS progress (
  item_id    TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  year       INTEGER,
  poster     TEXT,
  kind       TEXT NOT NULL DEFAULT 'movie',
  playable   INTEGER NOT NULL DEFAULT 1,
  position   REAL NOT NULL DEFAULT 0,
  duration   REAL NOT NULL DEFAULT 0,
  finished   INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
