-- QuantEdge schema. PostgreSQL 16+. Run as a superuser or a role with CREATEROLE.
-- Rules the design enforces:
--   1. A fact is never overwritten. Corrections are new revisions, so a backtest can ask what was known on a date.
--   2. One security is one instrument, however many exchanges list it. ISIN is unique.
--   3. Every number carries its source. Missing data stays missing.
--   4. A user's rows are protected by the database itself (row-level security), not only by the API.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE SCHEMA ref; CREATE SCHEMA market; CREATE SCHEMA research; CREATE SCHEMA pf; CREATE SCHEMA quant; CREATE SCHEMA content;

CREATE TYPE ref.asset_class AS ENUM ('equity','fund','index','commodity','fx','bond','crypto','cash');
CREATE TYPE ref.listing_status AS ENUM ('active','suspended','delisted');

-- ============ ref: who and what ============
CREATE TABLE ref.source (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  licence text NOT NULL,                       -- terms the data is held under
  may_redistribute boolean NOT NULL DEFAULT false,
  delay_minutes int NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0),
  priority smallint NOT NULL DEFAULT 100       -- lower wins when sources disagree
);
CREATE TABLE ref.currency (code char(3) PRIMARY KEY, name text NOT NULL);
CREATE TABLE ref.exchange (
  code text PRIMARY KEY, name text NOT NULL, country char(2) NOT NULL,
  timezone text NOT NULL, currency char(3) NOT NULL REFERENCES ref.currency);
CREATE TABLE ref.trading_holiday (exchange text REFERENCES ref.exchange, day date, name text NOT NULL, PRIMARY KEY (exchange, day));
CREATE TABLE ref.sector (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL UNIQUE,
  parent_id smallint REFERENCES ref.sector);
CREATE TABLE ref.company (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, legal_name text NOT NULL,
  country char(2) NOT NULL DEFAULT 'IN', lei char(20) UNIQUE, website text);
