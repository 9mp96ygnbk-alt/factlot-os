-- ============================================================================
-- Migration 0015: Clean Unified Houston CRE Demo Story, Distinct Tax Firm Org,
--                 Demo .example Domain & TREC Demo License Hygiene, and
--                 Packet Event Hash-Chain Columns
-- ============================================================================

-- 1. Ensure Distinct Demo Orgs, Fictional .example Domain & Explicit Demo License Format
UPDATE app.organizations
   SET name = 'Bayou Commercial Partners',
       trec_broker_license = 'TREC Demo #900000-DEMO',
       trec_iabs_url = '/api/v1/broker/public-site/iabs?slug=bayou-commercial',
       updated_at = now()
 WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;

UPDATE app.organizations
   SET name = 'Gulf Coast Industrial Holdings LLC',
       updated_at = now()
 WHERE id = '00000000-0000-4000-8000-000000000002'::uuid;

INSERT INTO app.organizations (
  id, slug, name, kind, primary_market, state_code, trec_broker_license, site_theme, require_listing_agreement
)
VALUES (
  '00000000-0000-4000-8000-000000000003'::uuid,
  'bayou-tax-advisors',
  'Bayou Property Tax Advisors LLC',
  'tax_firm',
  'houston-tx',
  'TX',
  NULL,
  'portfolio',
  false
)
ON CONFLICT (id) DO UPDATE
  SET name = EXCLUDED.name,
      kind = EXCLUDED.kind,
      updated_at = now();

UPDATE app.tenant_domains
   SET hostname = 'bayoucommercial.example',
       verification_status = 'active',
       verified_at = COALESCE(verified_at, now())
 WHERE org_id = '00000000-0000-4000-8000-000000000001'::uuid;

-- 2. Add SHA-256 Hash-Chain Columns to app.packet_events
ALTER TABLE app.packet_events
  ADD COLUMN IF NOT EXISTS prev_event_hash TEXT,
  ADD COLUMN IF NOT EXISTS event_hash TEXT;

-- 3. Reset Cached Demo Workspace JSONB State so Fresh Unified 4-Deal Story Hydrates
DELETE FROM app.workspace_state
 WHERE org_id IN (
   '00000000-0000-4000-8000-000000000001'::uuid,
   '00000000-0000-4000-8000-000000000002'::uuid,
   '00000000-0000-4000-8000-000000000003'::uuid
 );

-- 4. One-Time Clean Reset of Pre-Deep-Dive Demo Packets (then Immediately Re-Lock Immutability Triggers)
DROP TRIGGER IF EXISTS trg_packet_events_immutable ON app.packet_events;
DROP TRIGGER IF EXISTS trg_packet_versions_immutable ON app.packet_versions;

DELETE FROM app.packet_events
 WHERE org_id IN (
   '00000000-0000-4000-8000-000000000001'::uuid,
   '00000000-0000-4000-8000-000000000002'::uuid,
   '00000000-0000-4000-8000-000000000003'::uuid
 )
    OR packet_id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

DELETE FROM app.packet_recipients
 WHERE org_id IN (
   '00000000-0000-4000-8000-000000000001'::uuid,
   '00000000-0000-4000-8000-000000000002'::uuid,
   '00000000-0000-4000-8000-000000000003'::uuid
 )
    OR packet_id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

DELETE FROM app.packet_versions
 WHERE org_id IN (
   '00000000-0000-4000-8000-000000000001'::uuid,
   '00000000-0000-4000-8000-000000000002'::uuid,
   '00000000-0000-4000-8000-000000000003'::uuid
 )
    OR packet_id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

DELETE FROM app.packets
 WHERE org_id IN (
   '00000000-0000-4000-8000-000000000001'::uuid,
   '00000000-0000-4000-8000-000000000002'::uuid,
   '00000000-0000-4000-8000-000000000003'::uuid
 )
    OR id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

CREATE TRIGGER trg_packet_versions_immutable
  BEFORE UPDATE OR DELETE ON app.packet_versions
  FOR EACH ROW
  EXECUTE FUNCTION app.forbid_immutable_mutation();

CREATE TRIGGER trg_packet_events_immutable
  BEFORE UPDATE OR DELETE ON app.packet_events
  FOR EACH ROW
  EXECUTE FUNCTION app.forbid_immutable_mutation();

-- 5. Purge E2E Test Artifacts & Duplicate Rows From Demo Orgs Only
DELETE FROM app.owner_mandates
 WHERE org_id IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid)
    OR broker_org_id = '00000000-0000-4000-8000-000000000001'::uuid;

DELETE FROM app.tenant_space_requirements
 WHERE org_id IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid)
    OR broker_org_id = '00000000-0000-4000-8000-000000000001'::uuid;

DELETE FROM app.investor_lois
 WHERE org_id IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid);

