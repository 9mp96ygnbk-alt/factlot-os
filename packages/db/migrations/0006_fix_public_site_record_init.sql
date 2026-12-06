-- 0006: Fix unassigned RECORD access in public_site.get_workspace_site when p_slug is empty.

CREATE OR REPLACE FUNCTION public_site.get_workspace_site(p_domain TEXT, p_slug TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org_id UUID := NULL;
  v_slug TEXT := NULL;
  v_name TEXT := NULL;
  v_trec TEXT := NULL;
  v_theme TEXT := 'portfolio';
  v_req_agr BOOLEAN := true;
  v_state JSONB := NULL;
  v_domain TEXT := NULL;
  v_domain_status TEXT := 'active';
  v_clean_domain TEXT;
  v_clean_slug TEXT;
BEGIN
  v_clean_domain := lower(regexp_replace(btrim(coalesce(p_domain, '')), ':\d+$', ''));
  v_clean_slug := lower(btrim(coalesce(p_slug, '')));

  -- 1. Try explicit slug match first
  IF v_clean_slug <> '' THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement
      INTO v_org_id, v_slug, v_name, v_trec, v_theme, v_req_agr
      FROM app.organizations o
     WHERE o.slug = v_clean_slug AND o.active = true
     LIMIT 1;
  END IF;

  -- 2. Try custom domain Host match
  IF v_org_id IS NULL AND v_clean_domain <> '' THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement,
           d.hostname, d.verification_status
      INTO v_org_id, v_slug, v_name, v_trec, v_theme, v_req_agr, v_domain, v_domain_status
      FROM app.tenant_domains d
      JOIN app.organizations o ON o.id = d.org_id AND o.active = true
     WHERE d.hostname = v_clean_domain AND d.verification_status <> 'disabled'
     LIMIT 1;
  END IF;

  -- 3. Fallback to flagship Bayou Commercial Partners demo brokerage
  IF v_org_id IS NULL THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement
      INTO v_org_id, v_slug, v_name, v_trec, v_theme, v_req_agr
      FROM app.organizations o
     WHERE o.id = '00000000-0000-4000-8000-000000000001'::uuid
     LIMIT 1;
  END IF;

  IF v_org_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_domain IS NULL THEN
    SELECT d.hostname, d.verification_status
      INTO v_domain, v_domain_status
      FROM app.tenant_domains d
     WHERE d.org_id = v_org_id
     ORDER BY d.is_primary DESC, d.created_at ASC
     LIMIT 1;
  END IF;

  SELECT w.state INTO v_state
    FROM app.workspace_state w
   WHERE w.org_id = v_org_id AND w.kind = 'broker'
   LIMIT 1;

  RETURN jsonb_build_object(
    'org_id', v_org_id,
    'slug', v_slug,
    'name', v_name,
    'trec_broker_license', v_trec,
    'site_theme', v_theme,
    'require_listing_agreement', v_req_agr,
    'custom_domain', v_domain,
    'domain_status', coalesce(v_domain_status, 'active'),
    'workspace_state', v_state
  );
END $$;
