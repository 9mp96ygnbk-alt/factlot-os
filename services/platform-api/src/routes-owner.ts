/**
 * Owner / Asset Manager OS + Integer-Cent Rent Ledger (0052) + Live CRE Platform Bridge.
 *
 * Connects Owner portfolios directly to:
 *  - Multi-tenant PostgreSQL 17 RLS (`app.properties`, `app.leases`, `app.tax_files`, `app.exchange_links`)
 *  - Live GCP Public Record Backbone (`cre-record-public`: 5-yr HCAD roll, taxing units, commercial tenants)
 *  - Deterministic `@factlot/calc` engines (`walt`, `camReconciliation`, `rules_tx_property_tax_protest_deadline`)
 *  - RFC 6962 Merkle-hashed FactLot Custody Packages (`cre-custody-exchange`)
 *  - Bidirectional Owner -> Broker Deal OS mandate handoff
 */
import { Hono } from "hono";
import type { DbPool } from "@factlot-platform/db";
import { withOrg } from "@factlot-platform/db";
import { hasPermission, mintRecordId, factlotDigest } from "@factlot-platform/contracts";
import { camReconciliation, walt } from "@factlot/calc";
import { runToolAsync, leafHash, merkleRoot } from "@factlot/tools";
import { STATUTORY_NOTICES } from "@factlot-platform/guardrails";
import type { AuthContext } from "./auth.ts";
import { guardMutation, guardWorkspaceRead } from "./rbac-policy.ts";
import {
  DEMO_BROKER_ORG_ID,
  DEMO_OWNER_ORG_ID,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
  type WorkspaceRequestContext,
} from "./workspace-store.ts";

export interface OwnerProperty {
  id: string;
  parcel_record_id: string;
  name: string;
  address: string;
  city: string;
  county: string;
  submarket: string;
  asset_class: string;
  building_sf: number;
  area_basis?: "gross" | "rentable";
  occupied_sf: number;
  appraised_value_cents?: number | null;
  reported_market_value_cents?: number | null;
  value_basis?: "cad_appraised_roll" | "reported_estimate" | "unreported";
  market_value_cents: number;
  debt_balance_cents: number;
  annual_opex_cents: number;
  tax_rate_pct: number;
  tax_status: "Monitoring 2026" | "Notice Review" | "Protest Filed" | "Settled";
  entered_fields?: string[];
  hcad_live?: {
    apn: string | null;
    county_name: string | null;
    latest_value: number | null;
    taxing_unit_count: number;
    values: Array<{ tax_year: number; value_type: string; land: number | null; improvement: number | null; total: number | null }>;
  };
}

export interface OwnerLease {
  id: string;
  lease_record_id: string;
  property_id: string;
  tenant_name: string;
  tenant_email?: string | null;
  suite_label: string;
  rentable_sf: number;
  area_basis?: "rentable" | "usable" | "gross";
  lease_type: "NNN" | "FSG" | "Modified Gross";
  commencement_on: string;
  rent_commencement_on?: string | null;
  occupancy_on?: string | null;
  expiration_on: string;
  next_option_notice_on: string | null;
  renewal_options?: string | null;
  opex_base_year?: number | null;
  expense_stop_psf_cents?: number | null;
  guarantor_name?: string | null;
  base_rent_cents_mo: number;
  security_deposit_cents: number;
  billed_ytd_cents: number;
  collected_ytd_cents: number;
  pro_rata_share_bps: number;
  cam_cap_pct_bps: number;
  provenance_label?: "reported" | "checked_by_person" | "extracted";
  checked_by_name?: string | null;
  source_ref: string;
  entered_fields?: string[];
  post_signing?: {
    ti_allowance_cents?: number | null;
    tdlr_tabs_required?: boolean;
    tdlr_tabs_number?: string | null;
    ras_inspection_on?: string | null;
    commencement_memo_signed_on?: string | null;
    deposit_refund_due_on?: string | null;
  };
  status: "active" | "notice" | "expiring_soon";
}

export interface CertifiedCustodyItem {
  id: string;
  kind: "estoppel" | "rent_roll" | "expense_reconciliation";
  property_id: string;
  property_name: string;
  title: string;
  counterparty: string;
  merkle_root: string;
  package_digest: string;
  fact_count: number;
  status: "certified" | "sent_for_signature" | "relied";
  created_at: string;
}

export interface OwnerBrokerMandate {
  id: string;
  property_id: string;
  parcel_record_id: string;
  title: string;
  submarket: string;
  asset_class: string;
  mandate_type: "Leasing Exclusive" | "Investment Disposition" | "Refinance Advisory";
  volume: number;
  fee: number;
  noi_annual: number;
  walt_years: number;
  stage: "prospecting" | "touring" | "contract" | "closed";
  created_at: string;
}

interface WorkspaceState {
  orgName: string;
  properties: OwnerProperty[];
  leases: OwnerLease[];
  custody: CertifiedCustodyItem[];
  mandates: OwnerBrokerMandate[];
  hcadHydratedAt: number;
}

function createInitialWorkspace(): WorkspaceState {
  return {
    orgName: "Gulf Coast Industrial Holdings LLC",
    hcadHydratedAt: 0,
    properties: [
      {
        id: "prop_portway",
        parcel_record_id: "par_BDHND3J3CFSFE",
        name: "Portway Logistics Center — Bldg A",
        address: "500 N Sam Houston Pkwy W",
        city: "Houston, TX 77067",
        county: "Harris",
        submarket: "North Beltway 8 / Port Feeder",
        asset_class: "Industrial",
        building_sf: 162288,
        area_basis: "rentable",
        occupied_sf: 68400,
        appraised_value_cents: 2022207200, // $20,222,072 HCAD 2026 roll
        reported_market_value_cents: 2304000000, // $23,040,000 stabilized BPO
        value_basis: "reported_estimate",
        market_value_cents: 2304000000,
        debt_balance_cents: 1380000000, // $13.8M senior loan (Gulf Coast Bank)
        annual_opex_cents: 45440600, // $454,406 ($2.80/SF NNN recoverable)
        tax_rate_pct: 2.34,
        tax_status: "Monitoring 2026",
      },
      {
        id: "prop_energy",
        parcel_record_id: "par_FJ8GKHHG6WZ2G",
        name: "West Loop Corporate Plaza",
        address: "1510 W Loop S",
        city: "Houston, TX 77027",
        county: "Harris",
        submarket: "Galleria / West Loop",
        asset_class: "Office",
        building_sf: 113299,
        area_basis: "rentable",
        occupied_sf: 64799,
        appraised_value_cents: 1999528100, // $19,995,281 HCAD 2026 roll
        value_basis: "cad_appraised_roll",
        market_value_cents: 1999528100,
        debt_balance_cents: 1120000000, // $11.2M
        annual_opex_cents: 104235000, // $1,042,350
        tax_rate_pct: 2.28,
        tax_status: "Protest Filed",
      },
      {
        id: "prop_riveroaks",
        parcel_record_id: "par_PBREYYN9ER3SX",
        name: "Town & Country Retail Pavilion",
        address: "701 Town and Country Way",
        city: "Houston, TX 77024",
        county: "Harris",
        submarket: "Memorial / Town & Country",
        asset_class: "Retail",
        building_sf: 35108,
        area_basis: "rentable",
        occupied_sf: 22708,
        appraised_value_cents: 1741762700, // $17,417,627 HCAD 2026 roll
        value_basis: "cad_appraised_roll",
        market_value_cents: 1741762700,
        debt_balance_cents: 950000000, // $9.5M
        annual_opex_cents: 42129600, // $421,296
        tax_rate_pct: 2.21,
        tax_status: "Monitoring 2026",
      },
    ],
    leases: [
      {
        id: "l_1",
        lease_record_id: "lse_7K4M9P2Q8R1VW",
        property_id: "prop_portway",
        tenant_name: "Sabine River Industrial Supply, Inc.",
        tenant_email: "c.morales@sabineindustrial-demo.example",
        suite_label: "Suite 100",
        rentable_sf: 68400,
        area_basis: "rentable",
        lease_type: "NNN",
        commencement_on: "2022-07-01",
        rent_commencement_on: "2022-07-01",
        expiration_on: "2031-06-30",
        next_option_notice_on: "2030-09-30",
        renewal_options: "Two (2) 5-year renewal options at 95% FMV (270 days prior written notice)",
        base_rent_cents_mo: 5415000, // $54,150/mo ($9.50/SF/yr NNN)
        security_deposit_cents: 6250000, // $62,500 per First Amendment §4 & Estoppel v2
        billed_ytd_cents: 64980000,
        collected_ytd_cents: 64980000,
        pro_rata_share_bps: 4215, // 68,400 / 162,288 SF = 42.15%
        cam_cap_pct_bps: 500,
        provenance_label: "checked_by_person",
        checked_by_name: "Claire Beaumont, Managing Director",
        source_ref: "Industrial Lease (2022-05-18) + First Amendment (2024-09-01) · Tenant Estoppel v2 Certified",
        status: "active",
      },
      {
        id: "l_3",
        lease_record_id: "lse_3D8F1G6H2J9KL",
        property_id: "prop_energy",
        tenant_name: "Permian Basin Midstream Partners",
        suite_label: "Suites 600–800",
        rentable_sf: 42600,
        area_basis: "rentable",
        lease_type: "FSG",
        commencement_on: "2022-06-01",
        expiration_on: "2029-05-31",
        next_option_notice_on: "2028-08-31",
        base_rent_cents_mo: 10827500, // $30.50/SF FSG
        security_deposit_cents: 21655000,
        billed_ytd_cents: 129930000,
        collected_ytd_cents: 129930000,
        pro_rata_share_bps: 3760,
        cam_cap_pct_bps: 400,
        source_ref: "Office Lease p.7 · Rev 1",
        status: "active",
      },
      {
        id: "l_4",
        lease_record_id: "lse_6T1Y4U7I2O5PQ",
        property_id: "prop_energy",
        tenant_name: "Lone Star Maritime Engineering",
        suite_label: "Suite 500",
        rentable_sf: 22199,
        area_basis: "rentable",
        lease_type: "FSG",
        commencement_on: "2021-09-01",
        expiration_on: "2027-08-31",
        next_option_notice_on: "2027-02-28",
        base_rent_cents_mo: 5642200,
        security_deposit_cents: 11284400,
        billed_ytd_cents: 67706400,
        collected_ytd_cents: 67706400,
        pro_rata_share_bps: 1959,
        cam_cap_pct_bps: 500,
        provenance_label: "checked_by_person",
        checked_by_name: "Claire Beaumont, Managing Director",
        source_ref: "Lease Abstract p.3 · Checked against signed lease",
        status: "expiring_soon",
      },
      {
        id: "l_5",
        lease_record_id: "lse_4W9E2R5T8Y1UI",
        property_id: "prop_riveroaks",
        tenant_name: "Memorial Artisan Brasserie",
        suite_label: "Corner Pad A",
        rentable_sf: 11200,
        area_basis: "rentable",
        lease_type: "NNN",
        commencement_on: "2024-04-01",
        expiration_on: "2034-03-31",
        next_option_notice_on: "2033-06-30",
        base_rent_cents_mo: 4480000, // $48.00/SF NNN
        security_deposit_cents: 8960000,
        billed_ytd_cents: 53760000,
        collected_ytd_cents: 53760000,
        pro_rata_share_bps: 3190,
        cam_cap_pct_bps: 500,
        source_ref: "Retail Lease p.5 · Rev 1",
        status: "active",
      },
      {
        id: "l_6",
        lease_record_id: "lse_8A3S6D9F2G5HJ",
        property_id: "prop_riveroaks",
        tenant_name: "Bayou Bespoke Atelier & Gallery",
        suite_label: "Suites 110–125",
        rentable_sf: 11508,
        area_basis: "rentable",
        lease_type: "NNN",
        commencement_on: "2023-07-01",
        expiration_on: "2031-06-30",
        next_option_notice_on: "2030-09-30",
        base_rent_cents_mo: 4507300, // $47.00/SF NNN
        security_deposit_cents: 9014600,
        billed_ytd_cents: 54087600,
        collected_ytd_cents: 54087600,
        pro_rata_share_bps: 3278,
        cam_cap_pct_bps: 450,
        source_ref: "Retail Lease p.6 · Rev 1",
        status: "active",
      },
    ],
    custody: [
      {
        id: "pkg_demo_001",
        kind: "estoppel",
        property_id: "prop_portway",
        property_name: "Portway Logistics Center — Bldg A",
        title: "Suite 100 Tenant Lease Estoppel v2 — Sabine River Industrial Supply, Inc.",
        counterparty: "Gulf Coast Bank — Commercial Real Estate Lending",
        merkle_root: "sha256:9f84b2c1d7e04a8c3f6215e9d4a0b8c7e1f234567890abcdef1234567890abcd",
        package_digest: "sha256:4a12e8f9c3b7105d8e2390a1f4c6b7e8d90123456789abcdef0123456789cdef",
        fact_count: 12,
        status: "relied",
        created_at: "2026-11-20T17:10:00Z",
      },
    ],
    mandates: [],
  };
}