CREATE TABLE ref.instrument (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_class ref.asset_class NOT NULL,
  code text NOT NULL UNIQUE CHECK (code = upper(code)),      -- stable house code
  name text NOT NULL,
  isin char(12) UNIQUE CHECK (isin ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'),
  company_id bigint REFERENCES ref.company,
  currency char(3) NOT NULL REFERENCES ref.currency,         -- currency the price is quoted in
  size_band text CHECK (size_band IN ('large','mid','small')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (asset_class <> 'equity' OR company_id IS NOT NULL));
CREATE INDEX instrument_name_trgm ON ref.instrument USING gin ((code || ' ' || name) gin_trgm_ops);
CREATE INDEX ON ref.instrument (asset_class);
CREATE INDEX ON ref.instrument (company_id);
CREATE TABLE ref.fx_pair (instrument_id bigint PRIMARY KEY REFERENCES ref.instrument ON DELETE CASCADE,
  base char(3) NOT NULL REFERENCES ref.currency, quote char(3) NOT NULL REFERENCES ref.currency,
  UNIQUE (base, quote), CHECK (base <> quote));
CREATE TABLE ref.commodity (instrument_id bigint PRIMARY KEY REFERENCES ref.instrument ON DELETE CASCADE,
  family text NOT NULL CHECK (family IN ('energy','precious','industrial','agriculture')),
  unit text NOT NULL, venue text, carry_cost_pct numeric(6,3) NOT NULL DEFAULT 0);  -- yearly roll, storage and fees
CREATE TABLE ref.bond (instrument_id bigint PRIMARY KEY REFERENCES ref.instrument ON DELETE CASCADE,
  issuer text NOT NULL, coupon_pct numeric(7,4), maturity date, rating text);
CREATE TABLE ref.fund (instrument_id bigint PRIMARY KEY REFERENCES ref.instrument ON DELETE CASCADE,
  tracks_id bigint REFERENCES ref.instrument, expense_ratio_pct numeric(6,3));
-- Symbols change and get reused, so a listing has a period and may not overlap another on the same exchange.
CREATE TABLE ref.listing (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instrument_id bigint NOT NULL REFERENCES ref.instrument, exchange text NOT NULL REFERENCES ref.exchange,
  symbol text NOT NULL, status ref.listing_status NOT NULL DEFAULT 'active',
  valid daterange NOT NULL DEFAULT daterange('1900-01-01', NULL),
  EXCLUDE USING gist (exchange WITH =, symbol WITH =, valid WITH &&));
CREATE INDEX ON ref.listing (instrument_id);
CREATE TABLE ref.company_sector (company_id bigint REFERENCES ref.company, sector_id smallint NOT NULL REFERENCES ref.sector,
  valid daterange NOT NULL DEFAULT daterange('1900-01-01', NULL),
  EXCLUDE USING gist (company_id WITH =, valid WITH &&));
CREATE TABLE ref.alias (alias text PRIMARY KEY CHECK (alias = lower(alias)), instrument_id bigint REFERENCES ref.instrument ON DELETE CASCADE,
  sector_id smallint REFERENCES ref.sector, CHECK (num_nonnulls(instrument_id, sector_id) = 1));   -- links headlines to things
-- Loophole 1: listed is not the same as investable.
CREATE TABLE ref.eligibility (instrument_id bigint REFERENCES ref.instrument ON DELETE CASCADE, as_of date,
  eligible boolean NOT NULL, reason text, PRIMARY KEY (instrument_id, as_of), CHECK (eligible OR reason IS NOT NULL));

-- ============ market: prices ============
CREATE TABLE market.price_daily (
  instrument_id bigint NOT NULL REFERENCES ref.instrument, day date NOT NULL,
  source_id smallint NOT NULL REFERENCES ref.source, revision smallint NOT NULL DEFAULT 1 CHECK (revision > 0),
  open numeric(20,6), high numeric(20,6), low numeric(20,6), close numeric(20,6) NOT NULL CHECK (close > 0),
  volume numeric(20,2) CHECK (volume >= 0), turnover numeric(22,2) CHECK (turnover >= 0),
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instrument_id, day, source_id, revision),
  CHECK (high IS NULL OR low IS NULL OR (high >= low AND close BETWEEN low AND high)));
CREATE INDEX price_daily_day_brin ON market.price_daily USING brin (day);
CREATE TABLE market.quote (                                       -- latest value only; overwritten by design
  instrument_id bigint PRIMARY KEY REFERENCES ref.instrument, price numeric(20,6) NOT NULL CHECK (price > 0),
  prev_close numeric(20,6), as_of timestamptz NOT NULL, source_id smallint NOT NULL REFERENCES ref.source);
CREATE TABLE market.index_member (                                -- historical membership prevents survivorship bias
  index_id bigint REFERENCES ref.instrument, instrument_id bigint REFERENCES ref.instrument, weight numeric(9,6),
  valid daterange NOT NULL, EXCLUDE USING gist (index_id WITH =, instrument_id WITH =, valid WITH &&));
CREATE TABLE market.corporate_action (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, instrument_id bigint NOT NULL REFERENCES ref.instrument,
  ex_date date NOT NULL, kind text NOT NULL CHECK (kind IN ('split','bonus','dividend','rights','merger','demerger')),
  ratio numeric(18,8) CHECK (ratio > 0),                          -- new shares per old share
  cash_amount numeric(18,6) CHECK (cash_amount >= 0), announced_at timestamptz NOT NULL,
  source_id smallint NOT NULL REFERENCES ref.source, UNIQUE (instrument_id, ex_date, kind),
  CHECK (kind NOT IN ('split','bonus') OR ratio IS NOT NULL), CHECK (kind <> 'dividend' OR cash_amount IS NOT NULL));
CREATE TABLE market.institutional_flow (day date, investor text CHECK (investor IN ('FII','DII')), segment text DEFAULT 'cash',
  net_cr numeric(14,2) NOT NULL, source_id smallint NOT NULL REFERENCES ref.source, PRIMARY KEY (day, investor, segment));
CREATE TABLE market.yield_curve (country char(2), day date, tenor_months smallint CHECK (tenor_months > 0), yield_pct numeric(8,4) NOT NULL,
  source_id smallint NOT NULL REFERENCES ref.source, PRIMARY KEY (country, day, tenor_months));

-- The price series as it was known at a moment. Best source first, newest revision first.
CREATE FUNCTION market.price_asof(p_instrument bigint, p_from date, p_to date, p_known timestamptz DEFAULT now())
RETURNS TABLE (day date, open numeric, high numeric, low numeric, close numeric, volume numeric, source_id smallint) LANGUAGE sql STABLE AS $$
  SELECT DISTINCT ON (p.day) p.day, p.open, p.high, p.low, p.close, p.volume, p.source_id
  FROM market.price_daily p JOIN ref.source s ON s.id = p.source_id
  WHERE p.instrument_id = p_instrument AND p.day BETWEEN p_from AND p_to AND p.loaded_at <= p_known
  ORDER BY p.day, s.priority, p.revision DESC $$;
-- Back-adjusted close. Only actions announced by p_known count.
CREATE FUNCTION market.price_adjusted(p_instrument bigint, p_from date, p_to date, p_known timestamptz DEFAULT now(), p_dividends boolean DEFAULT true)
RETURNS TABLE (day date, close numeric, adjusted numeric) LANGUAGE sql STABLE AS $$
  WITH px AS (SELECT * FROM market.price_asof(p_instrument, p_from - 10, p_to, p_known)),
  act AS (SELECT a.ex_date, CASE WHEN a.kind IN ('split','bonus') THEN 1 / a.ratio
      WHEN a.kind = 'dividend' AND p_dividends THEN 1 - a.cash_amount / NULLIF((SELECT x.close FROM px x WHERE x.day < a.ex_date ORDER BY x.day DESC LIMIT 1), 0) END AS f
    FROM market.corporate_action a WHERE a.instrument_id = p_instrument AND a.announced_at <= p_known AND a.ex_date <= p_to)
  SELECT px.day, px.close, round(px.close * COALESCE((SELECT exp(sum(ln(f))) FROM act WHERE act.ex_date > px.day AND f > 0), 1), 6)
  FROM px WHERE px.day >= p_from ORDER BY px.day $$;

-- ============ research: fundamentals, ESG, macro ============
CREATE TABLE research.statement_item (
  company_id bigint REFERENCES ref.company, period_end date, period_type text CHECK (period_type IN ('annual','quarter')),
  basis text CHECK (basis IN ('consolidated','standalone')), item text, value numeric(24,4) NOT NULL, unit text NOT NULL DEFAULT 'INR',
  filed_at timestamptz NOT NULL, source_id smallint NOT NULL REFERENCES ref.source,
  PRIMARY KEY (company_id, period_end, period_type, basis, item, filed_at));      -- a restatement is a new filed_at
CREATE TABLE research.shareholding (company_id bigint REFERENCES ref.company, period_end date, holder text CHECK (holder IN ('promoter','fii','dii','public')),
  pct numeric(7,4) NOT NULL CHECK (pct BETWEEN 0 AND 100), pledged_pct numeric(7,4), filed_at timestamptz NOT NULL, PRIMARY KEY (company_id, period_end, holder));
CREATE TABLE research.esg_score (                                -- providers sit side by side and are never averaged
  company_id bigint REFERENCES ref.company, provider text, method_version text, as_of date, published_at timestamptz NOT NULL,
  e numeric(5,2) CHECK (e BETWEEN 0 AND 100), s numeric(5,2) CHECK (s BETWEEN 0 AND 100), g numeric(5,2) CHECK (g BETWEEN 0 AND 100),
  carbon_intensity numeric(14,4), coverage_pct numeric(5,2) CHECK (coverage_pct BETWEEN 0 AND 100), source_id smallint NOT NULL REFERENCES ref.source,
  PRIMARY KEY (company_id, provider, method_version, as_of));
CREATE TABLE research.macro_series (code text PRIMARY KEY, name text NOT NULL, country char(2) NOT NULL, unit text NOT NULL, frequency text NOT NULL, source_id smallint NOT NULL REFERENCES ref.source);
CREATE TABLE research.macro_value (code text REFERENCES research.macro_series, period date, released_at timestamptz, value numeric(20,6) NOT NULL,
  PRIMARY KEY (code, period, released_at));                       -- each revision is its own vintage

-- ============ pf: people and portfolios ============
CREATE TABLE pf.app_user (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX ON pf.app_user (lower(email));
CREATE TABLE pf.api_token (token_hash bytea PRIMARY KEY, user_id uuid NOT NULL REFERENCES pf.app_user ON DELETE CASCADE, label text,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, revoked_at timestamptz);
CREATE TABLE pf.risk_profile (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL REFERENCES pf.app_user ON DELETE CASCADE,
  answers jsonb NOT NULL, capacity numeric(5,2) NOT NULL, tolerance numeric(5,2) NOT NULL, horizon numeric(5,2) NOT NULL, required_return numeric(8,5),
  category text NOT NULL CHECK (category IN ('conservative','moderately_conservative','moderate','moderately_aggressive','aggressive')),
  limits jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE pf.portfolio (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES pf.app_user ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80), base_currency char(3) NOT NULL DEFAULT 'INR' REFERENCES ref.currency,
  benchmark_id bigint REFERENCES ref.instrument, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON pf.portfolio (user_id);
CREATE TABLE pf.version (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), portfolio_id uuid NOT NULL REFERENCES pf.portfolio ON DELETE CASCADE,
  number int NOT NULL, cash_weight numeric(9,6) NOT NULL DEFAULT 0 CHECK (cash_weight BETWEEN 0 AND 1), note text, from_run uuid,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (portfolio_id, number));
CREATE TABLE pf.target_weight (version_id uuid REFERENCES pf.version ON DELETE CASCADE, instrument_id bigint REFERENCES ref.instrument,
  weight numeric(9,6) NOT NULL CHECK (weight BETWEEN 0 AND 1), min_weight numeric(9,6) NOT NULL DEFAULT 0 CHECK (min_weight BETWEEN 0 AND 1),
  max_weight numeric(9,6) NOT NULL DEFAULT 1 CHECK (max_weight BETWEEN 0 AND 1), PRIMARY KEY (version_id, instrument_id), CHECK (min_weight <= max_weight));
CREATE INDEX ON pf.target_weight (instrument_id);
CREATE TABLE pf.transaction (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), portfolio_id uuid NOT NULL REFERENCES pf.portfolio ON DELETE CASCADE,
  instrument_id bigint REFERENCES ref.instrument, traded_at timestamptz NOT NULL,
  kind text NOT NULL CHECK (kind IN ('buy','sell','dividend','deposit','withdrawal','fee')),
  quantity numeric(24,8) CHECK (quantity > 0), price numeric(20,6) CHECK (price >= 0), currency char(3) NOT NULL REFERENCES ref.currency,
  fx_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK (fx_to_base > 0), amount_base numeric(22,4) NOT NULL CHECK (amount_base >= 0), fees_base numeric(18,4) NOT NULL DEFAULT 0 CHECK (fees_base >= 0),
  idempotency_key text, UNIQUE (portfolio_id, idempotency_key),
  CHECK (kind NOT IN ('buy','sell') OR (instrument_id IS NOT NULL AND quantity IS NOT NULL AND price IS NOT NULL)));
CREATE INDEX ON pf.transaction (portfolio_id, traded_at);
CREATE TABLE pf.investor_view (                                   -- dated log, so views can be scored later
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, portfolio_id uuid NOT NULL REFERENCES pf.portfolio ON DELETE CASCADE,
  long_id bigint NOT NULL REFERENCES ref.instrument, short_id bigint REFERENCES ref.instrument, expected_return numeric(8,5) NOT NULL,
  confidence numeric(4,3) NOT NULL CHECK (confidence > 0 AND confidence < 1), horizon_months smallint NOT NULL DEFAULT 12,
  created_at timestamptz NOT NULL DEFAULT now(), withdrawn_at timestamptz, CHECK (long_id <> short_id));

-- Weights plus cash must make 100%, checked when the transaction commits. Saved versions cannot be edited.
CREATE FUNCTION pf.check_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v uuid := CASE WHEN TG_TABLE_NAME = 'version' THEN (to_jsonb(NEW) ->> 'id')::uuid ELSE (to_jsonb(NEW) ->> 'version_id')::uuid END; t numeric;
BEGIN
  SELECT x.cash_weight + COALESCE((SELECT sum(weight) FROM pf.target_weight WHERE version_id = v), 0) INTO t FROM pf.version x WHERE x.id = v;
  IF t IS NOT NULL AND abs(t - 1) > 0.0005 THEN RAISE EXCEPTION 'weights and cash add to %, not 1', t USING ERRCODE = 'check_violation'; END IF;
  RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER total_v AFTER INSERT ON pf.version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pf.check_total();
CREATE CONSTRAINT TRIGGER total_w AFTER INSERT ON pf.target_weight DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pf.check_total();
CREATE FUNCTION pf.refuse_edit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'a saved version cannot be edited; save a new one' USING ERRCODE = 'check_violation'; END $$;
CREATE TRIGGER frozen BEFORE UPDATE ON pf.version FOR EACH ROW EXECUTE FUNCTION pf.refuse_edit();
CREATE TRIGGER frozen BEFORE UPDATE ON pf.target_weight FOR EACH ROW EXECUTE FUNCTION pf.refuse_edit();
CREATE VIEW pf.holding WITH (security_invoker = true) AS
  SELECT portfolio_id, instrument_id, sum(CASE kind WHEN 'buy' THEN quantity ELSE -quantity END) AS quantity,
    sum(CASE kind WHEN 'buy' THEN amount_base + fees_base ELSE 0 END) / NULLIF(sum(CASE kind WHEN 'buy' THEN quantity ELSE 0 END), 0) AS average_cost
  FROM pf.transaction WHERE kind IN ('buy','sell') GROUP BY 1, 2 HAVING sum(CASE kind WHEN 'buy' THEN quantity ELSE -quantity END) <> 0;

-- ============ quant: every model run, reproducible ============
CREATE TABLE quant.run (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES pf.app_user ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES pf.version ON DELETE CASCADE, kind text NOT NULL CHECK (kind IN ('optimise','backtest','plan')),
  assumptions jsonb NOT NULL, data_as_of timestamptz NOT NULL DEFAULT now(), code_version text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','infeasible','failed')),
  result jsonb, message text, attempts smallint NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, finished_at timestamptz);
CREATE INDEX run_queue ON quant.run (created_at) WHERE status = 'queued';
CREATE INDEX ON quant.run (user_id, created_at DESC);
CREATE INDEX ON quant.run (version_id);
CREATE TABLE quant.run_weight (run_id uuid REFERENCES quant.run ON DELETE CASCADE, strategy text, instrument_id bigint REFERENCES ref.instrument,
  weight numeric(9,6) NOT NULL, risk_share numeric(9,6), PRIMARY KEY (run_id, strategy, instrument_id));
ALTER TABLE pf.version ADD FOREIGN KEY (from_run) REFERENCES quant.run ON DELETE SET NULL;

-- ============ content: headlines, IPOs, deals ============
CREATE TABLE content.feed (id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, url text NOT NULL UNIQUE CHECK (url LIKE 'https://%'),
  category text NOT NULL, enabled boolean NOT NULL DEFAULT true, poll_seconds int NOT NULL DEFAULT 120 CHECK (poll_seconds >= 60),
  etag text, last_modified text, polled_at timestamptz, last_error text);
CREATE TABLE content.article (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, feed_id smallint REFERENCES content.feed, publisher text NOT NULL,
  category text NOT NULL, title text NOT NULL, summary text, url text NOT NULL UNIQUE CHECK (url ~ '^https?://'),
  published_at timestamptz NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON content.article (published_at DESC);
CREATE INDEX ON content.article (category, published_at DESC);
CREATE INDEX ON content.article USING gin (to_tsvector('english', title || ' ' || COALESCE(summary, '')));
CREATE TABLE content.article_link (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, article_id bigint NOT NULL REFERENCES content.article ON DELETE CASCADE,
  instrument_id bigint REFERENCES ref.instrument, sector_id smallint REFERENCES ref.sector, matched text NOT NULL,
  CHECK (num_nonnulls(instrument_id, sector_id) = 1), UNIQUE NULLS NOT DISTINCT (article_id, instrument_id, sector_id));
CREATE INDEX ON content.article_link (instrument_id);
CREATE FUNCTION content.announce() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_notify('headline', NEW.id::text); RETURN NULL; END $$;
CREATE TRIGGER announce AFTER INSERT ON content.article FOR EACH ROW EXECUTE FUNCTION content.announce();
CREATE TABLE content.ipo (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, issuer text NOT NULL, company_id bigint REFERENCES ref.company, board text NOT NULL CHECK (board IN ('mainboard','sme')),
  stage text NOT NULL CHECK (stage IN ('filed','approved','open','closed','allotted','listed','withdrawn')), size_cr numeric(14,2), offer_for_sale_pct numeric(5,2) CHECK (offer_for_sale_pct BETWEEN 0 AND 100),
  price_low numeric(12,2), price_high numeric(12,2), opens date, closes date, listed_on date, prospectus_url text, CHECK (price_low <= price_high), CHECK (opens <= closes));
CREATE TABLE content.ipo_subscription (ipo_id bigint REFERENCES content.ipo ON DELETE CASCADE, observed_at timestamptz, investor text CHECK (investor IN ('qib','nii','retail','employee')), times numeric(10,3) NOT NULL, PRIMARY KEY (ipo_id, observed_at, investor));
CREATE TABLE content.deal (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, buyer text NOT NULL, target text NOT NULL, target_instrument_id bigint REFERENCES ref.instrument,
  payment text NOT NULL CHECK (payment IN ('cash','shares','mixed')), value_cr numeric(16,2), terms_per_share numeric(14,4), announced_on date NOT NULL);
CREATE TABLE content.deal_event (deal_id bigint REFERENCES content.deal ON DELETE CASCADE, happened_on date, status text CHECK (status IN ('announced','shareholder_vote','regulator_review','closing','completed','terminated')), note text, PRIMARY KEY (deal_id, happened_on, status));

-- ============ access ============
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'qe_app') THEN CREATE ROLE qe_app LOGIN; END IF;                 -- the API; obeys row security
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'qe_worker') THEN CREATE ROLE qe_worker LOGIN BYPASSRLS; END IF;  -- queue and loaders
END $$;
GRANT USAGE ON SCHEMA ref, market, research, pf, quant, content TO qe_app, qe_worker;
GRANT SELECT ON ALL TABLES IN SCHEMA ref, market, research, content TO qe_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON pf.portfolio, pf.transaction, pf.investor_view TO qe_app;
GRANT SELECT, INSERT ON pf.version, pf.target_weight, pf.risk_profile, quant.run TO qe_app;
GRANT SELECT ON pf.holding, quant.run_weight TO qe_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ref, market, research, content, quant TO qe_worker;
GRANT DELETE ON quant.run_weight TO qe_worker;
GRANT SELECT ON pf.version, pf.target_weight, pf.investor_view TO qe_worker;  -- never users or tokens
CREATE FUNCTION pf.me() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
-- The API may look a token up only by its hash; it cannot list users or tokens.
CREATE FUNCTION pf.user_for_token(p_hash bytea) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pf, pg_temp AS $$
  SELECT user_id FROM pf.api_token WHERE token_hash = p_hash AND revoked_at IS NULL AND expires_at > now() $$;
