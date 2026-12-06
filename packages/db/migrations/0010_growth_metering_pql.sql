-- ============================================================================
-- Migration 0010: Dual-Funnel Growth Engine, API Key Metering & PQL Account Graph
--
-- Supports FactLot's Cash-Flow-First Hyper-Scale Playbook:
--   1. app.api_keys                 (SHA-256 hashed fl_live_* keys + hard circuit breakers)
--   2. app.usage_events             (metered MCP/API/AI calls per org & key)
--   3. app.brokerage_pql_signals    (Product-Qualified Lead Account Graph by email domain)
--   4. app.private_briefing_requests (Private institutional brokerage / Owner OS intake)
-- ============================================================================

-- 1. API Keys & Tier Quotas (NEVER stores plaintext key; SHA-256 hash only)
CREATE TABLE app.api_keys (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  label                  TEXT NOT NULL,
  key_prefix             TEXT NOT NULL, -- e.g. fl_live_9a2b3c
  key_hash               TEXT NOT NULL UNIQUE,
  owner_email            TEXT NOT NULL,
  tier                   TEXT NOT NULL DEFAULT 'free_dev' CHECK (tier IN (
    'free_agent', 'free_dev', 'solo_pro', 'api_pro', 'brokerage_flagship', 'owner_os', 'enterprise_api'
  )),
  monthly_call_limit     INT NOT NULL DEFAULT 500,
  calls_this_month       INT NOT NULL DEFAULT 0,
  circuit_breaker_tripped BOOLEAN NOT NULL DEFAULT false,
  active                 BOOLEAN NOT NULL DEFAULT true,
  last_used_at           TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_api_keys_org ON app.api_keys (org_id, created_at DESC);
ALTER TABLE app.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY api_keys_isolation ON app.api_keys
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY api_keys_owner_manage ON app.api_keys
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 2. Metered Usage Events (MCP Tools, Dossiers, PDF Reports, AI Concierge)
CREATE TABLE app.usage_events (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  api_key_id             TEXT REFERENCES app.api_keys(id) ON DELETE SET NULL,
  actor_email            TEXT,
  event_kind             TEXT NOT NULL CHECK (event_kind IN (
    'mcp_tool_call', 'parcel_dossier', 'calc_pdf_report', 'ai_concierge_turn', 'a2a_task', 'custody_certify'
  )),
  tool_name              TEXT,
  cost_units             INT NOT NULL DEFAULT 1,
  estimated_cost_cents   BIGINT NOT NULL DEFAULT 0,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_usage_events_org ON app.usage_events (org_id, created_at DESC);
ALTER TABLE app.usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.usage_events FORCE ROW LEVEL SECURITY;
CREATE POLICY usage_events_isolation ON app.usage_events
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY usage_events_owner_manage ON app.usage_events
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 3. Product-Qualified Lead (PQL) Account Graph (Clusters Free Agents by Corporate Domain)
CREATE TABLE app.brokerage_pql_signals (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  corporate_domain       TEXT NOT NULL,
  firm_name              TEXT NOT NULL,
  metro                  TEXT NOT NULL DEFAULT 'Greater Houston',
  active_free_agents     INT NOT NULL DEFAULT 1,
  agent_emails           JSONB NOT NULL DEFAULT '[]'::jsonb,
  monthly_tool_calls     INT NOT NULL DEFAULT 0,
  pql_score              INT NOT NULL DEFAULT 40,
  stage                  TEXT NOT NULL DEFAULT 'detected' CHECK (stage IN (
    'detected', 'hot_pql', 'demo_built', 'briefing_scheduled', 'proposal_sent', 'closed_flagship'
  )),
  estimated_legacy_spend_cents BIGINT NOT NULL DEFAULT 7200000, -- ~$72K/yr typical 10-broker CoStar+Buildout spend
  rebranded_demo_url     TEXT,
  notes                  TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, corporate_domain)
);

CREATE INDEX ix_brokerage_pqls_org ON app.brokerage_pql_signals (org_id, pql_score DESC);
ALTER TABLE app.brokerage_pql_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.brokerage_pql_signals FORCE ROW LEVEL SECURITY;
CREATE POLICY brokerage_pqls_isolation ON app.brokerage_pql_signals
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY brokerage_pqls_owner_manage ON app.brokerage_pql_signals
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 4. Private Flagship Brokerage & Owner OS Briefing Requests (Unpublished Pricing Funnel)
CREATE TABLE app.private_briefing_requests (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  contact_name           TEXT NOT NULL,
  contact_email          TEXT NOT NULL,
  firm_name              TEXT NOT NULL,
  custom_domain          TEXT,
  stakeholder_type       TEXT NOT NULL DEFAULT 'brokerage' CHECK (stakeholder_type IN (
    'brokerage', 'owner_operator', 'property_manager', 'lender', 'investor_fund', 'enterprise_api'
  )),
  metro                  TEXT NOT NULL DEFAULT 'Greater Houston',
  team_size              INT NOT NULL DEFAULT 10,
  current_stack          TEXT,
  estimated_annual_savings_cents BIGINT NOT NULL DEFAULT 0,
  rebranded_demo_url     TEXT,
  status                 TEXT NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'demo_ready', 'scheduled', 'closed_won', 'archived'
  )),
  notes                  TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_private_briefings_org ON app.private_briefing_requests (org_id, created_at DESC);
