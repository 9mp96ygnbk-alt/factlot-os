-- ============================================================================
-- Migration 0012: Stripe Self-Serve Billing (Solo Pro $149/mo & Dev API $49-$199/mo)
--                 + Automated 2+ Domain PQL Founder Alerts
-- ============================================================================

-- 1. Expand app.api_keys with Stripe subscription tracking & api_starter tier
ALTER TABLE app.api_keys
  DROP CONSTRAINT IF EXISTS api_keys_tier_check;

ALTER TABLE app.api_keys
  ADD CONSTRAINT api_keys_tier_check CHECK (tier IN (
    'free_agent', 'free_dev', 'solo_pro', 'api_starter', 'api_pro', 'brokerage_flagship', 'owner_os', 'enterprise_api'
  )),
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'free'
    CHECK (billing_status IN ('free', 'checkout_pending', 'active', 'past_due', 'canceled')),
  ADD COLUMN IF NOT EXISTS monthly_price_cents BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT;

-- 2. Stripe Checkout & Subscription Ledger (RLS-isolated per org)
CREATE TABLE IF NOT EXISTS app.billing_subscriptions (
  id                         TEXT PRIMARY KEY,
  org_id                     UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  api_key_id                 TEXT REFERENCES app.api_keys(id) ON DELETE SET NULL,
  customer_email             TEXT NOT NULL,
  plan_code                  TEXT NOT NULL CHECK (plan_code IN ('solo_pro', 'api_starter', 'api_pro')),
  plan_name                  TEXT NOT NULL,
  monthly_price_cents        BIGINT NOT NULL DEFAULT 0,
  monthly_call_limit         INT NOT NULL DEFAULT 2500,
  stripe_checkout_session_id TEXT UNIQUE,
  stripe_customer_id         TEXT,
  stripe_subscription_id     TEXT,
  checkout_url               TEXT,
  billing_mode               TEXT NOT NULL DEFAULT 'stripe_live'
    CHECK (billing_mode IN ('stripe_live', 'stripe_test', 'preview_mode')),
  status                     TEXT NOT NULL DEFAULT 'checkout_pending'
    CHECK (status IN ('checkout_pending', 'active', 'past_due', 'canceled', 'expired')),
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_billing_subs_org ON app.billing_subscriptions (org_id, created_at DESC);
ALTER TABLE app.billing_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.billing_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_subs_isolation ON app.billing_subscriptions;
CREATE POLICY billing_subs_isolation ON app.billing_subscriptions
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS billing_subs_owner_manage ON app.billing_subscriptions;
CREATE POLICY billing_subs_owner_manage ON app.billing_subscriptions
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 3. Automated Founder PQL Alerts (Triggers automatically at 2+, 3+, 5+, 10+ same-domain signups)
CREATE TABLE IF NOT EXISTS app.founder_alerts (
  id                           TEXT PRIMARY KEY,
  org_id                       UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  pql_id                       TEXT REFERENCES app.brokerage_pql_signals(id) ON DELETE CASCADE,
  corporate_domain             TEXT NOT NULL,
  firm_name                    TEXT NOT NULL,
  metro                        TEXT NOT NULL DEFAULT 'Greater Houston',
  threshold_agents             INT NOT NULL DEFAULT 2,
  active_free_agents           INT NOT NULL DEFAULT 2,
  agent_emails                 JSONB NOT NULL DEFAULT '[]'::jsonb,
  estimated_legacy_spend_cents BIGINT NOT NULL DEFAULT 7200000,
  rebranded_demo_url           TEXT,
  headline                     TEXT NOT NULL,
  webhook_dispatched           BOOLEAN NOT NULL DEFAULT false,
  status                       TEXT NOT NULL DEFAULT 'unread'
    CHECK (status IN ('unread', 'acknowledged', 'briefing_booked')),
  acknowledged_at              TIMESTAMPTZ,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, corporate_domain, threshold_agents)
);