function createInitialOwnerWorkspaceForOrg(ctx: WorkspaceRequestContext): WorkspaceState {
  if (ctx.isDemo || !ctx.org || ctx.orgId === DEMO_OWNER_ORG_ID) {
    return createInitialWorkspace();
  }
  return {
    orgName: ctx.org.name,
    hcadHydratedAt: 0,
    properties: [],
    leases: [],
    custody: [],
    mandates: [],
  };
}

export function createOwnerRoutes(opts: {
  appPool: DbPool | null;
  custodyServiceUrl?: string;
  recordPublicUrl?: string;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
  getAuth: (c: { req: { raw: Request } }) => Promise<AuthContext | null>;
}) {
  const r = new Hono();
  const custodyUrl = (
    opts.custodyServiceUrl ??
    process.env.CUSTODY_SERVICE_URL ??
    "https://exchange.factlot.com"
  ).replace(/\/+$/, "");
  const recordUrl = (
    opts.recordPublicUrl ??
    process.env.RECORD_PUBLIC_URL ??
    "https://record.factlot.com"
  ).replace(/\/+$/, "");

  async function loadOwnerWs(c: { req: { raw: Request } }) {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });
    const workspace = await loadWorkspaceState(opts.appPool, ctx.orgId, "owner", () =>
      createInitialOwnerWorkspaceForOrg(ctx),
    );
    return { ctx, workspace };
  }

  async function fetchLiveHcadParcel(recordId: string) {
    try {
      const res = await fetch(`${recordUrl}/app?op=parcel&record_id=${encodeURIComponent(recordId)}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      const j = (await res.json()) as {
        result?: {
          parcel?: {
            record_id?: string;
            apn?: string;
            address?: string;
            city?: string;
            county_name?: string;
            property_type?: string;
            building_area_sf?: number;
          };
          values?: Array<{ tax_year: number; value_type: string; land: number | null; improvement: number | null; total: number | null }>;
          taxing_units?: { items?: unknown[] };
        };
      };
      const d = j.result;
      if (!d?.parcel) return null;
      const marketVals = (d.values ?? []).filter((v) => v.value_type === "market");
      const vals = (marketVals.length ? marketVals : d.values ?? []).slice(0, 5);
      return {
        parcel: d.parcel,
        hcad_live: {
          apn: d.parcel.apn ?? null,
          county_name: d.parcel.county_name ?? "Harris",
          latest_value: vals[0]?.total ?? null,
          taxing_unit_count: (d.taxing_units?.items ?? []).length,
          values: vals,
        },
      };
    } catch {
      return null;
    }
  }

  async function hydrateHcadIfStale(workspace: WorkspaceState) {
    if (Date.now() - workspace.hcadHydratedAt < 5 * 60 * 1000 && workspace.hcadHydratedAt > 0) return false;
    const uniqueRids = [...new Set(workspace.properties.map((p) => p.parcel_record_id).filter(Boolean))];
    if (!uniqueRids.length) {
      workspace.hcadHydratedAt = Date.now();
      return false;
    }
    const fetched = await Promise.all(uniqueRids.map(async (rid) => [rid, await fetchLiveHcadParcel(rid)] as const));
    const map = new Map(fetched);
    for (const p of workspace.properties) {
      const hit = map.get(p.parcel_record_id);
      if (hit?.hcad_live) p.hcad_live = hit.hcad_live;
    }
    workspace.hcadHydratedAt = Date.now();
    return true;
  }

  function buildWorkspaceResponse(workspace: WorkspaceState, ctx?: WorkspaceRequestContext) {
    const asOf = new Date().toISOString().slice(0, 10);
    const totalSf = workspace.properties.reduce((s, p) => s + p.building_sf, 0);
    const occupiedSf = workspace.properties.reduce((s, p) => s + p.occupied_sf, 0);
    const totalValueCents = workspace.properties.reduce((s, p) => s + p.market_value_cents, 0);
    const totalDebtCents = workspace.properties.reduce((s, p) => s + p.debt_balance_cents, 0);
    const monthlyRentCents = workspace.leases.reduce((s, l) => s + l.base_rent_cents_mo, 0);
    const annualRentCents = monthlyRentCents * 12;
    const annualOpexCents = workspace.properties.reduce((s, p) => s + p.annual_opex_cents, 0);
    const nnnRecoveriesCents = Math.round(annualOpexCents * 0.62);
    const annualNoiCents = annualRentCents + nnnRecoveriesCents - annualOpexCents;
    const billedYtdCents = workspace.leases.reduce((s, l) => s + l.billed_ytd_cents, 0);
    const collectedYtdCents = workspace.leases.reduce((s, l) => s + l.collected_ytd_cents, 0);

    // Deterministic WALT via @factlot/calc
    let waltAreaYears = 0;
    let waltRentYears = 0;
    let waltFormula = "calc.walt@1";
    if (workspace.leases.length > 0) {
      const leaseInputs = workspace.leases.map((l) => ({
        id: l.lease_record_id,
        expiration_date: l.expiration_on,
        area_sf: Math.max(1, l.rentable_sf),
        annual_rent: Math.max(1, (l.base_rent_cents_mo * 12) / 100),
      }));
      const wArea = walt({ as_of: asOf, weight_by: "area", leases: leaseInputs });
      const wRent = walt({ as_of: asOf, weight_by: "rent", leases: leaseInputs });
      waltAreaYears = wArea.value.walt_years;
      waltRentYears = wRent.value.walt_years;
      waltFormula = `${wArea.formula.id}@${wArea.formula.version}`;
    }

    // Lease Expiration Rollover Ladder by Year
    const rolloverMap = new Map<number, { year: number; sf: number; annual_rent_cents: number; lease_count: number }>();
    for (const l of workspace.leases) {
      const yr = Number(l.expiration_on.slice(0, 4)) || 2027;
      const entry = rolloverMap.get(yr) ?? { year: yr, sf: 0, annual_rent_cents: 0, lease_count: 0 };
      entry.sf += l.rentable_sf;
      entry.annual_rent_cents += l.base_rent_cents_mo * 12;
      entry.lease_count += 1;
      rolloverMap.set(yr, entry);
    }
    const rollover = [...rolloverMap.values()].sort((a, b) => a.year - b.year);

    // Enrich each property with explicit leased vs. occupied rollups and CAD appraised vs. reported value basis (T21, T22, T24, T25)
    const properties = workspace.properties.map((p) => {
      const pLeases = workspace.leases.filter((l) => l.property_id === p.id);
      const leasedRentableSf = pLeases.reduce((s, l) => s + l.rentable_sf, 0);
      const physicalOccupiedSf = p.occupied_sf > 0 ? Math.min(p.building_sf || p.occupied_sf, p.occupied_sf) : leasedRentableSf;
      const pMonthlyRent = pLeases.reduce((s, l) => s + l.base_rent_cents_mo, 0);
      const pAnnualNoi = pMonthlyRent * 12 - Math.round(p.annual_opex_cents * 0.38);
      const cadAppraisedCents =
        p.hcad_live?.latest_value != null
          ? Math.round(Number(p.hcad_live.latest_value) * 100)
          : p.appraised_value_cents ?? null;
      const effectiveValCents = p.reported_market_value_cents ?? p.market_value_cents ?? cadAppraisedCents ?? 0;
      const valueBasis =
        p.reported_market_value_cents != null
          ? "reported_estimate"
          : cadAppraisedCents != null || p.value_basis === "cad_appraised_roll"
            ? "cad_appraised_roll"
            : p.market_value_cents > 0
              ? "reported_estimate"
              : "unreported";
      const ltvPct = effectiveValCents > 0 ? Number(((p.debt_balance_cents / effectiveValCents) * 100).toFixed(1)) : 0;
      const capRatePct = effectiveValCents > 0 ? Number(((pAnnualNoi / effectiveValCents) * 100).toFixed(2)) : 0;
      return {
        ...p,
        area_basis: p.area_basis ?? "gross",
        leased_rentable_sf: leasedRentableSf,
        leased_pct: p.building_sf > 0 ? Number(((Math.min(p.building_sf, leasedRentableSf) / p.building_sf) * 100).toFixed(1)) : 0,
        occupied_sf: physicalOccupiedSf,
        occupancy_pct: p.building_sf > 0 ? Number(((physicalOccupiedSf / p.building_sf) * 100).toFixed(1)) : 0,
        appraised_value_cents: cadAppraisedCents,
        market_value_cents: effectiveValCents,
        value_basis: valueBasis,
        active_leases: pLeases.length,
        monthly_base_rent_cents: pMonthlyRent,
        annual_noi_cents: pAnnualNoi,
        ltv_pct: ltvPct,
        implied_yield_on_basis_pct: capRatePct,
        implied_cap_rate_pct: capRatePct,
      };
    });

    // Multi-year property tax protest history across years (outcome, consultant fee, net saving)
    const taxHistory = [
      {
        tax_year: 2026,
        property_id: "prop_energy",
        property_name: "West Loop Corporate Plaza",
        parcel_record_id: "par_FJ8GKHHG6WZ2G",
        noticed_value_cents: 1999528100,
        settled_value_cents: 1749994000,
        reduction_cents: 249534100,
        gross_tax_saved_cents: 6188446,
        consultant_fee_cents: 1547112,
        net_saving_cents: 4641334,
        outcome: "Ch. 42 §42.26 Pretrial Target ($17.50M Median Benchmark · Active)",
      },
      {
        tax_year: 2025,
        property_id: "prop_energy",
        property_name: "West Loop Corporate Plaza",
        parcel_record_id: "par_FJ8GKHHG6WZ2G",
        noticed_value_cents: 2064000000,
        settled_value_cents: 1885000000,
        reduction_cents: 179000000,
        gross_tax_saved_cents: 4439200,
        consultant_fee_cents: 1109800,
        net_saving_cents: 3329400,
        outcome: "ARB Agreed Final Order (Settled · 25% Contingency)",
      },
      {
        tax_year: 2025,
        property_id: "prop_portway",
        property_name: "Portway Logistics Center — Bldg A",
        parcel_record_id: "par_BDHND3J3CFSFE",
        noticed_value_cents: 2115000000,
        settled_value_cents: 1968000000,
        reduction_cents: 147000000,
        gross_tax_saved_cents: 3439800,
        consultant_fee_cents: 859950,
        net_saving_cents: 2579850,
        outcome: "Informal HCAD Settlement (§41.43 Equity Grid)",
      },
      {
        tax_year: 2024,
        property_id: "prop_portway",
        property_name: "Portway Logistics Center — Bldg A",
        parcel_record_id: "par_BDHND3J3CFSFE",
        noticed_value_cents: 1980000000,
        settled_value_cents: 1860000000,
        reduction_cents: 120000000,
        gross_tax_saved_cents: 2808000,
        consultant_fee_cents: 702000,
        net_saving_cents: 2106000,
        outcome: "ARB Hearing Reduction (Settled)",
      },
    ];

    // Automated Critical Alerts: Renewal Option Notice Dates, Lease Expirations & Vendor COI Insurance
    const nowMs = Date.now();
    const alerts: Array<{
      id: string;
      kind: "option_notice" | "lease_expiration" | "vendor_insurance" | "tax_deadline";
      severity: "urgent" | "warning" | "info";
      due_on: string;
      days_until: number;
      title: string;
      detail: string;
    }> = [];

    for (const l of workspace.leases) {
      if (l.next_option_notice_on && /^\d{4}-\d{2}-\d{2}$/.test(l.next_option_notice_on)) {
        const days = Math.round((Date.parse(l.next_option_notice_on) - nowMs) / 86_400_000);
        if (days <= 540) {
          alerts.push({
            id: `al_opt_${l.id}`,
            kind: "option_notice",
            severity: days <= 90 ? "urgent" : "warning",
            due_on: l.next_option_notice_on,
            days_until: days,
            title: `Option Notice Deadline · ${l.tenant_name} (${l.suite_label})`,
            detail: `${l.rentable_sf.toLocaleString()} SF lease option notice window closes ${l.next_option_notice_on}.`,
          });
        }
      }
      if (l.expiration_on && /^\d{4}-\d{2}-\d{2}$/.test(l.expiration_on)) {
        const days = Math.round((Date.parse(l.expiration_on) - nowMs) / 86_400_000);
        if (days <= 540) {
          alerts.push({
            id: `al_exp_${l.id}`,
            kind: "lease_expiration",
            severity: days <= 180 ? "urgent" : "warning",
            due_on: l.expiration_on,
            days_until: days,
            title: `Lease Expiration · ${l.tenant_name} (${l.suite_label})`,
            detail: `${l.rentable_sf.toLocaleString()} SF ($${(l.base_rent_cents_mo / 100).toLocaleString()}/mo) expires ${l.expiration_on}.`,
          });
        }
      }
    }
    alerts.push(
      {
        id: "al_coi_hvac",
        kind: "vendor_insurance",
        severity: "urgent",
        due_on: "2026-12-31",
        days_until: Math.round((Date.parse("2026-12-31") - nowMs) / 86_400_000),
        title: "Vendor COI Renewal Due · Gulfstream Mechanical HVAC Services",
        detail: "$2M General Liability & Workers' Comp Certificate of Insurance expires 2026-12-31 on West Loop Corporate Plaza.",
      },
      {
        id: "al_tax_2027",
        kind: "tax_deadline",
        severity: "info",
        due_on: "2027-05-15",
        days_until: Math.round((Date.parse("2027-05-15") - nowMs) / 86_400_000),
        title: "2027 Texas Property Tax Protest Deadline (Tex. Tax Code §41.44)",
        detail: "Statutory May 15 (or 30 days post-HCAD notice) protest deadline across 2 Harris County assets.",
      },
    );
    alerts.sort((a, b) => a.days_until - b.days_until);

    return {
      ok: true,
      org_id: ctx?.orgId ?? DEMO_OWNER_ORG_ID,
      is_demo: ctx?.isDemo ?? true,
      persisted: Boolean(opts.appPool),
      org_name: workspace.orgName,
      as_of: asOf,
      backbone_connected: true,
      summary: {
        property_count: workspace.properties.length,
        lease_count: workspace.leases.length,
        total_sf: totalSf,
        occupied_sf: occupiedSf,
        occupancy_pct: totalSf > 0 ? Number(((occupiedSf / totalSf) * 100).toFixed(1)) : 0,
        total_market_value_cents: totalValueCents,
        total_debt_cents: totalDebtCents,
        portfolio_ltv_pct: totalValueCents > 0 ? Number(((totalDebtCents / totalValueCents) * 100).toFixed(1)) : 0,
        monthly_base_rent_cents: monthlyRentCents,
        annual_noi_cents: annualNoiCents,
        implied_cap_rate_pct: totalValueCents > 0 ? Number(((annualNoiCents / totalValueCents) * 100).toFixed(2)) : 0,
        collection_rate_pct: billedYtdCents > 0 ? Number(((collectedYtdCents / billedYtdCents) * 100).toFixed(2)) : 100,
        delinquency_cents: Math.max(0, billedYtdCents - collectedYtdCents),
        walt_area_years: Number(waltAreaYears.toFixed(2)),
        walt_rent_years: Number(waltRentYears.toFixed(2)),
        walt_formula: waltFormula,
        cumulative_net_tax_savings_cents: taxHistory.reduce((s, t) => s + t.net_saving_cents, 0),
        active_alerts_count: alerts.length,
      },
      properties,
      leases: workspace.leases,
      rollover,
      tax_history: taxHistory,
      alerts,
      custody_packages: workspace.custody,
      shared_mandates: workspace.mandates,
    };
  }

  async function requireAuth(c: { req: { raw: Request }; json: (b: unknown, s?: number) => Response }) {
    const auth = await opts.getAuth(c);
    if (!auth) return { error: c.json({ ok: false, error: "Unauthorized" }, 401) as Response };
    if (!opts.appPool) return { error: c.json({ ok: false, error: "Platform database not configured" }, 503) as Response };
    return { auth, pool: opts.appPool };
  }

  // =========================================================================
  // LIVE CONNECTED OWNER WORKSPACE API (Bridges GCP Public Records, Calc,
  // Custody Exchange & Broker Deal OS)
  // =========================================================================

  r.get("/workspace", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm"],
      surfaceLabel: "Owner Asset OS",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const updated = await hydrateHcadIfStale(workspace);
    if (updated && !ctx.isDemo) await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json(buildWorkspaceResponse(workspace, ctx));
  });

  /**
   * Single-Source-of-Truth Rent Roll Import (`POST /workspace/import-rent-roll`).
   * Accepts Yardi Voyager, AppFolio, or standard Excel CSV headers (or JSON rows), updates
   * `workspace.leases` and reconciles `occupied_sf`, `calc.walt@1`, rollover ladder, alerts,
   * and NOI across every Owner screen automatically!
   */
  r.post("/workspace/import-rent-roll", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "owner.rent_ledger.write",
      actionLabel: "import rent roll",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      csv_text?: string;
      source_system?: "yardi" | "appfolio" | "excel_csv";
      replace_for_property_id?: string;
      rows?: Array<Record<string, unknown>>;
    };

    let parsedRows: Array<Record<string, unknown>> = Array.isArray(b.rows) ? b.rows : [];
    if (!parsedRows.length && typeof b.csv_text === "string" && b.csv_text.trim()) {
      const lines = b.csv_text.trim().split(/\r?\n/).filter((ln) => ln.trim());
      if (lines.length >= 2) {
        const splitCsvLine = (line: string): string[] => {
          const out: string[] = [];
          let cur = "";
          let inQ = false;
          for (let i = 0; i < line.length; i++) {
            const ch = line[i]!;
            if (ch === '"') {
              inQ = !inQ;
            } else if (ch === "," && !inQ) {
              out.push(cur.trim());
              cur = "";
            } else {
              cur += ch;
            }
          }
          out.push(cur.trim());
          return out;
        };
        const headers = splitCsvLine(lines[0]!).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""));
        parsedRows = lines.slice(1).map((ln) => {
          const vals = splitCsvLine(ln);
          const row: Record<string, unknown> = {};
          headers.forEach((h, i) => {
            row[h] = vals[i] ?? "";
          });
          return row;
        });
      }
    }

    if (!parsedRows.length) {
      return c.json({ ok: false, error: "Provide csv_text (Yardi / AppFolio / Excel CSV) or rows array." }, 400);
    }

    const cleanMoneyCents = (v: unknown): number => {
      const n = Number(String(v ?? "0").replace(/[$,\s]/g, ""));
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
    };
    const cleanInt = (v: unknown): number => {
      const n = Number(String(v ?? "0").replace(/[,\s]/g, ""));
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
    };

    const sourceLabel =
      b.source_system === "yardi"
        ? "Yardi Voyager Rent Roll Import"
        : b.source_system === "appfolio"
          ? "AppFolio Commercial Rent Roll Import"
          : "Excel / CSV Rent Roll Import";

    const importedLeases: OwnerLease[] = [];
    for (const rRow of parsedRows.slice(0, 200)) {
      const tenantName = String(rRow.tenant ?? rRow.tenant_name ?? rRow.occupant ?? rRow.resident ?? "").trim();
      if (!tenantName || /^vacant$/i.test(tenantName)) continue;

      const propHint = String(rRow.property_id ?? rRow.property ?? rRow.property_name ?? rRow.building ?? "").trim();
      const matchedProp =
        workspace.properties.find(
          (p) =>
            p.id === propHint ||
            p.parcel_record_id === propHint ||
            (propHint && p.name.toLowerCase().includes(propHint.toLowerCase())),
        ) ?? workspace.properties[0];
      if (!matchedProp) continue;

      const suiteLabel = String(rRow.suite ?? rRow.suite_label ?? rRow.unit ?? "Suite 100").trim();
      const rentableSf = Math.max(1, cleanInt(rRow.rentable_sf ?? rRow.sqft ?? rRow.sf ?? rRow.area_sf ?? 1000));
      const monthlyRentCents =
        rRow.monthly_rent !== undefined || rRow.monthly_base_rent !== undefined || rRow.base_rent_mo !== undefined
          ? cleanMoneyCents(rRow.monthly_rent ?? rRow.monthly_base_rent ?? rRow.base_rent_mo)
          : rRow.annual_rent_psf !== undefined
            ? Math.round((Number(String(rRow.annual_rent_psf).replace(/[$,\s]/g, "")) * rentableSf * 100) / 12)
            : 0;
      const depositCents = cleanMoneyCents(rRow.security_deposit ?? rRow.deposit ?? 0);
      const startOn = String(rRow.lease_start ?? rRow.commencement_on ?? rRow.move_in ?? "2025-01-01").trim();
      const endOn = String(rRow.lease_end ?? rRow.expiration_on ?? rRow.lease_to ?? "2030-12-31").trim();
      const optNotice = String(rRow.option_notice_on ?? rRow.next_option_notice_on ?? "").trim() || null;
      const rawType = String(rRow.lease_type ?? "NNN").toUpperCase();
      const leaseType: OwnerLease["lease_type"] = rawType.includes("FSG")
        ? "FSG"
        : rawType.includes("MOD")
          ? "Modified Gross"
          : "NNN";

      const proRataBps =
        matchedProp.building_sf > 0 ? Math.min(10000, Math.round((rentableSf / matchedProp.building_sf) * 10000)) : 0;
      const daysToExp = Math.round((Date.parse(endOn) - Date.now()) / 86_400_000);

      importedLeases.push({
        id: `lse_imp_${Date.now().toString(36)}_${importedLeases.length}`,
        lease_record_id: mintRecordId("lease"),
        property_id: matchedProp.id,
        tenant_name: tenantName,
        tenant_email: rRow.tenant_email ? String(rRow.tenant_email).trim() : null,
        suite_label: suiteLabel,
        rentable_sf: rentableSf,
        area_basis: "rentable",
        lease_type: leaseType,
        commencement_on: /^\d{4}-\d{2}-\d{2}$/.test(startOn) ? startOn : "2025-01-01",
        expiration_on: /^\d{4}-\d{2}-\d{2}$/.test(endOn) ? endOn : "2030-12-31",
        next_option_notice_on: optNotice && /^\d{4}-\d{2}-\d{2}$/.test(optNotice) ? optNotice : null,
        base_rent_cents_mo: monthlyRentCents,
        security_deposit_cents: depositCents,
        billed_ytd_cents: monthlyRentCents * 11,
        collected_ytd_cents: monthlyRentCents * 11,
        pro_rata_share_bps: proRataBps,
        cam_cap_pct_bps: 500,
        provenance_label: "extracted",
        source_ref: `${sourceLabel} (${new Date().toISOString().slice(0, 10)})`,
        status: daysToExp <= 365 ? "expiring_soon" : "active",
      });
    }

    if (!importedLeases.length) {
      return c.json({ ok: false, error: "No occupied tenant rows found in rent roll payload." }, 400);
    }

    if (b.replace_for_property_id) {
      workspace.leases = [
        ...workspace.leases.filter((l) => l.property_id !== b.replace_for_property_id),
        ...importedLeases,
      ];
    } else {
      // Upsert by (property_id, suite_label) so re-importing the same rent roll reconciles cleanly without duplicates!
      const incomingKeys = new Set(importedLeases.map((l) => `${l.property_id}::${l.suite_label.toLowerCase()}`));
      workspace.leases = [
        ...workspace.leases.filter((l) => !incomingKeys.has(`${l.property_id}::${l.suite_label.toLowerCase()}`)),
        ...importedLeases,
      ];
    }

    // Reconcile every property's occupied_sf directly from the single-source rent roll!
    for (const p of workspace.properties) {
      const leasedSf = workspace.leases
        .filter((l) => l.property_id === p.id)
        .reduce((s, l) => s + l.rentable_sf, 0);
      p.occupied_sf = Math.min(p.building_sf || leasedSf, leasedSf);
    }

    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json(
      {
        ok: true,
        imported_count: importedLeases.length,
        source_system: b.source_system ?? "excel_csv",
        workspace: buildWorkspaceResponse(workspace, ctx),
      },
      201,
    );
  });

  /** 1-Click Portable Owner Portfolio Export (`GET /workspace/export`). */
  r.get("/workspace/export", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner"],
      surfaceLabel: "Owner Portfolio Data Export",
    });
    if (!check.ok) return c.json(check.body, check.status);
    return c.json({
      ok: true,
      schema: "factlot.workspace_export.owner.v1",
      exported_at: new Date().toISOString(),
      continuity_attestation: {
        lock_in_free: true,
        offline_verifier_package: "@factlot/tools (Apache-2.0)",
        signing_key_scope: "sender_organization_keypair",
      },
      portfolio: buildWorkspaceResponse(workspace, ctx),
    });
  });

  r.post("/workspace/claim", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "owner.portfolio.write",
      actionLabel: "add property to Owner portfolio",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      record_id?: string;
      name?: string;
      address?: string;
      asset_class?: string;
      building_sf?: number;
      occupied_sf?: number;
      market_value_dollars?: number;
      debt_balance_dollars?: number;
      annual_opex_dollars?: number;
      tax_rate_pct?: number;
    };
    const rid = (b.record_id ?? "").trim();
    if (!rid) return c.json({ ok: false, error: "record_id is required" }, 400);

    const existing = workspace.properties.find((p) => p.parcel_record_id === rid && (!b.address || p.address === b.address));
    if (existing) return c.json({ ok: true, already_claimed: true, workspace: buildWorkspaceResponse(workspace, ctx) });

    const live = await fetchLiveHcadParcel(rid);
    const liveP = live?.parcel;
    const enteredFields = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined && (b as Record<string, unknown>)[k] !== "");

    // ZERO invented $8.5M market value, ZERO invented 45,000 SF, ZERO invented 92% occupancy or 55% debt! (T21, F1)
    const cadRollDollars = live?.hcad_live?.latest_value != null ? Number(live.hcad_live.latest_value) : null;
    const reportedValDollars =
      b.market_value_dollars !== undefined && Number(b.market_value_dollars) > 0 ? Number(b.market_value_dollars) : null;
    const sf =
      b.building_sf !== undefined && Number(b.building_sf) > 0
        ? Math.round(Number(b.building_sf))
        : liveP?.building_area_sf && Number(liveP.building_area_sf) > 0
          ? Math.round(Number(liveP.building_area_sf))
          : 0;
    const occSf =
      b.occupied_sf !== undefined && Number(b.occupied_sf) >= 0 ? Math.round(Number(b.occupied_sf)) : 0;
    const appraisedCents = cadRollDollars !== null ? Math.round(cadRollDollars * 100) : null;
    const reportedCents = reportedValDollars !== null ? Math.round(reportedValDollars * 100) : null;

    const newProp: OwnerProperty = {
      id: `prop_${Date.now()}`,
      parcel_record_id: rid,
      name: (b.name ?? "").trim() || liveP?.address || `Property (${rid})`,
      address: (b.address ?? "").trim() || liveP?.address || "",
      city: liveP?.city ? `${liveP.city}, TX` : "Houston, TX",
      county: liveP?.county_name || "Harris",
      submarket: liveP?.county_name ? `${liveP.county_name} County` : "Greater Houston",
      asset_class: ((b.asset_class ?? "").trim() || liveP?.property_type || "Commercial").replace(/_/g, " "),
      building_sf: sf,
      area_basis: "gross",
      occupied_sf: occSf,
      appraised_value_cents: appraisedCents,
      reported_market_value_cents: reportedCents,
      value_basis: reportedCents !== null ? "reported_estimate" : appraisedCents !== null ? "cad_appraised_roll" : "unreported",
      market_value_cents: reportedCents ?? appraisedCents ?? 0,
      debt_balance_cents:
        b.debt_balance_dollars !== undefined && Number(b.debt_balance_dollars) >= 0
          ? Math.round(Number(b.debt_balance_dollars) * 100)
          : 0,
      annual_opex_cents:
        b.annual_opex_dollars !== undefined && Number(b.annual_opex_dollars) >= 0
          ? Math.round(Number(b.annual_opex_dollars) * 100)
          : 0,
      tax_rate_pct: b.tax_rate_pct !== undefined && Number(b.tax_rate_pct) >= 0 ? Number(b.tax_rate_pct) : 0,
      tax_status: "Monitoring 2026",
      entered_fields: enteredFields,
      hcad_live: live?.hcad_live,
    };
    workspace.properties.unshift(newProp);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json({ ok: true, claimed_property: newProp, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  r.post("/workspace/leases", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "owner.rent_ledger.write",
      actionLabel: "add lease to rent roll",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      tenant_name?: string;
      tenant_email?: string;
      suite_label?: string;
      rentable_sf?: number;
      area_basis?: "rentable" | "usable" | "gross";
      lease_type?: "NNN" | "FSG" | "Modified Gross";
      commencement_on?: string;
      rent_commencement_on?: string;
      occupancy_on?: string;
      expiration_on?: string;
      next_option_notice_on?: string;
      renewal_options?: string;
      opex_base_year?: number;
      expense_stop_psf_dollars?: number;
      guarantor_name?: string;
      monthly_rent_dollars?: number;
      security_deposit_dollars?: number;
      billed_ytd_dollars?: number;
      collected_ytd_dollars?: number;
      cam_cap_pct?: number;
      ti_allowance_dollars?: number;
      checked_by_name?: string;
      source_citation?: string;
    };
    const prop = b.property_id
      ? workspace.properties.find((p) => p.id === b.property_id)
      : workspace.properties[0];
    if (!prop) return c.json({ ok: false, error: "Select a valid property_id first" }, 400);

    const tenant = (b.tenant_name ?? "").trim();
    if (!tenant) return c.json({ ok: false, error: "tenant_name is required" }, 400);

    const sf = Number(b.rentable_sf);
    if (!Number.isFinite(sf) || sf <= 0) {
      return c.json({ ok: false, error: "Positive rentable_sf is required (blank fields are never filled with defaults)." }, 400);
    }
    if (b.monthly_rent_dollars === undefined || b.monthly_rent_dollars === null || Number(b.monthly_rent_dollars) < 0 || !Number.isFinite(Number(b.monthly_rent_dollars))) {
      return c.json({ ok: false, error: "Explicit monthly_rent_dollars (>= 0) is required." }, 400);
    }
    const commencementOn = String(b.commencement_on ?? "").trim();
    const expirationOn = String(b.expiration_on ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(commencementOn) || !/^\d{4}-\d{2}-\d{2}$/.test(expirationOn)) {
      return c.json({ ok: false, error: "commencement_on and expiration_on (YYYY-MM-DD) are required." }, 400);
    }
    if (expirationOn < commencementOn) {
      return c.json({ ok: false, error: "expiration_on cannot precede commencement_on." }, 400);
    }

    const enteredFields = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined && (b as Record<string, unknown>)[k] !== "");
    const monthlyCents = Math.round(Number(b.monthly_rent_dollars) * 100);
    const depositCents =
      b.security_deposit_dollars !== undefined && Number.isFinite(Number(b.security_deposit_dollars))
        ? Math.max(0, Math.round(Number(b.security_deposit_dollars) * 100))
        : 0;
    const billedCents =
      b.billed_ytd_dollars !== undefined && Number.isFinite(Number(b.billed_ytd_dollars))
        ? Math.max(0, Math.round(Number(b.billed_ytd_dollars) * 100))
        : 0;
    const collectedCents =
      b.collected_ytd_dollars !== undefined && Number.isFinite(Number(b.collected_ytd_dollars))
        ? Math.max(0, Math.round(Number(b.collected_ytd_dollars) * 100))
        : 0;
    const tiCents =
      b.ti_allowance_dollars !== undefined && Number.isFinite(Number(b.ti_allowance_dollars))
        ? Math.max(0, Math.round(Number(b.ti_allowance_dollars) * 100))
        : null;

    const checkedBy = (b.checked_by_name ?? "").trim() || null;
    const citation = (b.source_citation ?? "").trim();
    const provenanceLabel = checkedBy && citation ? "checked_by_person" : "reported";
    const sourceRef =
      checkedBy && citation
        ? `Checked by ${checkedBy} against ${citation}`
        : citation
          ? `Reported (${citation})`
          : `Reported by ${ctx.displayName || ctx.role}`;

    const newLease: OwnerLease = {
      id: `l_${Date.now()}`,
      lease_record_id: mintRecordId("lease"),
      property_id: prop.id,
      tenant_name: tenant,
      tenant_email: (b.tenant_email ?? "").trim().toLowerCase() || null,
      suite_label: (b.suite_label ?? "").trim(),
      rentable_sf: Math.round(sf),
      area_basis: b.area_basis && ["rentable", "usable", "gross"].includes(b.area_basis) ? b.area_basis : "rentable",
      lease_type: b.lease_type && ["NNN", "FSG", "Modified Gross"].includes(b.lease_type) ? b.lease_type : "NNN",
      commencement_on: commencementOn,
      rent_commencement_on: b.rent_commencement_on && /^\d{4}-\d{2}-\d{2}$/.test(b.rent_commencement_on) ? b.rent_commencement_on : null,
      occupancy_on: b.occupancy_on && /^\d{4}-\d{2}-\d{2}$/.test(b.occupancy_on) ? b.occupancy_on : null,
      expiration_on: expirationOn,
      next_option_notice_on:
        b.next_option_notice_on && /^\d{4}-\d{2}-\d{2}$/.test(b.next_option_notice_on) ? b.next_option_notice_on : null,
      renewal_options: (b.renewal_options ?? "").trim() || null,
      opex_base_year: b.opex_base_year ? Number(b.opex_base_year) : null,
      expense_stop_psf_cents:
        b.expense_stop_psf_dollars !== undefined ? Math.round(Number(b.expense_stop_psf_dollars) * 100) : null,
      guarantor_name: (b.guarantor_name ?? "").trim() || null,
      base_rent_cents_mo: monthlyCents,
      security_deposit_cents: depositCents,
      billed_ytd_cents: billedCents,
      collected_ytd_cents: collectedCents,
      pro_rata_share_bps: prop.building_sf > 0 ? Math.min(10000, Math.round((sf / prop.building_sf) * 10000)) : 0,
      cam_cap_pct_bps: b.cam_cap_pct !== undefined ? Math.round(Number(b.cam_cap_pct) * 100) : 0,
      provenance_label: provenanceLabel,
      checked_by_name: checkedBy,
      source_ref: sourceRef,
      entered_fields: enteredFields,
      post_signing: {
        ti_allowance_cents: tiCents,
        tdlr_tabs_required: Boolean(tiCents !== null && tiCents >= 5_000_000),
        tdlr_tabs_number: null,
        ras_inspection_on: null,
        commencement_memo_signed_on: null,
        deposit_refund_due_on: null,
      },
      status: "active",
    };
    workspace.leases.unshift(newLease);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json({ ok: true, lease: newLease, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  r.post("/workspace/payments", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "owner.rent_ledger.write",
      actionLabel: "record lease payment",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as { lease_id?: string; amount_cents?: number };
    const lease = workspace.leases.find((l) => l.id === b.lease_id || l.lease_record_id === b.lease_id);
    if (!lease) return c.json({ ok: false, error: "Lease not found" }, 404);
    const amt = Math.max(0, Math.round(Number(b.amount_cents || 0)));
    lease.collected_ytd_cents += amt;
    if (lease.collected_ytd_cents > lease.billed_ytd_cents) {
      lease.billed_ytd_cents = lease.collected_ytd_cents;
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json({ ok: true, lease, workspace: buildWorkspaceResponse(workspace, ctx) });
  });

  // ---- Deterministic CAM / NNN Reconciliation Engine (@factlot/calc) ----
  r.post("/cam/reconcile", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      year?: number;
      pro_rata_share?: number;
      actual_occupancy?: number;
      cap_rate?: number;
      prior_year_controllable_share?: number;
      admin_fee_rate?: number;
      estimates_paid?: number;
      expenses?: {
        taxes?: number;
        insurance?: number;
        utilities?: number;
        janitorial?: number;
        repairs?: number;
        management?: number;
      };
    };
    const ex = b.expenses ?? {};
    const share = Math.min(1, Math.max(0.001, Number(b.pro_rata_share ?? 0.34)));
    const actualOcc = Math.min(1, Math.max(0.5, Number(b.actual_occupancy ?? 0.88)));
    const capRate = Math.max(0, Number(b.cap_rate ?? 0.05));
    const adminRate = Math.max(0, Number(b.admin_fee_rate ?? 0.1));
    const estimates = Math.max(0, Number(b.estimates_paid ?? 92000));

    const calc = camReconciliation({
      year: Number(b.year ?? 2026),
      pro_rata_share: share,
      expenses: [
        { category: "Property Taxes", amount: Number(ex.taxes ?? 145000), controllable: false, recoverable: true, variable: false, admin_fee_applies: false },
        { category: "Property Insurance", amount: Number(ex.insurance ?? 48000), controllable: false, recoverable: true, variable: false, admin_fee_applies: false },
        { category: "Utilities", amount: Number(ex.utilities ?? 62000), controllable: false, recoverable: true, variable: true, admin_fee_applies: true },
        { category: "Janitorial & Porter", amount: Number(ex.janitorial ?? 54000), controllable: true, recoverable: true, variable: true, admin_fee_applies: true },
        { category: "Repairs, HVAC & Landscaping", amount: Number(ex.repairs ?? 72000), controllable: true, recoverable: true, variable: false, admin_fee_applies: true },
        { category: "Property Management", amount: Number(ex.management ?? 42000), controllable: true, recoverable: true, variable: true, admin_fee_applies: false },
      ],
      gross_up: { actual_occupancy: actualOcc, target_occupancy: 0.95 },
      structure: { type: "net" },
      cap: {
        method: "year_over_year",
        rate: capRate,
        reference_amount: Number(b.prior_year_controllable_share ?? Math.round(share * 155000)),
      },
      admin_fee: { rate: adminRate, applied: "after_cap", capped: false },
      estimates_paid: estimates,
    });

    return c.json({
      ok: true,
      formula: `${calc.formula.id}@${calc.formula.version}`,
      result: calc.value,
      steps: calc.steps,
      warnings: calc.warnings,
    });
  });

  // ---- Texas Statutory Protest & Equity Readiness Check ----
  r.post("/tax/protest-check", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      tax_year?: number;
      notice_delivered_date?: string;
      assessed_value?: number;
      effective_tax_rate_pct?: number;
      peer_median_psf?: number;
      building_sf?: number;
    };
    const assessed = Number(b.assessed_value);
    if (!Number.isFinite(assessed) || assessed <= 0) {
      return c.json(
        {
          ok: false,
          code: "MISSING_ASSESSED_VALUE",
          error: "Explicit positive assessed_value is required (FactLot never substitutes a default assessed value).",
        },
        400,
      );
    }
    const taxYear = Number(b.tax_year ?? new Date().getUTCFullYear());
    const noticeDate =
      typeof b.notice_delivered_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.notice_delivered_date)
        ? b.notice_delivered_date
        : undefined;
    const outcome = await runToolAsync("rules_tx_property_tax_protest_deadline", {
      tax_year: taxYear,
      ...(noticeDate ? { notice_delivered_date: noticeDate } : {}),
    });
    const hasTaxRate = b.effective_tax_rate_pct !== undefined && Number(b.effective_tax_rate_pct) > 0;
    const taxRate = hasTaxRate ? Number(b.effective_tax_rate_pct) / 100 : null;
    const estAnnualTax = taxRate !== null ? Math.round(assessed * taxRate) : null;
    const peerTarget = b.peer_median_psf && b.building_sf ? Math.round(b.peer_median_psf * b.building_sf) : null;
    const potentialTaxDelta =
      peerTarget && taxRate !== null && assessed > peerTarget ? Math.round((assessed - peerTarget) * taxRate) : null;

    return c.json({
      ok: true,
      deadline: outcome.ok ? outcome.result : null,
      estimated_annual_tax: estAnnualTax,
      peer_implied_value: peerTarget,
      potential_annual_tax_delta: potentialTaxDelta,
      notice: STATUTORY_NOTICES.texasTaxProtest,
    });
  });

  // ---- Seal RFC 6962 Merkle Packet (F11 Fix: Estoppels carry ONLY a single tenant's lease + deposit, never co-tenants!) ----
  r.post("/exchanges/certify", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "owner.rent_ledger.certify",
      actionLabel: "seal rent roll or estoppel packet",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      lease_id?: string;
      kind?: "estoppel" | "rent_roll" | "expense_reconciliation";
      counterparty?: string;
      counterparty_email?: string;
    };
    const prop = workspace.properties.find((p) => p.id === b.property_id) ?? workspace.properties[0];
    if (!prop) return c.json({ ok: false, error: "Property not found" }, 404);
    const propLeases = workspace.leases.filter((l) => l.property_id === prop.id);
    const kind = b.kind || "rent_roll";
    const asOf = new Date().toISOString().slice(0, 10);

    let targetLease: OwnerLease | null = null;
    if (kind === "estoppel") {
      targetLease =
        (b.lease_id
          ? propLeases.find((l) => l.id === b.lease_id || l.lease_record_id === b.lease_id)
          : undefined) ??
        (b.counterparty
          ? propLeases.find((l) => l.tenant_name.toLowerCase() === String(b.counterparty).trim().toLowerCase())
          : undefined) ??
        (propLeases.length === 1 ? (propLeases[0] ?? null) : null);
      if (!targetLease) {
        return c.json(
          {
            ok: false,
            error: "An Estoppel Packet on a multi-tenant property requires an explicit lease_id (or matching tenant counterparty name).",
          },
          400,
        );
      }
    }

    const counterparty = (
      b.counterparty ||
      (targetLease ? targetLease.tenant_name : "Senior Lender / Buyer Diligence")
    ).trim();

    const facts =
      kind === "estoppel" && targetLease
        ? [
            { predicate: "parcel.record_id", subject: prop.name, value: prop.parcel_record_id, label: "public_record", as_of: asOf },
            { predicate: "lease.tenant_name", subject: targetLease.lease_record_id, value: targetLease.tenant_name, label: targetLease.provenance_label ?? "reported", as_of: asOf },
            { predicate: "lease.suite", subject: targetLease.lease_record_id, value: targetLease.suite_label, label: targetLease.provenance_label ?? "reported", as_of: asOf },
            { predicate: "lease.rentable_area_sf", subject: targetLease.lease_record_id, value: targetLease.rentable_sf, area_basis: targetLease.area_basis ?? "rentable", label: targetLease.provenance_label ?? "reported", as_of: asOf },
            { predicate: "lease.commencement_date", subject: targetLease.lease_record_id, value: targetLease.commencement_on, label: targetLease.provenance_label ?? "reported", as_of: asOf },
            ...(targetLease.rent_commencement_on
              ? [{ predicate: "lease.rent_commencement_date", subject: targetLease.lease_record_id, value: targetLease.rent_commencement_on, label: targetLease.provenance_label ?? "reported", as_of: asOf }]
              : []),
            { predicate: "lease.expiration_date", subject: targetLease.lease_record_id, value: targetLease.expiration_on, label: targetLease.provenance_label ?? "reported", as_of: asOf },
            { predicate: "lease.monthly_base_rent_cents", subject: targetLease.lease_record_id, value: targetLease.base_rent_cents_mo, lease_type: targetLease.lease_type, label: targetLease.provenance_label ?? "reported", source: targetLease.source_ref, as_of: asOf },
            { predicate: "lease.security_deposit_cents", subject: targetLease.lease_record_id, value: targetLease.security_deposit_cents, label: targetLease.provenance_label ?? "reported", as_of: asOf },
            { predicate: "lease.open_balance_cents", subject: targetLease.lease_record_id, value: Math.max(0, targetLease.billed_ytd_cents - targetLease.collected_ytd_cents), label: "reported", as_of: asOf },
            ...(targetLease.next_option_notice_on
              ? [{ predicate: "lease.next_option_notice_date", subject: targetLease.lease_record_id, value: targetLease.next_option_notice_on, label: "reported", as_of: asOf }]
              : []),
          ]
        : [
            { predicate: "parcel.record_id", subject: prop.name, value: prop.parcel_record_id, label: "public_record", as_of: asOf },
            ...(prop.building_sf > 0
              ? [{ predicate: "building.gross_area_sf", subject: prop.name, value: prop.building_sf, area_basis: prop.area_basis ?? "gross", label: prop.hcad_live ? "public_record" : "reported", as_of: asOf }]
              : []),
            { predicate: "building.leased_rentable_sf", subject: prop.name, value: propLeases.reduce((s, l) => s + l.rentable_sf, 0), area_basis: "rentable", label: "calculated", as_of: asOf },
            ...propLeases.map((l) => ({
              predicate: "lease.monthly_base_rent_cents",
              subject: `${l.tenant_name} (${l.lease_record_id})`,
              value: l.base_rent_cents_mo,
              rentable_sf: l.rentable_sf,
              area_basis: l.area_basis ?? "rentable",
              lease_type: l.lease_type,
              expiration: l.expiration_on,
              security_deposit_cents: l.security_deposit_cents,
              label: l.provenance_label ?? "reported",
              source: l.source_ref,
              as_of: asOf,
            })),
          ];

    const leaves = facts.map((f) => leafHash(f));
    const root = merkleRoot(leaves);
    const digest = factlotDigest("factPackage", {
      kind,
      property_id: prop.id,
      parcel_record_id: prop.parcel_record_id,
      as_of: asOf,
      merkle_root: root,
      fact_count: facts.length,
    });

    const item: CertifiedCustodyItem = {
      id: `pkg_${Date.now().toString(36)}`,
      kind,
      property_id: prop.id,
      property_name: prop.name,
      title:
        kind === "estoppel" && targetLease
          ? `Estoppel Packet (For Tenant Confirmation) — ${targetLease.tenant_name} · ${prop.name}`
          : kind === "expense_reconciliation"
            ? `CAM Reconciliation Packet — ${prop.name}`
            : `Rent Roll Packet — ${prop.name}`,
      counterparty,
      merkle_root: root,
      package_digest: digest,
      fact_count: facts.length,
      status: "certified",
      created_at: new Date().toISOString(),
    };
    workspace.custody.unshift(item);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);

    const shareToken = `tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        await db.query(
          `INSERT INTO app.custody_exchanges
            (id, org_id, property_id, property_name, parcel_record_id, kind, title,
             counterparty_name, counterparty_email, tenant_name, lease_record_id, facts, merkle_root,
             package_digest, share_token, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,'sent_to_counterparty')
           ON CONFLICT (id) DO NOTHING`,
          [
            item.id,
            ctx.orgId,
            prop.id,
            prop.name,
            prop.parcel_record_id,
            kind,
            item.title,
            counterparty,
            (b.counterparty_email ?? targetLease?.tenant_email ?? "").trim().toLowerCase() || null,
            targetLease ? targetLease.tenant_name : null,
            targetLease ? targetLease.lease_record_id : null,
            JSON.stringify(facts),
            root,
            digest,
            shareToken,
          ],
        );
      }).catch(() => {});
    }

    return c.json({ ok: true, custody_package: { ...item, share_token: shareToken }, facts, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  // ---- Cross-Stakeholder Bridge: Owner OS -> Broker Deal OS Listing Agreement / Mandate (F7, T14) ----
  r.get("/mandates", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm"],
      surfaceLabel: "Owner Listing Agreements",
    });
    if (!check.ok) return c.json(check.body, check.status);
    return c.json({ ok: true, mandates: workspace.mandates });
  });

  r.post("/mandates/publish", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "owner.portfolio.write",
      actionLabel: "issue listing agreement or brokerage mandate",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      mandate_type?: "Leasing Exclusive" | "Investment Disposition" | "Refinance Advisory";
      target_volume?: number;
      fee_pct?: number;
      cooperating_fee_pct?: number;
      term_months?: number;
      starts_on?: string;
      expires_on?: string;
      protection_days?: number;
      signed_by_name?: string;
      target_brokerage?: string;
      notes?: string;
    };
    const prop = workspace.properties.find((p) => p.id === b.property_id) ?? workspace.properties[0];
    if (!prop) return c.json({ ok: false, error: "Property not found" }, 404);

    const ws = buildWorkspaceResponse(workspace, ctx);
    const enriched = ws.properties.find((p) => p.id === prop.id)!;
    const mandateType = b.mandate_type || "Investment Disposition";
    const volume = Number(b.target_volume || Math.round(prop.market_value_cents / 100));
    const explicitFeePct =
      b.fee_pct !== undefined && Number.isFinite(Number(b.fee_pct)) && Number(b.fee_pct) >= 0
        ? Number(b.fee_pct)
        : null;
    const explicitCoopPct =
      b.cooperating_fee_pct !== undefined && Number.isFinite(Number(b.cooperating_fee_pct)) && Number(b.cooperating_fee_pct) >= 0
        ? Number(b.cooperating_fee_pct)
        : null;
    const mandate: OwnerBrokerMandate = {
      id: `mnd_${Date.now()}`,
      property_id: prop.id,
      parcel_record_id: prop.parcel_record_id,
      title: `${prop.name} — ${mandateType}`,
      submarket: prop.submarket,
      asset_class: prop.asset_class,
      mandate_type: mandateType,
      volume,
      fee: explicitFeePct !== null ? Math.round((volume * explicitFeePct) / 100) : 0,
      noi_annual: Math.round(enriched.annual_noi_cents / 100),
      walt_years: ws.summary.walt_area_years,
      stage: "prospecting",
      created_at: new Date().toISOString(),
    };
    workspace.mandates.unshift(mandate);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);

    if (opts.appPool) {
      const explicitBrokerOrgId =
        typeof (b as Record<string, unknown>).broker_org_id === "string" &&
        /^[0-9a-f-]{36}$/i.test(String((b as Record<string, unknown>).broker_org_id))
          ? String((b as Record<string, unknown>).broker_org_id)
          : ctx.isDemo
            ? DEMO_BROKER_ORG_ID
            : null;
      const startsOn = typeof b.starts_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.starts_on) ? b.starts_on : null;
      const expiresOn = typeof b.expires_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.expires_on) ? b.expires_on : null;
      const protectionDays =
        b.protection_days !== undefined && Number.isInteger(Number(b.protection_days)) && Number(b.protection_days) >= 0
          ? Number(b.protection_days)
          : null;
      const signedByName = typeof b.signed_by_name === "string" && b.signed_by_name.trim() ? b.signed_by_name.trim() : null;
      await withOrg(opts.appPool, ctx.orgId, async (client) => {
        await client.query(
          `INSERT INTO app.owner_mandates
            (org_id, broker_org_id, property_id, property_name, record_id, mandate_type, target_brokerage,
             title, submarket, asset_class, owner_org_name, volume_cents, fee_cents,
             starts_on, expires_on, protection_days, commission_pct, cooperating_pct,
             agreement_signed_at, signed_by_name, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
                   CASE WHEN $19::text IS NOT NULL THEN now() ELSE NULL END, $19, $20)`,
          [
            ctx.orgId,
            explicitBrokerOrgId,
            prop.id,
            prop.name,
            prop.parcel_record_id,
            mandateType,
            b.target_brokerage ? String(b.target_brokerage).trim() : "",
            mandate.title,
            prop.submarket,
            prop.asset_class,
            workspace.orgName,
            Math.round(mandate.volume * 100),
            Math.round(mandate.fee * 100),
            startsOn,
            expiresOn,
            protectionDays,
            explicitFeePct,
            explicitCoopPct,
            signedByName,
            b.notes || null,
          ],
        );
      }).catch(() => {});
    }

    return c.json({ ok: true, mandate, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  // =========================================================================
  // AUTHENTICATED POSTGRESQL 17 RLS ROUTES (Production Multi-Tenant Persistence)
  // =========================================================================

  r.get("/portfolio", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.portfolio.read")) return c.json({ ok: false, error: "Forbidden" }, 403);

    const data = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const props = await db.query(
        `SELECT p.*,
                (SELECT count(*)::int FROM app.leases l WHERE l.property_id = p.id AND l.status = 'active' AND l.archived_at IS NULL) AS active_leases,
                (SELECT coalesce(sum(l.base_rent_cents_mo), 0)::bigint FROM app.leases l WHERE l.property_id = p.id AND l.status = 'active' AND l.archived_at IS NULL) AS monthly_base_rent_cents,
                (SELECT coalesce(sum(ch.amount_cents), 0)::bigint FROM app.lease_charges ch JOIN app.leases l ON l.id = ch.lease_id WHERE l.property_id = p.id AND ch.archived_at IS NULL) AS total_billed_cents,
                (SELECT coalesce(sum(pm.amount_cents), 0)::bigint FROM app.lease_payments pm JOIN app.leases l ON l.id = pm.lease_id WHERE l.property_id = p.id AND pm.archived_at IS NULL) AS total_collected_cents
           FROM app.properties p
          WHERE p.archived_at IS NULL
          ORDER BY p.created_at DESC LIMIT 100`,
      );
      return props.rows;
    });
    return c.json({ ok: true, portfolio: data });
  });

  r.post("/leases", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.rent_ledger.write")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as Record<string, unknown>;
    const leaseRid = mintRecordId("lease");
    const lease = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.leases
          (org_id, lease_record_id, property_id, space_id, tenant_name, suite_label, rentable_sf, lease_type, commencement_on, expiration_on, base_rent_cents_mo, security_deposit_cents, pro_rata_share_bps, cam_cap_pct_bps, cam_cap_kind, source_document_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          ctx.auth.orgId,
          leaseRid,
          b.property_id,
          b.space_id ?? null,
          b.tenant_name,
          b.suite_label ?? null,
          b.rentable_sf ?? null,
          b.lease_type ?? "nnn",
          b.commencement_on,
          b.expiration_on,
          b.base_rent_cents_mo,
          b.security_deposit_cents ?? 0,
          b.pro_rata_share_bps ?? null,
          b.cam_cap_pct_bps ?? null,
          b.cam_cap_kind ?? null,
          b.source_document_id ?? null,
          ctx.auth.userId,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, lease }, 201);
  });

  r.get("/leases/:id/ledger", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.rent_ledger.read")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const leaseId = c.req.param("id");
    const ledger = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const lease = (await db.query("SELECT * FROM app.leases WHERE id = $1 AND archived_at IS NULL", [leaseId])).rows[0];
      if (!lease) return null;
      const [steps, charges, payments] = await Promise.all([
        db.query("SELECT * FROM app.lease_rent_steps WHERE lease_id = $1 AND archived_at IS NULL ORDER BY starts_on", [leaseId]),
        db.query("SELECT * FROM app.lease_charges WHERE lease_id = $1 AND archived_at IS NULL ORDER BY due_date DESC", [leaseId]),
        db.query("SELECT * FROM app.lease_payments WHERE lease_id = $1 AND archived_at IS NULL ORDER BY received_on DESC", [leaseId]),
      ]);
      const billed = charges.rows.reduce((s, x) => s + Number(x.amount_cents), 0);
      const paid = payments.rows.reduce((s, x) => s + Number(x.amount_cents), 0);
      return {
        lease,
        rent_steps: steps.rows,
        charges: charges.rows,
        payments: payments.rows,
        balance_cents: billed - paid,
        billed_cents: billed,
        paid_cents: paid,
      };
    });
    if (!ledger) return c.json({ ok: false, error: "Lease not found" }, 404);
    return c.json({ ok: true, ledger });
  });

  r.post("/tax-files", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.portfolio.write")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as {
      property_id: string;
      parcel_record_id?: string;
      tax_year: number;
      notice_value_cents?: number;
      notice_date?: string;
      comp_record_ids?: string[];
    };

    let protestDeadline: string | null = null;
    if (b.notice_date) {
      const outcome = await runToolAsync("rules_tx_property_tax_protest_deadline", {
        tax_year: b.tax_year,
        notice_delivered_date: b.notice_date,
      });
      if (outcome.ok) {
        const val = outcome.result as { value?: { deadline?: string } };
        protestDeadline = val?.value?.deadline ?? null;
      }
    }

    const tf = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.tax_files (org_id, property_id, parcel_record_id, tax_year, notice_value_cents, notice_date, protest_deadline_on, comp_record_ids, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (org_id, property_id, tax_year) DO UPDATE
           SET notice_value_cents = EXCLUDED.notice_value_cents,
               notice_date = EXCLUDED.notice_date,
               protest_deadline_on = EXCLUDED.protest_deadline_on,
               comp_record_ids = EXCLUDED.comp_record_ids,
               updated_at = now()
         RETURNING *`,
        [
          ctx.auth.orgId,
          b.property_id,
          b.parcel_record_id ?? null,
          b.tax_year,
          b.notice_value_cents ?? null,
          b.notice_date ?? null,
          protestDeadline,
          b.comp_record_ids ?? [],
          ctx.auth.userId,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, tax_file: tf, notice: STATUTORY_NOTICES.texasTaxProtest }, 201);
  });

  r.post("/exchanges/send", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "exchange.send")) {
      return c.json({ ok: false, error: "Your role may prepare exchanges but cannot send certified packages" }, 403);
    }
    const b = (await c.req.json()) as {
      kind: "estoppel" | "rent_roll" | "expense_reconciliation" | "fact_confirmation";
      property_id?: string;
      lease_id?: string;
      deal_id?: string;
      title: string;
      counterparty_label: string;
      as_of: string;
      facts: unknown[];
      documents?: unknown[];
    };

    const pkgOutcome = await runToolAsync("fact_package_create", {
      title: b.title,
      as_of: b.as_of,
      facts: b.facts,
      documents: b.documents ?? [],
    });
    if (!pkgOutcome.ok) {
      return c.json({ ok: false, error: `Invalid fact package: ${pkgOutcome.error.message}` }, 400);
    }
    const pkgResult = pkgOutcome.result as { package?: Record<string, unknown>; digest?: string };
    const pkg = pkgResult.package ?? pkgResult;
    const digest = String((pkg as { digest?: string }).digest ?? pkgResult.digest ?? factlotDigest("factPackage", pkg));

    const exRes = await fetch(`${custodyUrl}/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "send",
        kind: b.kind,
        title: b.title,
        counterparty: b.counterparty_label,
        package: pkg,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const exBody = (await exRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { id?: string; counterparty_url?: string; relier_url?: string };
      error?: string;
    };
    if (!exRes.ok || !exBody.ok || !exBody.result?.id) {
      return c.json(
        { ok: false, error: `Custody exchange refused package: ${exBody.error ?? `HTTP ${exRes.status}`}` },
        502,
      );
    }

    const link = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.exchange_links
          (org_id, property_id, lease_id, deal_id, kind, custody_package_id, package_digest, counterparty_label, status, counterparty_url_path, relier_url_path, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'sent',$9,$10,$11)
         RETURNING *`,
        [
          ctx.auth.orgId,
          b.property_id ?? null,
          b.lease_id ?? null,
          b.deal_id ?? null,
          b.kind,
          exBody.result!.id,
          digest,
          b.counterparty_label,
          exBody.result!.counterparty_url ?? null,
          exBody.result!.relier_url ?? null,
          ctx.auth.userId,
        ],
      );
      await db.query(
        `INSERT INTO app.activity_log (org_id, actor_type, actor_user_id, entity_kind, entity_id, action, after_json, event_digest)
         VALUES ($1,'user',$2,'exchange',$3,'exchange.sent',$4,$5)`,
        [
          ctx.auth.orgId,
          ctx.auth.userId,
          res.rows[0]!.id,
          JSON.stringify({ custody_package_id: exBody.result!.id, kind: b.kind }),
          factlotDigest("auditEvent", { action: "exchange.sent", package_id: exBody.result!.id }),
        ],
      );
      return res.rows[0];
    });

    return c.json({ ok: true, exchange_link: link, custody: exBody.result }, 201);
  });

  return r;
}