ALTER TABLE app.private_briefing_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.private_briefing_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY private_briefings_isolation ON app.private_briefing_requests
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY private_briefings_owner_manage ON app.private_briefing_requests
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- SECURITY DEFINER helper so public / external briefing intake persists safely without weakening RLS
CREATE OR REPLACE FUNCTION app.submit_private_briefing(
  p_org_id UUID,
  p_id TEXT,
  p_contact_name TEXT,
  p_contact_email TEXT,
  p_firm_name TEXT,
  p_custom_domain TEXT,
  p_stakeholder_type TEXT,
  p_metro TEXT,
  p_team_size INT,
  p_current_stack TEXT,
  p_savings_cents BIGINT,
  p_demo_url TEXT,
  p_notes TEXT
)
RETURNS app.private_briefing_requests
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO app.private_briefing_requests (
    id, org_id, contact_name, contact_email, firm_name, custom_domain,
    stakeholder_type, metro, team_size, current_stack,
    estimated_annual_savings_cents, rebranded_demo_url, notes
  )
  VALUES (
    p_id, p_org_id, p_contact_name, p_contact_email, p_firm_name, p_custom_domain,
    p_stakeholder_type, p_metro, p_team_size, p_current_stack,
    p_savings_cents, p_demo_url, p_notes
  )
  RETURNING *;
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  app.api_keys,
  app.usage_events,
  app.brokerage_pql_signals,
  app.private_briefing_requests
TO platform_app_rw;

GRANT EXECUTE ON FUNCTION app.submit_private_briefing(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, TEXT, BIGINT, TEXT, TEXT
) TO platform_app_rw;

-- ============================================================================
-- IDEMPOTENT HOUSTON DEMO SEEDS (Broker Org: 00000000-0000-4000-8000-000000000001)
-- ============================================================================

INSERT INTO app.brokerage_pql_signals (
  id, org_id, corporate_domain, firm_name, metro, active_free_agents,
  agent_emails, monthly_tool_calls, pql_score, stage,
  estimated_legacy_spend_cents, rebranded_demo_url, notes
)
VALUES
  (
    'pql_demo_01',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'gulfcoastindustrial.example',
    'Gulf Coast Industrial Partners',
    'Greater Houston',
    4,
    '["m.torres@gulfcoastindustrial.example","k.patel@gulfcoastindustrial.example","j.brooks@gulfcoastindustrial.example","s.chen@gulfcoastindustrial.example"]'::jsonb,
    418,
    94,
    'hot_pql',
    8640000, -- ~$86,400/yr legacy CoStar+Buildout spend (12 agents)
    '/broker-site.html?firm=Gulf%20Coast%20Industrial%20Partners&domain=gulfcoastindustrial.example&theme=principal',
    '4 industrial brokers ran 418 Houston HCAD comp & debt-sizing lookups this month — ready for live rebranded Managing Principal briefing.'
  ),
  (
    'pql_demo_02',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'energycorridorcre.example',
    'Energy Corridor Commercial Advisors',
    'Greater Houston',
    3,
    '["d.alvarez@energycorridorcre.example","r.nguyen@energycorridorcre.example","l.bennett@energycorridorcre.example"]'::jsonb,
    275,
    82,
    'demo_built',
    6480000,
    '/broker-site.html?firm=Energy%20Corridor%20Commercial%20Advisors&domain=energycorridorcre.example&theme=portfolio',
    '3 office & medical leasing producers using free FactLot NER calculator + MCP server in Claude Desktop.'
  ),
  (
    'pql_demo_03',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'lonestarretailgroup.example',
    'Lone Star Retail & Investment Group',
    'Texas Triangle (Houston / Austin)',
    2,
    '["c.wright@lonestarretailgroup.example","a.flores@lonestarretailgroup.example"]'::jsonb,
    142,
    68,
    'detected',
    5400000,
    '/broker-site.html?firm=Lone%20Star%20Retail%20%26%20Investment%20Group&domain=lonestarretailgroup.example&theme=gallery',
    '2 NNN retail brokers testing TX §42.26 tax protest and direct cap calculators.'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.private_briefing_requests (
  id, org_id, contact_name, contact_email, firm_name, custom_domain,
  stakeholder_type, metro, team_size, current_stack,
  estimated_annual_savings_cents, rebranded_demo_url, status, notes
)
VALUES (
  'brf_demo_01',
  '00000000-0000-4000-8000-000000000001'::uuid,
  'Harrison Vance',
  'h.vance@shipchannelcre.example',
  'Ship Channel Commercial Group',
  'shipchannelcre.example',
  'brokerage',
  'Greater Houston',
  14,
  'CoStar (14 seats) + Buildout + Custom WordPress Site',
  7800000, -- $78,000/yr estimated legacy tech savings
  '/broker-site.html?firm=Ship%20Channel%20Commercial%20Group&domain=shipchannelcre.example&theme=portfolio',
  'demo_ready',
  'Managing Principal requested private briefing after seeing Portway Logistics live HCAD provenance & Owner Served-Dinner dashboard.'
)
ON CONFLICT (id) DO NOTHING;
