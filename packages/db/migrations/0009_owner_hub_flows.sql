-- ============================================================================
-- Migration 0009: Owner-Centric Executive Hub & End-to-End Stakeholder Flows
--
-- Implements the core cross-stakeholder information flow with the Owner at
-- the center ("served dinner, not how it was made — with 1-click drill-down
-- into the weeds"), connecting Owner <-> PM <-> Tenant <-> Broker:
--   1. app.owner_authorized_signers  (listed signers + single-signer dollar limits)
--   2. app.owner_approval_items      (unified executive decision queue + dual approval)
--   3. app.pm_vendors                (vendor COI insurance expiry hard-gate)
--   4. app.expense_disputes          (Tenant <-> PM finding-by-finding CAM disputes)
--   5. app.tenant_space_requirements (Hand-off #9: Tenant -> Broker lead + proposals)
--   6. app.broker_om_releases        (Confidential OM NDA release + >$10M broker gate)
--   7. Recall support on app.custody_exchanges (recall_reason, recalled_at, certified_by)
-- ============================================================================

-- 1. Recall & Certified Signer columns on app.custody_exchanges
ALTER TABLE app.custody_exchanges
  ADD COLUMN IF NOT EXISTS certified_by TEXT,
  ADD COLUMN IF NOT EXISTS recall_reason TEXT,
  ADD COLUMN IF NOT EXISTS recalled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recalled_by TEXT;

-- Expand custody status check to explicitly include 'recalled'
DO $$
DECLARE
  v_con TEXT;
BEGIN
  SELECT conname INTO v_con
    FROM pg_constraint
   WHERE conrelid = 'app.custody_exchanges'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%sent_to_counterparty%';
  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE app.custody_exchanges DROP CONSTRAINT %I', v_con);
  END IF;
  ALTER TABLE app.custody_exchanges
    ADD CONSTRAINT custody_exchanges_status_check
    CHECK (status IN (
      'prepared_by_pm', 'certified', 'sent_to_counterparty',
      'counterparty_confirmed', 'relied', 'disputed', 'recalled'
    ));
END $$;

-- 2. Owner Authorized Signers & Dollar Approval Limits
CREATE TABLE app.owner_authorized_signers (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  full_name              TEXT NOT NULL,
  title                  TEXT NOT NULL,
  email                  TEXT NOT NULL,
  single_approval_limit_cents BIGINT NOT NULL DEFAULT 5000000, -- $50,000 default
  can_certify_packages   BOOLEAN NOT NULL DEFAULT true,
  can_approve_capex      BOOLEAN NOT NULL DEFAULT true,
  can_appoint_tax_agent  BOOLEAN NOT NULL DEFAULT true,
  active                 BOOLEAN NOT NULL DEFAULT true,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_owner_signers_org ON app.owner_authorized_signers (org_id);
ALTER TABLE app.owner_authorized_signers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.owner_authorized_signers FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_signers_isolation ON app.owner_authorized_signers
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY owner_signers_owner_manage ON app.owner_authorized_signers
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 3. Unified Owner Executive Decision Queue ("Decisions Waiting on You")
CREATE TABLE app.owner_approval_items (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  kind                   TEXT NOT NULL CHECK (kind IN (
    'pm_monthly_package', 'pm_quarterly_certify', 'pm_work_order_capex',
    'tax_appointment', 'tax_settlement', 'attorney_notice',
    'broker_mandate', 'broker_om_release', 'lease_approval'
  )),
  source_stakeholder     TEXT NOT NULL CHECK (source_stakeholder IN (
    'pm', 'broker', 'tenant', 'tax_consultant', 'attorney', 'lender', 'investor', 'owner'
  )),
  property_id            TEXT,
  property_name          TEXT NOT NULL,
  parcel_record_id       TEXT,
  title                  TEXT NOT NULL,
  executive_summary      TEXT NOT NULL,
  amount_cents           BIGINT NOT NULL DEFAULT 0,
  requires_dual_approval BOOLEAN NOT NULL DEFAULT false,
  status                 TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'awaiting_second_signer', 'approved', 'declined', 'recalled'
  )),
  first_signer_name      TEXT,
  first_signed_at        TIMESTAMPTZ,
  second_signer_name     TEXT,
  second_signed_at       TIMESTAMPTZ,
  decision_note          TEXT,
  linked_entity_id       TEXT,
  proof_payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  audit_history          JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_owner_approvals_org ON app.owner_approval_items (org_id, created_at DESC);
ALTER TABLE app.owner_approval_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.owner_approval_items FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_approvals_isolation ON app.owner_approval_items
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY owner_approvals_owner_manage ON app.owner_approval_items
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 4. Property Manager Vendor Registry (COI Insurance Expiry Hard-Gate)
CREATE TABLE app.pm_vendors (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  company_name           TEXT NOT NULL,
  trade                  TEXT NOT NULL,
  contact_name           TEXT NOT NULL,
  email                  TEXT NOT NULL,
  coi_policy_number      TEXT NOT NULL,
  coi_coverage_cents     BIGINT NOT NULL DEFAULT 200000000, -- $2M GL
  coi_expires_on         DATE NOT NULL,
  active                 BOOLEAN NOT NULL DEFAULT true,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_pm_vendors_org ON app.pm_vendors (org_id);
ALTER TABLE app.pm_vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pm_vendors FORCE ROW LEVEL SECURITY;
CREATE POLICY pm_vendors_isolation ON app.pm_vendors
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY pm_vendors_owner_manage ON app.pm_vendors
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 5. Tenant <-> Property Manager Finding-by-Finding Expense / CAM Disputes (Hand-off #8)
CREATE TABLE app.expense_disputes (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id            TEXT NOT NULL,
  property_name          TEXT NOT NULL,
  lease_record_id        TEXT,
  tenant_name            TEXT NOT NULL,
  statement_year         INT NOT NULL DEFAULT 2025,
  title                  TEXT NOT NULL,
  total_disputed_cents   BIGINT NOT NULL DEFAULT 0,
  total_credited_cents   BIGINT NOT NULL DEFAULT 0,
  status                 TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
    'open', 'pm_responded', 'partially_credited', 'resolved', 'withdrawn'
  )),
  findings               JSONB NOT NULL DEFAULT '[]'::jsonb,
  withdrawal_reason      TEXT,
  audit_history          JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_expense_disputes_org ON app.expense_disputes (org_id, created_at DESC);
ALTER TABLE app.expense_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.expense_disputes FORCE ROW LEVEL SECURITY;
CREATE POLICY expense_disputes_isolation ON app.expense_disputes
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY expense_disputes_owner_manage ON app.expense_disputes
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 6. Tenant -> Broker Space Requirements & Broker Proposals (Hand-off #9)
CREATE TABLE app.tenant_space_requirements (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  broker_org_id          UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  tenant_name            TEXT NOT NULL,
  contact_name           TEXT NOT NULL,
  contact_email          TEXT NOT NULL,
  submarket              TEXT NOT NULL,
  asset_class            TEXT NOT NULL DEFAULT 'Industrial',
  min_sf                 INT NOT NULL DEFAULT 25000,
  max_sf                 INT NOT NULL DEFAULT 75000,
  target_rate_psf_cents  BIGINT NOT NULL DEFAULT 1050, -- $10.50/SF NNN
  target_move_in_date    TEXT NOT NULL DEFAULT '2027-03-01',
  requirements_notes     TEXT,
  status                 TEXT NOT NULL DEFAULT 'sent_to_broker' CHECK (status IN (
    'sent_to_broker', 'broker_shortlisting', 'proposals_sent', 'touring', 'converted_to_deal', 'closed'
  )),
  broker_proposals       JSONB NOT NULL DEFAULT '[]'::jsonb,
  converted_deal_id      TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_tenant_space_reqs_org ON app.tenant_space_requirements (org_id, created_at DESC);
CREATE INDEX ix_tenant_space_reqs_broker ON app.tenant_space_requirements (broker_org_id, created_at DESC);
ALTER TABLE app.tenant_space_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tenant_space_requirements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_space_reqs_isolation ON app.tenant_space_requirements
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()));
CREATE POLICY tenant_space_reqs_owner_manage ON app.tenant_space_requirements
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 7. Broker Confidential Sale Memorandum (OM) NDA Releases & >$10M Managing Broker Gate
CREATE TABLE app.broker_om_releases (
  id                      TEXT PRIMARY KEY,
  org_id                  UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  listing_id              TEXT,
  listing_name            TEXT NOT NULL,
  parcel_record_id        TEXT,
  asking_price_cents      BIGINT NOT NULL DEFAULT 0,
  recipient_name          TEXT NOT NULL,
  recipient_firm          TEXT NOT NULL,
  recipient_email         TEXT NOT NULL,
  prepared_by_agent       TEXT NOT NULL,
  nda_accepted            BOOLEAN NOT NULL DEFAULT false,
  nda_accepted_at         TIMESTAMPTZ,
  requires_broker_approval BOOLEAN NOT NULL DEFAULT false,
  status                  TEXT NOT NULL DEFAULT 'awaiting_nda' CHECK (status IN (
    'awaiting_nda', 'awaiting_broker_approval', 'released', 'revoked'
  )),
  approved_by_broker      TEXT,
  approved_at             TIMESTAMPTZ,
  release_token           TEXT NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_broker_om_releases_org ON app.broker_om_releases (org_id, created_at DESC);
ALTER TABLE app.broker_om_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.broker_om_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY broker_om_releases_isolation ON app.broker_om_releases
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY broker_om_releases_owner_manage ON app.broker_om_releases
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- Grants to least-privilege app role
GRANT SELECT, INSERT, UPDATE, DELETE ON
  app.owner_authorized_signers,
  app.owner_approval_items,
  app.pm_vendors,
  app.expense_disputes,
  app.tenant_space_requirements,
  app.broker_om_releases
TO platform_app_rw;

-- ============================================================================
-- IDEMPOTENT GREATER HOUSTON DEMO SEEDS
-- Owner Org:  00000000-0000-4000-8000-000000000002 (Houston Industrial Holdings)
-- Broker Org: 00000000-0000-4000-8000-000000000001 (Bayou Commercial Partners)
-- ============================================================================

INSERT INTO app.owner_authorized_signers (
  id, org_id, full_name, title, email, single_approval_limit_cents,
  can_certify_packages, can_approve_capex, can_appoint_tax_agent
)
VALUES
  (
    'sig_owner_01',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'Victoria Caldwell',
    'Managing Principal & Asset Manager',
    'v.caldwell@houstonindustrial.example',
    5000000, -- $50,000 single-signer limit
    true, true, true
  ),
  (
    'sig_owner_02',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'David Morales',
    'Chief Financial Officer',
    'd.morales@houstonindustrial.example',
    25000000, -- $250,000 single-signer limit
    true, true, true
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.pm_vendors (
  id, org_id, company_name, trade, contact_name, email,
  coi_policy_number, coi_coverage_cents, coi_expires_on
)
VALUES
  (
    'vnd_001',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'Gulf Coast Dock & Hydraulic Co.',
    'Dock Doors & Material Handling',
    'Ray Delgado',
    'dispatch@gulfcoastdock.example',
    'GL-TX-2026-88412',
    500000000,
    '2027-08-31'
  ),
  (
    'vnd_002',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'Bayou Mechanical & Industrial HVAC',
    'HVAC & Chiller Systems',
    'Sandra Kim',
    'service@bayoumech.example',
    'GL-TX-2026-44109',
    500000000,
    '2027-06-15'
  ),
  (
    'vnd_003_expired',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'Apex Roof & Waterproofing (EXPIRED COI)',
    'Roofing & Structure',
    'Greg Tanner',
    'bids@apexroof.example',
    'GL-TX-2024-11022',
    200000000,
    '2025-11-30'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.expense_disputes (
  id, org_id, property_id, property_name, lease_record_id, tenant_name,
  statement_year, title, total_disputed_cents, total_credited_cents, status, findings
)
VALUES (
  'disp_demo_001',
  '00000000-0000-4000-8000-000000000002'::uuid,
  'prop_portway',
  'Portway Logistics Center — Bldg A',
  'lse_2M7K9P4Q8R1VW',
  'Sabine Intermodal Freight LLC',
  2025,
  '2025 Year-End CAM & Operating Expense Reconciliation Audit',
  726900, -- $7,269.00 total disputed
  0,
  'open',
  '[
    {
      "id": "fnd_1",
      "category": "Controllable Expense Cap (5% Non-Cumulative)",
      "disputed_cents": 482000,
      "lease_section": "Section 4.2(b), Page 11",
      "lease_quote": "Tenant''s Pro Rata Share of Controllable Operating Expenses shall not increase by more than five percent (5%) per calendar year on a non-cumulative basis.",
      "tenant_note": "2025 controllable janitorial & landscaping rose 9.4% YoY; excess above 5% cap equals $4,820.00.",
      "status": "open",
      "pm_reply": null,
      "credited_cents": 0
    },
    {
      "id": "fnd_2",
      "category": "Capital Roof Membrane Replacement Excluded from CAM",
      "disputed_cents": 244900,
      "lease_section": "Section 4.4(c), Page 13",
      "lease_quote": "Operating Expenses expressly exclude capital expenditures and structural roof replacements under GAAP.",
      "tenant_note": "Invoice #8841 ($2,449 pro-rata share) for south parapet membrane replacement is a capital item.",
      "status": "open",
      "pm_reply": null,
      "credited_cents": 0
    }
  ]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.owner_approval_items (
  id, org_id, kind, source_stakeholder, property_id, property_name, parcel_record_id,
  title, executive_summary, amount_cents, requires_dual_approval, status, linked_entity_id, proof_payload
)
VALUES
  (
    'apr_demo_q4_pkg',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'pm_quarterly_certify',
    'pm',
    'prop_portway',
    'Portway Logistics Center — Bldg A',
    'par_GKAQ9YCGEMN95',
    'Q4 2026 Certified Rent Roll & Lender Quarterly Package Ready',
    'Property Manager reconciled all 3 Houston assets (96.8% collections, 2.84 yr WALT, zero covenant breaches). Ready for 1-click Owner certification to Northfield Credit & LPs.',
    0,
    false,
    'pending',
    'pkg_demo_001',
    '{"prepared_by":"Marlow Bend Property Services LLC (PM)","source_docs":["Q4 2026 Rent Roll Ledger","HCAD par_GKAQ9YCGEMN95","Loan Covenant Test (DSCR 1.54x >= 1.25x)"],"formula":"calc.walt@1 + calc.debt_sizing@3","busywork_handled":"Reconciled 14 tenant ledger entries, verified 100% tenant COIs, matched bank deposits."}'::jsonb
  ),
  (
    'apr_demo_capex_01',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'pm_work_order_capex',
    'pm',
    'prop_portway',
    'Portway Logistics Center — Bldg A',
    'par_GKAQ9YCGEMN95',
    'CapEx Approval > $2,500 PM Limit: Dock Bays #12–#14 Hydraulic Leveler Overhaul',
    'PM verified Gulf Coast Dock & Hydraulic Co. COI (active through 2027-08-31, $5M GL) and obtained 3 bids. Lowest verified bid is $64,500 (exceeds $50,000 single-signer limit -> requires 2 authorized Owner signers).',
    6450000,
    true,
    'pending',
    'wo_demo_001',
    '{"vendor":"Gulf Coast Dock & Hydraulic Co.","coi_verified":true,"coi_expires":"2027-08-31","bids_compared":3,"pm_limit_cents":250000,"owner_single_limit_cents":5000000}'::jsonb
  ),
  (
    'apr_demo_tax_01',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'tax_appointment',
    'tax_consultant',
    'prop_portway',
    'Portway Logistics Center — Bldg A',
    'par_GKAQ9YCGEMN95',
    'Sign TX Comptroller Form 50-162 Appointment & Authorize §42.26 Equity Protest',
    'Lone Star Commercial Property Tax Advisors assembled 6 Harris County industrial peers showing $1.90M unequal appraisal gap ($44,460/yr est. tax savings). Statutory §41.44 deadline: 2026-05-28.',
    4446000,
    false,
    'pending',
    'tax_demo_001',
    '{"statute":"Texas Tax Code §41.43(b)(3) & §42.26(a)(3)","hcad_assessed_cents":1680000000,"proposed_cents":1490000000,"peer_count":6,"deadline":"2026-05-28"}'::jsonb
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_space_requirements (
  id, org_id, broker_org_id, tenant_name, contact_name, contact_email,
  submarket, asset_class, min_sf, max_sf, target_rate_psf_cents, target_move_in_date,
  requirements_notes, status
)
VALUES (
  'req_demo_001',
  '00000000-0000-4000-8000-000000000002'::uuid,
  '00000000-0000-4000-8000-000000000001'::uuid,
  'Sabine Intermodal Freight LLC',
  'Anselm Quirke (CFO)',
  'a.quirke@sabinefreight.example',
  'Port of Houston / Ship Channel',
  'Industrial',
  60000,
  95000,
  1025,
  '2027-06-01',
  'Expansion cross-dock distribution facility; requires 32ft+ clear height, ESFR sprinklers, and 1.5-acre trailer drop yard.',
  'sent_to_broker'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.broker_om_releases (
  id, org_id, listing_id, listing_name, parcel_record_id, asking_price_cents,
  recipient_name, recipient_firm, recipient_email, prepared_by_agent,
  nda_accepted, nda_accepted_at, requires_broker_approval, status, release_token
)
VALUES (
  'omr_demo_001',
  '00000000-0000-4000-8000-000000000001'::uuid,
  'lst_portway',
  'Portway Logistics Center — Bldg A',
  'par_GKAQ9YCGEMN95',
  1920000000, -- $19.2M (> $10M -> requires Managing Broker approval)
  'Leopold Arkwright',
  'Harrowgate Capital LLC',
  'l.arkwright@harrowgate.example',
  'Elena Castellanos (Sales Agent)',
  true,
  now(),
  true,
  'awaiting_broker_approval',
  'omtok_portway_harrowgate_2026'
)
ON CONFLICT (id) DO NOTHING;