REVOKE ALL ON FUNCTION pf.user_for_token(bytea) FROM PUBLIC; GRANT EXECUTE ON FUNCTION pf.user_for_token(bytea) TO qe_app;
ALTER TABLE pf.portfolio ENABLE ROW LEVEL SECURITY; ALTER TABLE pf.version ENABLE ROW LEVEL SECURITY; ALTER TABLE pf.target_weight ENABLE ROW LEVEL SECURITY;
ALTER TABLE pf.transaction ENABLE ROW LEVEL SECURITY; ALTER TABLE pf.investor_view ENABLE ROW LEVEL SECURITY; ALTER TABLE pf.risk_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE quant.run ENABLE ROW LEVEL SECURITY; ALTER TABLE quant.run_weight ENABLE ROW LEVEL SECURITY;
CREATE POLICY mine ON pf.portfolio USING (user_id = pf.me());
CREATE POLICY mine ON pf.risk_profile USING (user_id = pf.me());
CREATE POLICY mine ON pf.version USING (EXISTS (SELECT FROM pf.portfolio p WHERE p.id = portfolio_id));
CREATE POLICY mine ON pf.target_weight USING (EXISTS (SELECT FROM pf.version v WHERE v.id = version_id));
CREATE POLICY mine ON pf.transaction USING (EXISTS (SELECT FROM pf.portfolio p WHERE p.id = portfolio_id));
CREATE POLICY mine ON pf.investor_view USING (EXISTS (SELECT FROM pf.portfolio p WHERE p.id = portfolio_id));
CREATE POLICY mine ON quant.run USING (user_id = pf.me()) WITH CHECK (user_id = pf.me() AND EXISTS (SELECT FROM pf.version v WHERE v.id = version_id));
CREATE POLICY mine ON quant.run_weight USING (EXISTS (SELECT FROM quant.run r WHERE r.id = run_id));
