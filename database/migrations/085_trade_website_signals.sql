BEGIN;

-- 085: trade and website signals (2026-12-09). Additive only; every table is append-only.
--   trade_market_stats        UN Comtrade yearly imports of an HS code by a market, from China and from the
--                             world; one row per fetched figure (a re-fetch appends, the newest row counts)
--   company_import_signals    one row per import-record check of a company (ImportYeti, US companies):
--                             shipments, last shipment, suppliers, HS codes, whether they match the category
--   company_website_signals   one row per website-activity check of a company: last update seen, pages and
--                             product pages updated in 90 days, copyright year, hiring for buying roles
-- These are public facts about a company, so every owner who can see the company sees the latest result;
-- merchant_id records who ran the check (NULL = SIM) and is the owner counted for daily limits.

CREATE TABLE IF NOT EXISTS leadgen.trade_market_stats(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL DEFAULT 'UN_COMTRADE' CHECK(source IN('UN_COMTRADE')),
  hs_code text NOT NULL CHECK(hs_code ~ '^\d{4}(\d{2})?$'),
  reporter_code integer NOT NULL CHECK(reporter_code>0),
  reporter_iso text NOT NULL CHECK(reporter_iso ~ '^[A-Z]{2}$'),
  partner_code integer NOT NULL CHECK(partner_code>=0),
  period integer NOT NULL CHECK(period BETWEEN 1990 AND 2100),
  trade_value_usd numeric(18,2) CHECK(trade_value_usd IS NULL OR trade_value_usd>=0),
  net_weight_kg numeric(18,2) CHECK(net_weight_kg IS NULL OR net_weight_kg>=0),
  fetched_by text NOT NULL CHECK(char_length(fetched_by) BETWEEN 1 AND 320),
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trade_market_stats_lookup ON leadgen.trade_market_stats(hs_code,reporter_code,partner_code,period,fetched_at DESC);

CREATE TABLE IF NOT EXISTS leadgen.company_import_signals(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES leadgen.companies(id) ON DELETE RESTRICT,
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  source text NOT NULL DEFAULT 'IMPORTYETI' CHECK(source IN('IMPORTYETI')),
  status text NOT NULL CHECK(status IN('MATCHED','NOT_FOUND','AMBIGUOUS','FAILED')),
  provider_ref text CHECK(provider_ref IS NULL OR char_length(provider_ref)<=300),
  matched_name text CHECK(matched_name IS NULL OR char_length(matched_name)<=300),
  matched_website text CHECK(matched_website IS NULL OR char_length(matched_website)<=300),
  shipments_total integer CHECK(shipments_total IS NULL OR shipments_total>=0),
  shipments_12m integer CHECK(shipments_12m IS NULL OR shipments_12m>=0),
  first_shipment_on date,
  last_shipment_on date,
  china_shipments integer CHECK(china_shipments IS NULL OR china_shipments>=0),
  top_suppliers jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(top_suppliers)='array'),
  hs_codes text[] NOT NULL DEFAULT '{}',
  category_hs text[] NOT NULL DEFAULT '{}',
  category_match boolean,
  credits_used integer NOT NULL DEFAULT 0 CHECK(credits_used>=0),
  key_source text CHECK(key_source IS NULL OR key_source IN('SIM','MERCHANT','ENV')),
  error_code text CHECK(error_code IS NULL OR char_length(error_code)<=80),
  checked_by text NOT NULL CHECK(char_length(checked_by) BETWEEN 1 AND 320),
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_import_signals_company ON leadgen.company_import_signals(company_id,checked_at DESC);
CREATE INDEX IF NOT EXISTS company_import_signals_owner_day ON leadgen.company_import_signals(merchant_id,checked_at);

CREATE TABLE IF NOT EXISTS leadgen.company_website_signals(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES leadgen.companies(id) ON DELETE RESTRICT,
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  url text NOT NULL CHECK(char_length(url) BETWEEN 8 AND 2000),
  activity_level text NOT NULL CHECK(activity_level IN('ACTIVE','RECENT','QUIET','DORMANT','UNKNOWN','UNREACHABLE')),
  http_status integer,
  last_modified timestamptz,
  sitemap_url text CHECK(sitemap_url IS NULL OR char_length(sitemap_url)<=2000),
  sitemap_latest timestamptz,
  pages_updated_90d integer CHECK(pages_updated_90d IS NULL OR pages_updated_90d>=0),
  product_pages_updated_90d integer CHECK(product_pages_updated_90d IS NULL OR product_pages_updated_90d>=0),
  copyright_year integer CHECK(copyright_year IS NULL OR copyright_year BETWEEN 1990 AND 2100),
  hiring boolean NOT NULL DEFAULT false,
  hiring_url text CHECK(hiring_url IS NULL OR char_length(hiring_url)<=2000),
  hiring_text text CHECK(hiring_text IS NULL OR char_length(hiring_text)<=300),
  reasons text[] NOT NULL DEFAULT '{}',
  requests_made integer NOT NULL DEFAULT 0 CHECK(requests_made BETWEEN 0 AND 20),
  rule_version text NOT NULL CHECK(char_length(rule_version) BETWEEN 1 AND 40),
  checked_by text NOT NULL CHECK(char_length(checked_by) BETWEEN 1 AND 320),
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_website_signals_company ON leadgen.company_website_signals(company_id,checked_at DESC);
CREATE INDEX IF NOT EXISTS company_website_signals_owner_day ON leadgen.company_website_signals(merchant_id,checked_at);

CREATE OR REPLACE FUNCTION leadgen.guard_085_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'HISTORY_APPEND_ONLY: % history cannot be changed or deleted',TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS trade_market_stats_history_guard ON leadgen.trade_market_stats;
CREATE TRIGGER trade_market_stats_history_guard BEFORE UPDATE OR DELETE ON leadgen.trade_market_stats
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_085_history();
DROP TRIGGER IF EXISTS company_import_signals_history_guard ON leadgen.company_import_signals;
CREATE TRIGGER company_import_signals_history_guard BEFORE UPDATE OR DELETE ON leadgen.company_import_signals
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_085_history();
DROP TRIGGER IF EXISTS company_website_signals_history_guard ON leadgen.company_website_signals;
CREATE TRIGGER company_website_signals_history_guard BEFORE UPDATE OR DELETE ON leadgen.company_website_signals
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_085_history();

COMMIT;
