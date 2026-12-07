BEGIN;

-- 083: quotations and proforma invoices, WhatsApp chat numbers, WeCom group notifications (2026-12-07).
-- Additive only. Every owner (SIM = merchant_id NULL, or one merchant) keeps its own rows.
--   crm_seller_profiles            the seller block printed on quotes and PIs (company, bank, default terms)
--   crm_seller_profile_events      every change to it (append-only)
--   crm_quote_counters             running number per owner, document type and year (Q-2026-0001, PI-2026-0001)
--   crm_quotes / crm_quote_lines   a quote or PI; a DRAFT can be edited, an ISSUED one is frozen (seller and buyer
--                                  snapshots, lines, totals). Changing an issued quote makes a new revision;
--                                  a PI can be made from a quote. Quotes are never deleted; drafts are voided.
--   crm_quote_events               every action on a quote (append-only)
--   opportunity_activities.channel_address   the WhatsApp number a chat was opened with (E.164)
--   crm_group_notify_channels      per owner: WeCom group robot webhook (encrypted with MERCHANT_SECRET_KEY,
--                                  only a hint is readable), which events to send, daily digest hour
--   crm_group_notify_channel_events   every settings change, never the webhook itself (append-only)
--   crm_group_notify_sends         one row per message attempt; a SENT row per event key stops repeats

