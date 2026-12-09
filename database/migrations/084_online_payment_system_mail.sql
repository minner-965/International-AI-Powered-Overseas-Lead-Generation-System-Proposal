BEGIN;

-- 084: online payment (Stripe, Alipay) and the system mailbox (2026-12-09). Additive only.
--   payment_plans                  prices a merchant can pay online (set by the SIM administrator)
--   payment_plan_events            every change to a plan (append-only)
--   merchant_payment_checkouts     one row per started online payment; amount and plan are fixed when it
--                                  starts; CREATED -> PAID / EXPIRED / FAILED / CANCELLED (EXPIRED -> PAID for a late
--                                  confirmation), PAID is final and
--                                  points at the merchant_payments row it produced
--   payment_webhook_events         every provider callback received, with its outcome (append-only;
--                                  one row per provider event id, so a repeated callback is recorded once)
--   system_mail_settings           the one SMTP mailbox SIM uses for system mail (password encrypted with
--                                  MERCHANT_SECRET_KEY)
--   system_mail_settings_events    every settings change, never the password (append-only)
--   system_mail_log                every system mail attempt (append-only); never holds message bodies

CREATE TABLE IF NOT EXISTS leadgen.payment_plans(
  code text PRIMARY KEY CHECK(code ~ '^[A-Z0-9_]{2,40}$'),
  name_zh text NOT NULL CHECK(char_length(btrim(name_zh)) BETWEEN 1 AND 100),
  name_en text NOT NULL CHECK(char_length(btrim(name_en)) BETWEEN 1 AND 100),
  months smallint NOT NULL CHECK(months BETWEEN 1 AND 36),
  amount numeric(14,2) NOT NULL CHECK(amount>0 AND amount<1000000),
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  providers text[] NOT NULL DEFAULT ARRAY['STRIPE','ALIPAY']::text[] CHECK(providers <@ ARRAY['STRIPE','ALIPAY']::text[]),
  enabled boolean NOT NULL DEFAULT true,
  sort_order smallint NOT NULL DEFAULT 0,
  updated_by text NOT NULL CHECK(char_length(updated_by) BETWEEN 1 AND 320),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leadgen.payment_plan_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_code text NOT NULL,
  snapshot jsonb NOT NULL,
  changed_by text NOT NULL CHECK(char_length(changed_by) BETWEEN 1 AND 320),
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS leadgen.merchant_payment_checkouts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES leadgen.merchants(id) ON DELETE RESTRICT,
  plan_code text NOT NULL REFERENCES leadgen.payment_plans(code) ON DELETE RESTRICT,
  months smallint NOT NULL CHECK(months BETWEEN 1 AND 36),
  amount numeric(14,2) NOT NULL CHECK(amount>0),
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  provider text NOT NULL CHECK(provider IN('STRIPE','ALIPAY')),
  status text NOT NULL DEFAULT 'CREATED' CHECK(status IN('CREATED','PAID','EXPIRED','FAILED','CANCELLED')),
  external_session_id text CHECK(external_session_id IS NULL OR char_length(external_session_id) BETWEEN 1 AND 200),
  external_payment_id text CHECK(external_payment_id IS NULL OR char_length(external_payment_id) BETWEEN 1 AND 200),
  payment_id uuid REFERENCES leadgen.merchant_payments(id) ON DELETE RESTRICT,
  failure_code text CHECK(failure_code IS NULL OR char_length(failure_code)<=80),
  created_by text NOT NULL CHECK(char_length(created_by) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  finished_at timestamptz,
  CHECK(status<>'PAID' OR payment_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_merchant_payment_checkouts_merchant ON leadgen.merchant_payment_checkouts(merchant_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_merchant_payment_checkouts_session ON leadgen.merchant_payment_checkouts(provider,external_session_id) WHERE external_session_id IS NOT NULL;

-- Amount, plan and owner never change; only a CREATED checkout may move on, and only its outcome columns.
CREATE OR REPLACE FUNCTION leadgen.guard_merchant_payment_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_CHECKOUT_KEPT: checkouts cannot be deleted'; END IF;
  IF (to_jsonb(NEW)-ARRAY['status','external_session_id','external_payment_id','payment_id','failure_code','finished_at'])
     <>(to_jsonb(OLD)-ARRAY['status','external_session_id','external_payment_id','payment_id','failure_code','finished_at']) THEN
    RAISE EXCEPTION 'PAYMENT_CHECKOUT_FIXED: amount, plan and owner of a checkout cannot change';
  END IF;
  -- A payment confirmed after SIM marked the checkout expired is still recorded (EXPIRED -> PAID).
  IF OLD.status<>'CREATED' AND NOT (OLD.status='EXPIRED' AND NEW.status='PAID')
     AND (NEW.status<>OLD.status OR NEW.payment_id IS DISTINCT FROM OLD.payment_id) THEN
    RAISE EXCEPTION 'PAYMENT_CHECKOUT_FINISHED: a % checkout cannot change',OLD.status;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS merchant_payment_checkouts_guard ON leadgen.merchant_payment_checkouts;
CREATE TRIGGER merchant_payment_checkouts_guard BEFORE UPDATE OR DELETE ON leadgen.merchant_payment_checkouts
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_merchant_payment_checkout();

CREATE TABLE IF NOT EXISTS leadgen.payment_webhook_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK(provider IN('STRIPE','ALIPAY')),
  event_id text NOT NULL CHECK(char_length(event_id) BETWEEN 1 AND 200),
  event_type text CHECK(event_type IS NULL OR char_length(event_type)<=100),
  checkout_id uuid REFERENCES leadgen.merchant_payment_checkouts(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK(outcome IN('RECORDED','IGNORED','REJECTED','MISMATCH')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,event_id)
);

CREATE TABLE IF NOT EXISTS leadgen.system_mail_settings(
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  smtp_host text NOT NULL CHECK(char_length(btrim(smtp_host)) BETWEEN 1 AND 253),
  smtp_port integer NOT NULL CHECK(smtp_port BETWEEN 1 AND 65535),
  smtp_security text NOT NULL CHECK(smtp_security IN('TLS','STARTTLS')),
  smtp_username text NOT NULL CHECK(char_length(smtp_username) BETWEEN 1 AND 320),
  password_encrypted text NOT NULL CHECK(password_encrypted LIKE 'v1:%'),
  from_address text NOT NULL CHECK(char_length(from_address) BETWEEN 3 AND 320),
  from_name text CHECK(from_name IS NULL OR char_length(from_name)<=100),
  reply_to text CHECK(reply_to IS NULL OR char_length(reply_to)<=320),
  enabled boolean NOT NULL DEFAULT true,
  events text[] NOT NULL DEFAULT ARRAY['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED']::text[]
    CHECK(events <@ ARRAY['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED']::text[]),
  last_test_at timestamptz,
  last_test_ok boolean,
  last_error_code text CHECK(last_error_code IS NULL OR char_length(last_error_code)<=80),
  updated_by text NOT NULL CHECK(char_length(updated_by) BETWEEN 1 AND 320),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leadgen.system_mail_settings_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL CHECK(action IN('SAVED','PASSWORD_REPLACED','ENABLED','DISABLED','REMOVED','TESTED')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_by text NOT NULL CHECK(char_length(changed_by) BETWEEN 1 AND 320),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leadgen.system_mail_log(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK(kind IN('APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED','TEST')),
  recipient text NOT NULL CHECK(char_length(recipient) BETWEEN 3 AND 320),
  ref_id uuid,
  status text NOT NULL CHECK(status IN('SENT','FAILED','SKIPPED')),
  error_code text CHECK(error_code IS NULL OR char_length(error_code)<=80),
  provider_message_id text CHECK(provider_message_id IS NULL OR char_length(provider_message_id)<=300),
  created_by text NOT NULL CHECK(char_length(created_by) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_mail_log_ref ON leadgen.system_mail_log(ref_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_mail_log_time ON leadgen.system_mail_log(created_at DESC);

CREATE OR REPLACE FUNCTION leadgen.guard_084_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'HISTORY_APPEND_ONLY: % history cannot be changed or deleted',TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS payment_plan_events_history_guard ON leadgen.payment_plan_events;
CREATE TRIGGER payment_plan_events_history_guard BEFORE UPDATE OR DELETE ON leadgen.payment_plan_events
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_084_history();
DROP TRIGGER IF EXISTS payment_webhook_events_history_guard ON leadgen.payment_webhook_events;
CREATE TRIGGER payment_webhook_events_history_guard BEFORE UPDATE OR DELETE ON leadgen.payment_webhook_events
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_084_history();
DROP TRIGGER IF EXISTS system_mail_settings_events_history_guard ON leadgen.system_mail_settings_events;
CREATE TRIGGER system_mail_settings_events_history_guard BEFORE UPDATE OR DELETE ON leadgen.system_mail_settings_events
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_084_history();
DROP TRIGGER IF EXISTS system_mail_log_history_guard ON leadgen.system_mail_log;
CREATE TRIGGER system_mail_log_history_guard BEFORE UPDATE OR DELETE ON leadgen.system_mail_log
  FOR EACH ROW EXECUTE FUNCTION leadgen.guard_084_history();
-- A plan that a checkout used is never deleted (FK); disabling it is the way to retire it.

COMMIT;