CREATE INDEX IF NOT EXISTS ix_founder_alerts_org ON app.founder_alerts (org_id, created_at DESC);
ALTER TABLE app.founder_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.founder_alerts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS founder_alerts_isolation ON app.founder_alerts;
CREATE POLICY founder_alerts_isolation ON app.founder_alerts
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS founder_alerts_owner_manage ON app.founder_alerts;
CREATE POLICY founder_alerts_owner_manage ON app.founder_alerts
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 4. SECURITY DEFINER Webhook Applier (upgrades/downgrades API key across any org on verified Stripe webhook)
CREATE OR REPLACE FUNCTION app.apply_stripe_checkout_completed(
  p_session_id TEXT,
  p_customer_id TEXT,
  p_subscription_id TEXT
)
RETURNS TABLE(
  sub_id TEXT,
  org_id UUID,
  api_key_id TEXT,
  plan_code TEXT,
  monthly_call_limit INT,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sub app.billing_subscriptions;
BEGIN
  UPDATE app.billing_subscriptions
     SET status = 'active',
         stripe_customer_id = COALESCE(NULLIF(p_customer_id, ''), app.billing_subscriptions.stripe_customer_id),
         stripe_subscription_id = COALESCE(NULLIF(p_subscription_id, ''), app.billing_subscriptions.stripe_subscription_id),
         updated_at = now()
   WHERE stripe_checkout_session_id = p_session_id
   RETURNING * INTO v_sub;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_sub.api_key_id IS NOT NULL THEN
    UPDATE app.api_keys
       SET tier = v_sub.plan_code,
           monthly_call_limit = v_sub.monthly_call_limit,
           monthly_price_cents = v_sub.monthly_price_cents,
           billing_status = 'active',
           circuit_breaker_tripped = false,
           stripe_customer_id = COALESCE(NULLIF(p_customer_id, ''), app.api_keys.stripe_customer_id),
           stripe_subscription_id = COALESCE(NULLIF(p_subscription_id, ''), app.api_keys.stripe_subscription_id)
     WHERE id = v_sub.api_key_id
       AND app.api_keys.org_id = v_sub.org_id;
  END IF;

  RETURN QUERY SELECT v_sub.id, v_sub.org_id, v_sub.api_key_id, v_sub.plan_code, v_sub.monthly_call_limit, v_sub.status;
END;
$$;
REVOKE ALL ON FUNCTION app.apply_stripe_checkout_completed(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_stripe_checkout_completed(TEXT, TEXT, TEXT) TO platform_app_rw;

CREATE OR REPLACE FUNCTION app.apply_stripe_subscription_canceled(
  p_subscription_id TEXT
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cnt INT := 0;
BEGIN
  UPDATE app.billing_subscriptions
     SET status = 'canceled', updated_at = now()
   WHERE stripe_subscription_id = p_subscription_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;

  UPDATE app.api_keys
     SET tier = 'free_dev',
         monthly_call_limit = 500,
         monthly_price_cents = 0,
         billing_status = 'canceled'
   WHERE stripe_subscription_id = p_subscription_id;

  RETURN v_cnt;
END;
$$;
REVOKE ALL ON FUNCTION app.apply_stripe_subscription_canceled(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_stripe_subscription_canceled(TEXT) TO platform_app_rw;

-- 5. Backfill Founder PQL Alerts from all existing 2+ agent brokerage clusters (100% FK-safe, idempotent)
INSERT INTO app.founder_alerts (
  id, org_id, pql_id, corporate_domain, firm_name, metro,
  threshold_agents, active_free_agents, agent_emails,
  estimated_legacy_spend_cents, rebranded_demo_url, headline, status
)
SELECT
  'flt_alert_' || p.id || '_2',
  p.org_id,
  p.id,
  p.corporate_domain,
  p.firm_name,
  p.metro,
  2,
  p.active_free_agents,
  p.agent_emails,
  p.estimated_legacy_spend_cents,
  p.rebranded_demo_url,
  p.active_free_agents::text || ' free-tier agents active at @' || p.corporate_domain || ' — Pre-branded brokerage demo ready for Principal outreach!',
  'unread'
FROM app.brokerage_pql_signals p
WHERE p.active_free_agents >= 2
ON CONFLICT (org_id, corporate_domain, threshold_agents) DO NOTHING;

GRANT SELECT, INSERT, UPDATE, DELETE ON app.billing_subscriptions, app.founder_alerts TO platform_app_rw;