CREATE TABLE IF NOT EXISTS leadgen.crm_seller_profiles(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  owner_key uuid GENERATED ALWAYS AS (coalesce(merchant_id,'00000000-0000-0000-0000-000000000000'::uuid)) STORED UNIQUE,
  company_name text NOT NULL CHECK(char_length(btrim(company_name)) BETWEEN 1 AND 200),
  company_name_local text CHECK(company_name_local IS NULL OR char_length(company_name_local)<=200),
  address text CHECK(address IS NULL OR char_length(address)<=500),
  phone text CHECK(phone IS NULL OR char_length(phone)<=60),
  email text CHECK(email IS NULL OR char_length(email)<=320),
  website text CHECK(website IS NULL OR char_length(website)<=300),
  tax_id text CHECK(tax_id IS NULL OR char_length(tax_id)<=100),
  bank_beneficiary text CHECK(bank_beneficiary IS NULL OR char_length(bank_beneficiary)<=200),
  bank_name text CHECK(bank_name IS NULL OR char_length(bank_name)<=200),
  bank_account text CHECK(bank_account IS NULL OR char_length(bank_account)<=100),
  bank_swift text CHECK(bank_swift IS NULL OR char_length(bank_swift)<=20),
  bank_address text CHECK(bank_address IS NULL OR char_length(bank_address)<=500),
  default_currency char(3) NOT NULL DEFAULT 'USD' CHECK(default_currency ~ '^[A-Z]{3}$'),
  default_incoterm text CHECK(default_incoterm IS NULL OR char_length(default_incoterm)<=20),
  default_port text CHECK(default_port IS NULL OR char_length(default_port)<=100),
  default_payment_terms text CHECK(default_payment_terms IS NULL OR char_length(default_payment_terms)<=500),
  default_validity_days smallint NOT NULL DEFAULT 30 CHECK(default_validity_days BETWEEN 1 AND 365),
  default_deposit_percent numeric(5,2) NOT NULL DEFAULT 30 CHECK(default_deposit_percent BETWEEN 0 AND 100),
  footer_note text CHECK(footer_note IS NULL OR char_length(footer_note)<=1000),
  version integer NOT NULL DEFAULT 1,
  updated_by text NOT NULL CHECK(char_length(updated_by) BETWEEN 1 AND 320),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leadgen.crm_seller_profile_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  snapshot jsonb NOT NULL,
  changed_by text NOT NULL CHECK(char_length(changed_by) BETWEEN 1 AND 320),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crm_seller_profile_events_owner ON leadgen.crm_seller_profile_events(merchant_id,changed_at DESC);

CREATE TABLE IF NOT EXISTS leadgen.crm_quote_counters(
  owner_key uuid NOT NULL,
  doc_type text NOT NULL CHECK(doc_type IN('QUOTE','PI')),
  year smallint NOT NULL CHECK(year BETWEEN 2000 AND 2999),
  last_no integer NOT NULL DEFAULT 0 CHECK(last_no>=0),
  PRIMARY KEY(owner_key,doc_type,year)
);

CREATE TABLE IF NOT EXISTS leadgen.crm_quotes(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES leadgen.companies(id) ON DELETE RESTRICT,
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  owner_key uuid GENERATED ALWAYS AS (coalesce(merchant_id,'00000000-0000-0000-0000-000000000000'::uuid)) STORED,
  doc_type text NOT NULL CHECK(doc_type IN('QUOTE','PI')),
  doc_no text NOT NULL CHECK(char_length(doc_no) BETWEEN 1 AND 40),
  revision smallint NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 99),
  previous_id uuid REFERENCES leadgen.crm_quotes(id) ON DELETE RESTRICT,
  source_quote_id uuid REFERENCES leadgen.crm_quotes(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN('DRAFT','ISSUED','ACCEPTED','DECLINED','VOID')),
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  incoterm text CHECK(incoterm IS NULL OR char_length(incoterm)<=20),
  port text CHECK(port IS NULL OR char_length(port)<=100),
  payment_terms text CHECK(payment_terms IS NULL OR char_length(payment_terms)<=500),
  delivery_time text CHECK(delivery_time IS NULL OR char_length(delivery_time)<=200),
  valid_until date,
  deposit_percent numeric(5,2) CHECK(deposit_percent IS NULL OR deposit_percent BETWEEN 0 AND 100),
  discount_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(discount_amount>=0),
  extra_charges numeric(14,2) NOT NULL DEFAULT 0 CHECK(extra_charges>=0),
  extra_charges_label text CHECK(extra_charges_label IS NULL OR char_length(extra_charges_label)<=100),
  notes text CHECK(notes IS NULL OR char_length(notes)<=2000),
  buyer jsonb NOT NULL DEFAULT '{}'::jsonb,
  seller jsonb,
  subtotal numeric(14,2) NOT NULL DEFAULT 0 CHECK(subtotal>=0),
  total numeric(14,2) NOT NULL DEFAULT 0 CHECK(total>=0),
  created_by text NOT NULL CHECK(char_length(created_by) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL CHECK(char_length(updated_by) BETWEEN 1 AND 320),
  updated_at timestamptz NOT NULL DEFAULT now(),
  issued_by text,
  issued_at timestamptz,
  status_reason text CHECK(status_reason IS NULL OR char_length(status_reason)<=500),
  status_changed_by text,
  status_changed_at timestamptz,
  UNIQUE(owner_key,doc_type,doc_no,revision),
  CHECK(status='DRAFT' OR status='VOID' OR (seller IS NOT NULL AND issued_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_crm_quotes_company ON leadgen.crm_quotes(company_id,owner_key,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_quotes_owner ON leadgen.crm_quotes(owner_key,status,created_at DESC);

CREATE TABLE IF NOT EXISTS leadgen.crm_quote_lines(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES leadgen.crm_quotes(id) ON DELETE RESTRICT,
  position smallint NOT NULL CHECK(position BETWEEN 1 AND 200),
  product_name text NOT NULL CHECK(char_length(btrim(product_name)) BETWEEN 1 AND 200),
  model text CHECK(model IS NULL OR char_length(model)<=100),
  description text CHECK(description IS NULL OR char_length(description)<=1000),
  unit text CHECK(unit IS NULL OR char_length(unit)<=20),
  quantity numeric(14,3) NOT NULL CHECK(quantity>0),
  unit_price numeric(14,4) NOT NULL CHECK(unit_price>=0),
  amount numeric(14,2) NOT NULL CHECK(amount>=0),
  UNIQUE(quote_id,position)
);

CREATE TABLE IF NOT EXISTS leadgen.crm_quote_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES leadgen.crm_quotes(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES leadgen.companies(id) ON DELETE RESTRICT,
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  event text NOT NULL CHECK(event IN('CREATED','UPDATED','ISSUED','ACCEPTED','DECLINED','VOIDED','REVISED','CONVERTED_TO_PI','EXPORTED')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text NOT NULL CHECK(char_length(actor) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crm_quote_events_quote ON leadgen.crm_quote_events(quote_id,created_at);

-- An issued, accepted, declined or void quote keeps its content. Allowed changes after DRAFT:
-- ISSUED -> ACCEPTED / DECLINED / VOID (with status_* columns). Quotes are never deleted.
CREATE OR REPLACE FUNCTION leadgen.guard_crm_quote() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CRM_QUOTE_APPEND_ONLY: quotes cannot be deleted; void a draft instead'; END IF;
  IF OLD.status='DRAFT' THEN RETURN NEW; END IF;
  IF OLD.status='ISSUED' AND NEW.status IN('ACCEPTED','DECLINED','VOID')
     AND (to_jsonb(NEW)-ARRAY['status','status_reason','status_changed_by','status_changed_at','updated_by','updated_at','owner_key'])
       =(to_jsonb(OLD)-ARRAY['status','status_reason','status_changed_by','status_changed_at','updated_by','updated_at','owner_key']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'CRM_QUOTE_FROZEN: % quote % cannot be changed; make a new revision',OLD.status,OLD.doc_no;
END $$;
DROP TRIGGER IF EXISTS crm_quotes_guard ON leadgen.crm_quotes;
CREATE TRIGGER crm_quotes_guard BEFORE UPDATE OR DELETE ON leadgen.crm_quotes FOR EACH ROW EXECUTE FUNCTION leadgen.guard_crm_quote();

-- Lines change only while their quote is a draft.
CREATE OR REPLACE FUNCTION leadgen.guard_crm_quote_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text;
BEGIN
  SELECT status INTO parent_status FROM leadgen.crm_quotes WHERE id=CASE WHEN TG_OP='DELETE' THEN OLD.quote_id ELSE NEW.quote_id END;
  IF TG_OP='UPDATE' AND NEW.quote_id<>OLD.quote_id THEN RAISE EXCEPTION 'CRM_QUOTE_FROZEN: a line cannot move to another quote'; END IF;
  IF parent_status IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'CRM_QUOTE_FROZEN: lines of a % quote cannot be changed',parent_status; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS crm_quote_lines_guard ON leadgen.crm_quote_lines;
CREATE TRIGGER crm_quote_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON leadgen.crm_quote_lines FOR EACH ROW EXECUTE FUNCTION leadgen.guard_crm_quote_lines();

ALTER TABLE leadgen.opportunity_activities ADD COLUMN IF NOT EXISTS channel_address text
  CHECK(channel_address IS NULL OR channel_address ~ '^\+[1-9][0-9]{6,14}$');

CREATE TABLE IF NOT EXISTS leadgen.crm_group_notify_channels(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  owner_key uuid GENERATED ALWAYS AS (coalesce(merchant_id,'00000000-0000-0000-0000-000000000000'::uuid)) STORED,
  provider text NOT NULL DEFAULT 'WECOM' CHECK(provider IN('WECOM')),
  webhook_encrypted text NOT NULL CHECK(webhook_encrypted LIKE 'v1:%'),
  webhook_hint text NOT NULL CHECK(char_length(webhook_hint) BETWEEN 1 AND 40),
  enabled boolean NOT NULL DEFAULT true,
  events text[] NOT NULL DEFAULT ARRAY['REPLY','TASK_DIGEST']::text[]
    CHECK(events <@ ARRAY['REPLY','TASK_DIGEST','QUOTE_STATUS','APPLICATION']::text[]),
  digest_hour smallint NOT NULL DEFAULT 9 CHECK(digest_hour BETWEEN 0 AND 23),
  timezone text NOT NULL DEFAULT 'Asia/Shanghai' CHECK(char_length(timezone) BETWEEN 1 AND 64),
  active_since timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz,
  last_error_code text CHECK(last_error_code IS NULL OR char_length(last_error_code)<=80),
  last_error_at timestamptz,
  updated_by text NOT NULL CHECK(char_length(updated_by) BETWEEN 1 AND 320),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_key,provider)
);
CREATE TABLE IF NOT EXISTS leadgen.crm_group_notify_channel_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  action text NOT NULL CHECK(action IN('SAVED','WEBHOOK_REPLACED','ENABLED','DISABLED','REMOVED','TESTED')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_by text NOT NULL CHECK(char_length(changed_by) BETWEEN 1 AND 320),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crm_group_notify_channel_events_owner ON leadgen.crm_group_notify_channel_events(merchant_id,changed_at DESC);
CREATE TABLE IF NOT EXISTS leadgen.crm_group_notify_sends(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  owner_key uuid GENERATED ALWAYS AS (coalesce(merchant_id,'00000000-0000-0000-0000-000000000000'::uuid)) STORED,
  provider text NOT NULL,
  event_kind text NOT NULL CHECK(event_kind IN('REPLY','TASK_DIGEST','QUOTE_STATUS','APPLICATION','TEST')),
  event_key text NOT NULL CHECK(char_length(event_key) BETWEEN 1 AND 200),
  status text NOT NULL CHECK(status IN('SENT','FAILED')),
  error_code text CHECK(error_code IS NULL OR char_length(error_code)<=80),
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_group_notify_sends_sent ON leadgen.crm_group_notify_sends(owner_key,provider,event_kind,event_key) WHERE status='SENT';
CREATE INDEX IF NOT EXISTS idx_crm_group_notify_sends_key ON leadgen.crm_group_notify_sends(owner_key,event_kind,event_key,attempted_at DESC);

CREATE OR REPLACE FUNCTION leadgen.guard_crm_083_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CRM_HISTORY_APPEND_ONLY: % history cannot be changed or deleted',TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS crm_seller_profile_events_history_guard ON leadgen.crm_seller_profile_events;
CREATE TRIGGER crm_seller_profile_events_history_guard BEFORE UPDATE OR DELETE ON leadgen.crm_seller_profile_events
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_crm_083_history();
DROP TRIGGER IF EXISTS crm_quote_events_history_guard ON leadgen.crm_quote_events;
CREATE TRIGGER crm_quote_events_history_guard BEFORE UPDATE OR DELETE ON leadgen.crm_quote_events
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_crm_083_history();
DROP TRIGGER IF EXISTS crm_group_notify_channel_events_history_guard ON leadgen.crm_group_notify_channel_events;
CREATE TRIGGER crm_group_notify_channel_events_history_guard BEFORE UPDATE OR DELETE ON leadgen.crm_group_notify_channel_events
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_crm_083_history();
DROP TRIGGER IF EXISTS crm_group_notify_sends_history_guard ON leadgen.crm_group_notify_sends;
CREATE TRIGGER crm_group_notify_sends_history_guard BEFORE UPDATE OR DELETE ON leadgen.crm_group_notify_sends
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_crm_083_history();

COMMIT;
