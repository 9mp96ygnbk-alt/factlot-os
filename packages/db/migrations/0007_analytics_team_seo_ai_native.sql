-- 0007: Privacy-Safe Visitor & AI-Agent Analytics for Custom-Domain Brokerage Sites
-- Tracks human pageviews, listing dossier opens, OM PDF downloads, concierge queries,
-- lead conversions, referrers/UTMs, and AI crawler/agent accesses (GPTBot, ClaudeBot,
-- PerplexityBot, llms.txt, facts.json, agent.json) with strict FORCE ROW LEVEL SECURITY.

CREATE TABLE app.site_analytics_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  event_type      TEXT NOT NULL CHECK (event_type IN (
    'pageview', 'listing_view', 'om_download', 'lead_submit',
    'concierge_ask', 'ai_llms_txt', 'ai_facts_json', 'ai_agent_card', 'seo_sitemap'
  )),
  path            TEXT NOT NULL DEFAULT '/',
  listing_slug    TEXT,
  listing_name    TEXT,
  agent_id        TEXT,
  visitor_hash    TEXT,
  referrer_host   TEXT,
  utm_source      TEXT,
  utm_medium      TEXT,
  utm_campaign    TEXT,
  visitor_kind    TEXT NOT NULL DEFAULT 'human' CHECK (visitor_kind IN ('human', 'ai_agent', 'search_bot')),
  bot_name        TEXT,
  device_type     TEXT NOT NULL DEFAULT 'desktop' CHECK (device_type IN ('desktop', 'mobile', 'tablet', 'bot')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_site_analytics_org_time ON app.site_analytics_events (org_id, created_at DESC);
CREATE INDEX ix_site_analytics_org_listing ON app.site_analytics_events (org_id, listing_slug) WHERE listing_slug IS NOT NULL;
CREATE INDEX ix_site_analytics_org_kind ON app.site_analytics_events (org_id, visitor_kind, created_at DESC);

ALTER TABLE app.site_analytics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_analytics_events FORCE ROW LEVEL SECURITY;

CREATE POLICY site_analytics_isolation ON app.site_analytics_events
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE POLICY site_analytics_owner_manage ON app.site_analytics_events
  FOR ALL TO postgres
  USING (true)
  WITH CHECK (true);

-- SECURITY DEFINER public event ingestion (callable by platform_site_ro & platform_app_rw;
-- zero direct app.* table grants to platform_site_ro).
CREATE OR REPLACE FUNCTION public_site.record_site_event(
  p_org_id UUID,
  p_event_type TEXT,
  p_path TEXT,
  p_listing_slug TEXT,
  p_listing_name TEXT,
  p_agent_id TEXT,
  p_visitor_hash TEXT,
  p_referrer_host TEXT,
  p_utm_source TEXT,
  p_utm_medium TEXT,
  p_utm_campaign TEXT,
  p_visitor_kind TEXT,
  p_bot_name TEXT,
  p_device_type TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
  v_org_ok BOOLEAN;
BEGIN
  SELECT active INTO v_org_ok FROM app.organizations WHERE id = p_org_id;
  IF NOT coalesce(v_org_ok, false) THEN
    RETURN NULL;
  END IF;

  INSERT INTO app.site_analytics_events (
    org_id, event_type, path, listing_slug, listing_name, agent_id,
    visitor_hash, referrer_host, utm_source, utm_medium, utm_campaign,
    visitor_kind, bot_name, device_type
  )
  VALUES (
    p_org_id,
    CASE WHEN p_event_type IN (
      'pageview', 'listing_view', 'om_download', 'lead_submit',
      'concierge_ask', 'ai_llms_txt', 'ai_facts_json', 'ai_agent_card', 'seo_sitemap'
    ) THEN p_event_type ELSE 'pageview' END,
    left(coalesce(nullif(btrim(p_path), ''), '/'), 300),
    nullif(left(btrim(coalesce(p_listing_slug, '')), 120), ''),
    nullif(left(btrim(coalesce(p_listing_name, '')), 200), ''),
    nullif(left(btrim(coalesce(p_agent_id, '')), 80), ''),
    nullif(left(btrim(coalesce(p_visitor_hash, '')), 64), ''),
    nullif(lower(left(btrim(coalesce(p_referrer_host, '')), 160)), ''),
    nullif(lower(left(btrim(coalesce(p_utm_source, '')), 80)), ''),
    nullif(lower(left(btrim(coalesce(p_utm_medium, '')), 80)), ''),
    nullif(lower(left(btrim(coalesce(p_utm_campaign, '')), 120)), ''),
    CASE WHEN p_visitor_kind IN ('human', 'ai_agent', 'search_bot') THEN p_visitor_kind ELSE 'human' END,
    nullif(left(btrim(coalesce(p_bot_name, '')), 80), ''),
    CASE WHEN p_device_type IN ('desktop', 'mobile', 'tablet', 'bot') THEN p_device_type ELSE 'desktop' END
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END $$;

GRANT SELECT, INSERT, DELETE ON app.site_analytics_events TO platform_app_rw;
REVOKE ALL ON FUNCTION public_site.record_site_event(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_site.record_site_event(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO platform_site_ro, platform_app_rw;
