-- Accounts. Replaces the single shared workspace, which held only the sample portfolio.
DROP TABLE target_weight;
DROP TABLE portfolio_version;
DROP TABLE portfolio;
DROP TABLE app_state;

-- password_hash is SHA-256 of a salt and a key the browser derives from the password
-- with 600,000 rounds of PBKDF2, so the server never sees the password itself.
CREATE TABLE app_user (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(email) BETWEEN 5 AND 200),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  profile TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(profile)),
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Only a hash of each session token is stored, so a copy of this table cannot sign anyone in.
CREATE TABLE user_session (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  device TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX user_session_user ON user_session (user_id);

-- Page settings that are not about one portfolio.
CREATE TABLE user_state (
  user_id TEXT PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  updated_at INTEGER NOT NULL
);

-- doc holds the details, target weights, limits, purchases and analysis settings.
CREATE TABLE portfolio (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 80),
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  rev INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);

-- A saved version is never edited, only added or deleted.
CREATE TABLE portfolio_version (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolio(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (portfolio_id, version_no)
);

CREATE TABLE target_weight (
  version_id TEXT NOT NULL REFERENCES portfolio_version(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  weight REAL NOT NULL CHECK (weight BETWEEN 0 AND 100),
  min_weight REAL CHECK (min_weight BETWEEN 0 AND 100),
  max_weight REAL CHECK (max_weight BETWEEN 0 AND 100),
  PRIMARY KEY (version_id, code)
) WITHOUT ROWID;
