-- Market data. Daily returns are packed as base64 int16 (value * scale / 32767), one row per instrument,
-- so opening the site reads about 160 rows instead of 400,000.
CREATE TABLE instrument (
  kind TEXT NOT NULL CHECK (kind IN ('stock','asset','series')),
  code TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  asset_class TEXT,
  sector TEXT,
  meta TEXT NOT NULL CHECK (json_valid(meta)),
  returns TEXT NOT NULL,
  returns_scale REAL NOT NULL,
  local_returns TEXT,
  local_scale REAL,
  source TEXT NOT NULL,
  PRIMARY KEY (kind, code)
) WITHOUT ROWID;

CREATE TABLE market_doc (key TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;

-- The working state of the site: draft portfolio, limits, plan. One row.
CREATE TABLE app_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE portfolio (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  created_at INTEGER NOT NULL
);

-- A saved version is never edited, only added or deleted.
CREATE TABLE portfolio_version (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolio(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (portfolio_id, version_no)
);
CREATE INDEX portfolio_version_recent ON portfolio_version (created_at DESC);

CREATE TABLE target_weight (
  version_id TEXT NOT NULL REFERENCES portfolio_version(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  weight REAL NOT NULL CHECK (weight BETWEEN 0 AND 100),
  min_weight REAL CHECK (min_weight BETWEEN 0 AND 100),
  max_weight REAL CHECK (max_weight BETWEEN 0 AND 100),
  PRIMARY KEY (version_id, code)
) WITHOUT ROWID;

CREATE TABLE feed (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  polled_at INTEGER NOT NULL DEFAULT 0,
  etag TEXT,
  last_modified TEXT,
  last_error TEXT
);

CREATE TABLE article (
  id INTEGER PRIMARY KEY,
  feed_id INTEGER NOT NULL REFERENCES feed(id),
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  codes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(codes)),
  published_at INTEGER NOT NULL
);
CREATE INDEX article_recent ON article (published_at DESC);

CREATE TABLE login_failure (ip_hash TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX login_failure_recent ON login_failure (ip_hash, at);

INSERT INTO feed (name, url, category) VALUES
  ('Mint', 'https://www.livemint.com/rss/markets', 'India'),
  ('Economic Times', 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', 'India'),
  ('BBC Business', 'https://feeds.bbci.co.uk/news/business/rss.xml', 'World'),
  ('Reserve Bank of India', 'https://www.rbi.org.in/pressreleases_rss.xml', 'Policy'),
  ('SEBI', 'https://www.sebi.gov.in/sebirss.xml', 'Policy');