DELETE FROM app.broker_om_releases
 WHERE org_id IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid);

DELETE FROM app.broker_comparables
 WHERE org_id IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid);

DELETE FROM app.leads
 WHERE org_id IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid);

DELETE FROM app.owner_approval_items
 WHERE org_id = '00000000-0000-4000-8000-000000000002'::uuid;

DELETE FROM app.property_work_orders
 WHERE org_id = '00000000-0000-4000-8000-000000000002'::uuid;

DELETE FROM app.expense_disputes
 WHERE org_id = '00000000-0000-4000-8000-000000000002'::uuid;

DELETE FROM app.tax_protest_cases
 WHERE org_id = '00000000-0000-4000-8000-000000000002'::uuid;

DELETE FROM app.custody_exchanges
 WHERE org_id = '00000000-0000-4000-8000-000000000002'::uuid;

-- 6. Re-Seed One Coherent Unified-Story Record Per Workflow (Real Owner-Withheld HCAD Parcels)

INSERT INTO app.owner_mandates (
  id, org_id, broker_org_id, property_id, property_name, record_id,
  mandate_type, target_brokerage, notes, status,
  commission_schedule_json, term_months, starts_on, expires_on, signed_by_name, signed_at
)
VALUES (
  '00000000-0000-4000-8000-000000000101'::uuid,
  '00000000-0000-4000-8000-000000000002'::uuid,
  '00000000-0000-4000-8000-000000000001'::uuid,
  'prop_portway',
  'Portway Logistics Center — Bldg A',
  'par_BDHND3J3CFSFE',
  'investment_disposition',
  'Bayou Commercial Partners',
  'Exclusive Disposition & Suite 200 Lease-Up Mandate ($23,040,000 target BPO; 162,288 SF 2023 tilt-wall at 500 N Sam Houston Pkwy W; Suite 100 leased to Sabine River Industrial Supply).',
  'active',
  '{"fee_bps":200,"cooperating_split_bps":100,"estimated_fee_usd":460800}'::jsonb,
  12,
  '2026-11-26',
  '2027-11-25',
  'Claire Beaumont, Managing Director',
  '2026-11-26T16:30:00Z'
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
  'Gulf Coast Cold Logistics LLC',
  'Mateo Alvarez (VP Supply Chain)',
  'm.alvarez@gulfcoastcold-demo.example',
  'North Beltway 8 / Port Feeder',
  'Industrial',
  85000,
  100000,
  1075,
  '2027-04-01',
  'Evaluating Suite 200 (93,888 SF) at Portway Logistics Center — Bldg A; requires 32ft clear height, ESFR sprinklers, and 18 dock-high doors.',
  'sent_to_broker'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.investor_lois (
  id, org_id, listing_id, listing_slug, listing_name, parcel_record_id,
  investor_name, investor_firm, investor_email, offer_type,
  offer_price_cents, earnest_money_cents, financing_type,
  diligence_days, feasibility_days, closing_days,
  cooperating_broker_firm, cooperating_broker_name, cooperating_broker_license,
  notes, status
)
VALUES (
  'loi_demo_portway_01',
  '00000000-0000-4000-8000-000000000001'::uuid,
  'lst_portway',
  'portway-logistics-bldg-a',
  'Portway Logistics Center — Bldg A',
  'par_BDHND3J3CFSFE',
  'Claire Sterling',
  'Sunbelt Industrial Income REIT',
  'c.sterling@sunbeltreit-demo.example',
  'acquisition',
  2280000000, -- $22,800,000 against $23,040,000 asking BPO
  25000000,   -- $250,000 earnest money
  'All-Cash / Unencumbered Closing',
  45,
  45,
  30,
  'Brazos Institutional Realty Advisors',
  'Grant Holloway',
  'TREC Demo #641200-DEMO',
  'Pinned to Portway Disposition Offering & Sabine Suite 100 Tenant-Certified Estoppel v2 ($62,500 deposit).',
  'under_review'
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
  'par_BDHND3J3CFSFE',
  2304000000, -- $23,040,000 (> $10M -> requires Managing Broker approval)
  'Leopold Arkwright',
  'Harrowgate Industrial Partners LLC',
  'l.arkwright@harrowgate-demo.example',
  'Elena Castellanos (Senior Office Leasing Advisor, Sales Agent)',
  true,
  '2026-12-04T15:20:00Z',
  true,
  'awaiting_broker_approval',
  'omtok_portway_harrowgate_2026'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.broker_comparables (
  id, org_id, comp_kind, parcel_record_id, property_name, address, submarket, county,
  asset_class, area_sf, area_basis, transaction_date, sale_price_cents, price_psf_cents,
  cap_rate_bps, buyer_or_tenant, seller_or_landlord, provenance_label, source_citation, checked_by_name, notes
)
VALUES
  (
    'cmp_demo_ind_01',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'sale',
    NULL,
    'Beltway North Cross-Dock I',
    '780 N Sam Houston Pkwy W, Houston, TX 77067',
    'North Beltway 8 / Port Feeder',
    'Harris',
    'Industrial',
    155000,
    'rentable',
    '2026-09-18',
    2232000000,
    14400,
    615,
    'Sunbelt Industrial Income REIT',
    'North Beltway Logistics LP',
    'reported',
    'Seller''s Broker Closing Abstract Q3 2026 (Texas non-disclosure)',
    NULL,
    '32ft clear, 95% NNN leased across 2 suites.'
  ),
  (
    'cmp_demo_ind_02',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'sale',
    NULL,
    'Greenspoint Intermodal Distribution II',
    '16150 Aldine Westfield Rd, Houston, TX 77032',
    'North Beltway 8 / Greenspoint',
    'Harris',
    'Industrial',
    168000,
    'rentable',
    '2026-08-05',
    2343600000,
    13950,
    635,
    'Gulf Coast Logistics Fund IV',
    'Aldine Industrial Holdings LLC',
    'checked_by_person',
    'Redacted Commercial Closing Settlement Statement (ALTA) in Bayou Commercial prior deal file',
    'Marcus Vance, CCIM, SIOR',
    '32ft clear, 92% NNN leased 2-suite tilt-wall.'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.custody_exchanges (
  id, org_id, property_id, property_name, parcel_record_id, kind, title,
  counterparty_name, counterparty_email, tenant_name, lease_record_id,
  facts, merkle_root, package_digest, share_token, status, reliances
)
VALUES (
  'pkg_demo_001',
  '00000000-0000-4000-8000-000000000002'::uuid,
  'prop_portway',
  'Portway Logistics Center — Bldg A',
  'par_BDHND3J3CFSFE',
  'estoppel',
  'Suite 100 Tenant Lease Estoppel (v2) — Sabine River Industrial Supply, Inc.',
  'Gulf Coast Bank — Commercial Real Estate Lending',
  'dchen@gulfcoastbank-demo.example',
  'Sabine River Industrial Supply, Inc.',
  'lse_7K4M9P2Q8R1VW',
  '[
    {"predicate":"parcel.record_id","subject":"Portway Logistics Center — Bldg A","value":"par_BDHND3J3CFSFE","as_of":"2026-11-19"},
    {"predicate":"lease.monthly_base_rent_cents","subject":"Sabine River Industrial Supply, Inc. (Suite 100 · 68,400 SF)","value":5415000,"expiration":"2031-06-30","source":"Industrial Lease §3 + First Amendment"},
    {"predicate":"lease.security_deposit_cents","subject":"Sabine River Industrial Supply, Inc. (Suite 100)","value":6250000,"as_of":"2026-11-19","source":"First Amendment §4 (2024-09-01)"},
    {"predicate":"lease.no_landlord_default","subject":"Sabine River Industrial Supply, Inc. (Suite 100)","value":true,"as_of":"2026-11-19"}
  ]'::jsonb,
  '5f84b2c1d7e04a8c3f6215e9d4a0b8c7e1f234567890abcdef1234567890abcd',
  'sha256:4a12e8f9c3b7105d8e2390a1f4c6b7e8d90123456789abcdef0123456789cdef',
  'tok_portway_estoppel_2026',
  'relied',
  '[{"relier_name":"Derek Chen, SVP CRE Lending (Gulf Coast Bank)","relier_role":"lender","verified_at":"2026-11-20T17:10:00Z","merkle_verified":true,"decision":"rely","note":"Verified Tenant CFO certification on v2 ($62,500 cash deposit) and HCAD par_BDHND3J3CFSFE for $13.8M senior refinancing"}]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.property_work_orders (
  id, org_id, property_id, property_name, lease_record_id, tenant_name,
  category, priority, title, description, estimated_cost_cents, status, created_by_role
)
VALUES
  (
    'wo_demo_001',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'prop_portway',
    'Portway Logistics Center — Bldg A',
    'lse_7K4M9P2Q8R1VW',
    'Sabine River Industrial Supply, Inc.',
    'dock_door',
    'high',
    'Suite 100 Dock Leveler #6 Hydraulic Seal Replacement',
    'Tenant reported slow lift pressure on Bay 6 hydraulic dock leveler; PM vendor quoted same-day seal replacement.',
    385000,
    'in_progress',
    'tenant'
  ),
  (
    'wo_demo_002',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'prop_energy',
    'West Loop Corporate Plaza',
    'lse_6T1Y4U7I2O5PQ',
    'Lone Star Maritime Engineering',
    'coi_insurance',
    'normal',
    '2027 Annual Certificate of Insurance (COI) Renewal',
    'Automated 30-day COI expiration alert generated by FactLot PM desk; awaiting updated $5M umbrella endorsement.',
    0,
    'open',
    'pm'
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
  'lse_7K4M9P2Q8R1VW',
  'Sabine River Industrial Supply, Inc.',
  2025,
  '2025 Year-End CAM & Operating Expense Reconciliation Audit (Resolved Prior to Nov 2026 Estoppel v2)',
  482000,
  482000,
  'resolved',
  '[
    {
      "id": "fnd_1",
      "category": "Controllable Expense Cap (5% Non-Cumulative)",
      "disputed_cents": 482000,
      "lease_section": "Section 4.2(b), Page 11",
      "lease_quote": "Tenant''s Pro Rata Share of Controllable Operating Expenses shall not increase by more than five percent (5%) per calendar year on a non-cumulative basis.",
      "tenant_note": "2025 controllable janitorial & landscaping rose 9.4% YoY; excess above 5% cap equals $4,820.00.",
      "status": "credit_approved",
      "pm_reply": "Verified 5% non-cumulative cap under §4.2(b); $4,820.00 credit posted to October 2026 rent statement.",
      "credited_cents": 482000
    }
  ]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tax_protest_cases (
  id, org_id, consultant_org_id, consultant_firm, property_id, property_name, parcel_record_id, tax_year, county,
  notice_delivered_date, protest_deadline, assessed_value_cents, proposed_value_cents,
  estimated_savings_cents, effective_tax_rate_pct, building_sf, status, arb_hearing_date, notes
)
VALUES (
  'tax_demo_001',
  '00000000-0000-4000-8000-000000000002'::uuid,
  '00000000-0000-4000-8000-000000000003'::uuid,
  'Bayou Property Tax Advisors LLC',
  'prop_energy',
  'West Loop Corporate Plaza',
  'par_FJ8GKHHG6WZ2G',
  2026,
  'Harris',
  '2026-04-17',
  '2026-12-18',
  1999528100, -- $19,995,281 HCAD 2026 certified roll
  1469979600, -- $14,699,796 §42.26(a)(3) comparable median
  12073706,   -- $120,737.06/yr est. savings at 2.28% tax rate
  2.2800,
  113299,
  'protest_filed',
  '2026-12-18',
  'Pending 2026 Tex. Tax Code Ch. 42 district-court unequal-appraisal pretrial settlement conference (cause timely filed following July 2026 ARB order) & 2027 roll baseline prep against 5 real Harris County office peers.'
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
    'par_BDHND3J3CFSFE',
    'Q4 2026 Certified Rent Roll & Lender Quarterly Package Ready',
    'Property Manager reconciled all 3 Houston assets (100% in-place collections, Sabine Suite 100 Estoppel v2 relied upon by Gulf Coast Bank). Ready for 1-click Owner certification.',
    0,
    false,
    'pending',
    'pkg_demo_001',
    '{"prepared_by":"Marlow Bend Property Services LLC (PM)","source_docs":["Q4 2026 Rent Roll Ledger","HCAD par_BDHND3J3CFSFE","Sabine Suite 100 Estoppel v2"],"formula":"calc.walt@1 + calc.direct_cap@1","busywork_handled":"Reconciled tenant ledger entries, verified 100% tenant COIs, matched bank deposits."}'::jsonb
  ),
  (
    'apr_demo_capex_01',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'pm_work_order_capex',
    'pm',
    'prop_portway',
    'Portway Logistics Center — Bldg A',
    'par_BDHND3J3CFSFE',
    'CapEx Approval > $2,500 PM Limit: Suite 200 Make-Ready Dock Leveler Package',
    'PM verified Gulf Coast Dock & Hydraulic Co. COI (active through 2027-08-31, $5M GL) and obtained 3 bids for Suite 200 lease-up readiness. Lowest verified bid is $64,500 (requires 2 authorized Owner signers).',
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
    'prop_energy',
    'West Loop Corporate Plaza',
    'par_FJ8GKHHG6WZ2G',
    'Authorize 2026 Ch. 42 §42.26 Pretrial Settlement Target & 2027 Form 50-162 Renewal',
    'Bayou Property Tax Advisors LLC (TDLR Demo #00042-DEMO) benchmarked 5 real Harris County office peers showing a $5.30M unequal-appraisal gap ($14,699,796 median vs $19,995,281 2026 roll; est. $120,737/yr tax savings).',
    12073706,
    false,
    'pending',
    'tax_demo_001',
    '{"statute":"Tex. Tax Code §§41.43(b)(3) & 42.26(a)(3)","hcad_assessed_cents":1999528100,"proposed_cents":1469979600,"peer_count":5,"review_date":"2026-12-18"}'::jsonb
  )
ON CONFLICT (id) DO NOTHING;
