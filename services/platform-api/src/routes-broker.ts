/**
 * Broker & Agent CRM / Deal OS + AI Agent Draft Approval Queue.
 * Every query runs inside `withOrg(pool, auth.orgId, ...)` under PostgreSQL FORCE RLS.
 */
import { resolveCname, resolveTxt } from "node:dns/promises";
import { Hono } from "hono";
import type { DbPool } from "@factlot-platform/db";
import { withOrg } from "@factlot-platform/db";
import {
  hasPermission,
  mintRecordId,
  factlotDigest,
  isValidRecordId,
} from "@factlot-platform/contracts";
import { addDays, directCap, exchange1031 } from "@factlot/calc";
import { computeDraftFlags, evaluateCopyGuard, TREC_BPO_CMA_STATEMENT } from "@factlot-platform/guardrails";
import type { AuthContext } from "./auth.ts";
import { guardMutation, guardWorkspaceRead, redactBrokerWorkspaceForRole } from "./rbac-policy.ts";
import {
  DEMO_BROKER_ORG_ID,
  isDemoOrgId,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
  type WorkspaceRequestContext,
} from "./workspace-store.ts";
import {
  buildBrokerAgentCard,
  buildBrokerFactsJson,
  buildBrokerJsonLd,
  buildBrokerLlmsTxt,
  buildBrokerRobotsTxt,
  buildBrokerSitemapXml,
  classifyUserAgent,
  computeDailyVisitorHash,
  computeSeoAiAudit,
  extractReferrerHost,
  renderCompletedTrecIabs2026Html,
  resolveCompletedIabsUrl,
  runBrokerConcierge,
} from "./broker-seo-ai.ts";
import { fetchRegistryParcel, verifyListingAgainstParcel } from "./parcel-registry.ts";
import {
  buildHydratedListingDraft,
  enrichBrokerListing,
  generateFourPageListingFlyerPdf,
  type EnrichedListingFields,
  type PropertyPageMode,
} from "./property-flyer-engine.ts";

/** Pure deterministic commission split calculation respecting annual house cap (0058). */
export function computeCommissionSplit(input: {
  firmSideFeeCents: number;
  agentPctBps: number;
  capCents: number | null;
  afterCapPctBps: number | null;
  houseKeptYtdCents: number;
}): { agentShareCents: number; houseShareCents: number; capRemainingCents: number | null; hitCap: boolean } {
  const fee = Math.max(0, Math.trunc(input.firmSideFeeCents));
  const preAgent = Math.round((fee * input.agentPctBps) / 10000);
  const preHouse = fee - preAgent;

  if (input.capCents === null || input.afterCapPctBps === null) {
    return { agentShareCents: preAgent, houseShareCents: preHouse, capRemainingCents: null, hitCap: false };
  }
  const remaining = Math.max(0, input.capCents - input.houseKeptYtdCents);
  if (preHouse <= remaining) {
    return {
      agentShareCents: preAgent,
      houseShareCents: preHouse,
      capRemainingCents: remaining - preHouse,
      hitCap: preHouse === remaining,
    };
  }
  // Split fee into pre-cap portion (house takes `remaining`) and post-cap portion
  const houseRateBps = 10000 - input.agentPctBps;
  const preCapFee = houseRateBps > 0 ? Math.min(fee, Math.round((remaining * 10000) / houseRateBps)) : 0;
  const postCapFee = Math.max(0, fee - preCapFee);
  const postAgent = Math.round((postCapFee * input.afterCapPctBps) / 10000);
  const postHouse = postCapFee - postAgent;
  const totalHouse = remaining + postHouse;
  const totalAgent = fee - totalHouse;
  return { agentShareCents: totalAgent, houseShareCents: totalHouse, capRemainingCents: 0, hitCap: true };
}

export interface BrokerFirmProfile {
  name: string;
  domain: string;
  theme: "portfolio" | "principal" | "gallery" | "index";
  trec_broker_license: string;
  trec_iabs_url: string;
  trec_cpn_url: string;
  office_address: string;
  phone: string;
  require_listing_agreement: boolean;
  seo_title?: string;
  seo_description?: string;
  seo_keywords?: string;
  concierge_enabled?: boolean;
  ai_crawlers_allowed?: boolean;
}

export interface BrokerAgent {
  id: string;
  name: string;
  title: string;
  role: "managing_broker" | "senior_director" | "sales_agent" | "analyst" | "coordinator";
  specialty: string;
  license_number: string;
  license_expires_on?: string | null;
  email: string;
  phone: string;
  photo_url?: string | null;
  split_pct: number;
  annual_cap_dollars: number;
  ytd_house_dollars: number;
  bio: string;
  show_on_website: boolean;
  active: boolean;
  created_at: string;
}

export interface BrokerWebsiteListing extends EnrichedListingFields {
  id: string;
  slug: string;
  name: string;
  submarket: string;
  address: string;
  asset_class: "industrial" | "office" | "retail";
  listing_type: "for_lease" | "for_sale";
  badge: string;
  price_main: string;
  price_sub: string;
  rent_basis?: string | null;
  sf: string;
  area_basis?: "rentable" | "usable" | "gross";
  spec2_val: string;
  spec2_lbl: string;
  spec3_val: string;
  spec3_lbl: string;
  record_id: string;
  parcel_verified?: boolean;
  parcel_apn?: string | null;
  image: string;
  om_pdf_url?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  target_keywords?: string | null;
  description: string;
  agent_id: string;
  agent_name: string;
  agent_license: string;
  listing_agreement?: {
    signed: boolean;
    starts_on?: string | null;
    expires_on?: string | null;
    commission_pct?: number | null;
    cooperating_pct?: number | null;
    protection_days?: number | null;
    override_reason?: string | null;
  };
  entered_fields?: string[];
  status: "published" | "draft" | "archived";
  published_at: string | null;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

export interface BrokerInboundLead {
  id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  interest: string;
  message: string;
  listing_slug: string | null;
  agent_id?: string | null;
  agent_name?: string | null;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

export type BrokerDealStage =
  | "prospecting"
  | "pitch_sent"
  | "touring"
  | "loi_negotiation"
  | "contract"
  | "feasibility"
  | "closing"
  | "closed";

export const BROKER_DEAL_STAGES: readonly BrokerDealStage[] = [
  "prospecting",
  "pitch_sent",
  "touring",
  "loi_negotiation",
  "contract",
  "feasibility",
  "closing",
  "closed",
] as const;

export interface BrokerDealItem {
  id: string;
  title: string;
  submarket: string;
  asset_class: string;
  deal_side?: "sale_seller" | "sale_buyer" | "lease_landlord" | "lease_tenant";
  volume: number;
  fee: number;
  stage: BrokerDealStage;
  record_id: string;
  trec: string;
  iabs_delivered_at?: string | null;
  representation_agreement?: {
    signed: boolean;
    starts_on?: string | null;
    expires_on?: string | null;
    protection_days?: number | null;
    commission_pct?: number | null;
    installments?: string | null;
  } | null;
  intermediary?: {
    active: boolean;
    written_consent_on?: string | null;
    seller_landlord_associate?: string | null;
    buyer_tenant_associate?: string | null;
    appointments_notice_on?: string | null;
  } | null;
  cooperating_broker?: {
    firm_name: string;
    broker_name?: string | null;
    trec_license?: string | null;
    email?: string | null;
    coop_fee_pct?: number | null;
  } | null;
  contract_dates?: {
    effective_on?: string | null;
    earnest_money_dollars?: number | null;
    feasibility_days?: number | null;
    feasibility_ends_on?: string | null;
    title_objection_due_on?: string | null;
    survey_due_on?: string | null;
    estoppel_due_on?: string | null;
    target_close_on?: string | null;
    closed_on?: string | null;
  } | null;
  escrow_party?: {
    title_company?: string | null;
    escrow_officer?: string | null;
    escrow_email?: string | null;
    gf_number?: string | null;
  } | null;
  houston_diligence?: {
    deed_restrictions_checked?: boolean;
    fema_flood_zone?: string | null;
    detention_verified?: boolean;
    mud_pid_tirz_disclosed?: boolean;
    phase1_esa_ordered_on?: string | null;
    alta_survey_received?: boolean;
    title_commitment_reviewed?: boolean;
    estoppels_confirmed?: boolean;
    sndas_executed?: boolean;
    tdlr_tabs_registered?: boolean;
  } | null;
  exchange_1031?: {
    active: boolean;
    relinquished_close_on?: string | null;
    identification_45_day_due_on?: string | null;
    completion_180_day_due_on?: string | null;
    formula?: string | null;
  } | null;
  commission_schedule?: {
    formula_kind: "sale_pct" | "lease_pct" | "fixed";
    rate_pct?: number | null;
    coop_share_pct?: number | null;
    lease_split?: "50_signing_50_commencement" | "100_signing" | null;
    ch62_lien_notice_due_on?: string | null;
  } | null;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

export interface BrokerComparableItem {
  id: string;
  comp_kind: "sale" | "lease";
  parcel_record_id: string | null;
  property_name: string;
  address: string;
  submarket: string;
  county: string;
  asset_class: string;
  area_sf: number | null;
  area_basis: "rentable" | "usable" | "gross";
  transaction_date: string | null;
  sale_price_dollars: number | null;
  price_psf_dollars: number | null;
  cap_rate_pct: number | null;
  annual_rent_psf_dollars: number | null;
  rent_basis: string | null;
  ti_allowance_psf_dollars: number | null;
  free_rent_months: number | null;
  term_months: number | null;
  buyer_or_tenant: string | null;
  seller_or_landlord: string | null;
  provenance_label: "reported" | "checked_by_person" | "extracted";
  source_citation: string;
  checked_by_name: string | null;
  notes: string | null;
  archived_at?: string | null;
  created_at: string;
}

export interface BrokerAiDraft {
  id: string;
  title: string;
  kind: string;
  record_id: string;
  summary: string;
  flags: string[];
  flag_resolution_note?: string | null;
  status: "pending" | "approved" | "rejected";
}

export interface BrokerCrmContact {
  id: string;
  name: string;
  title: string;
  company: string;
  role_type: "owner_client" | "investor_buyer" | "tenant_prospect" | "lender" | "co_broker";
  email: string;
  phone: string;
  assigned_agent_id?: string | null;
  assigned_agent_name?: string | null;
  linked_deal_id?: string | null;
  last_touch_on: string;
  next_followup_on?: string | null;
  notes?: string | null;
  created_at: string;
}

export const BROKER_LEASING_STAGES = [
  { id: "prospecting", label: "Requirement / Lead", maps_to: "prospecting" },
  { id: "touring", label: "Site Tours", maps_to: "touring" },
  { id: "loi_negotiation", label: "Proposal / RFP", maps_to: "loi_negotiation" },
  { id: "contract", label: "Lease Draft / Redlines", maps_to: "contract" },
  { id: "closed", label: "Lease Executed", maps_to: "closed" },
] as const;

export interface BrokerActivityEntry {
  id: string;
  time: string;
  action_text: string;
  badge: string;
  badge_class: "green" | "gold" | "warn";
}

function createInitialBrokerWorkspace() {
  const firm: BrokerFirmProfile = {
    name: "Bayou Commercial Partners",
    domain: "bayoucommercial.example",
    theme: "portfolio",
    trec_broker_license: "TREC Demo #900000-DEMO",
    trec_iabs_url: "/api/v1/broker/public-site/iabs?slug=bayou-commercial",
    trec_cpn_url: "https://www.trec.texas.gov/forms/consumer-protection-notice",
    office_address: "100 Bayou Demo Plaza, Suite 400 · Houston, TX 77002 (Sample Demo Office)",
    phone: "(713) 555-0194",
    require_listing_agreement: true,
    seo_title: "Bayou Commercial Partners — Houston Industrial, Office & Retail CRE",
    seo_description:
      "Greater Houston commercial real estate brokerage offering industrial logistics, office, and retail listings linked to Harris County (HCAD) public appraisal records.",
    seo_keywords:
      "Houston commercial real estate, Houston industrial warehouse for lease, Harris County CRE brokerage, Port of Houston logistics, West Loop office",
    concierge_enabled: true,
    ai_crawlers_allowed: false,
  };

  const agents: BrokerAgent[] = [
    {
      id: "ag_1",
      name: "Jordan Vance",
      title: "Designated Managing Broker",
      role: "managing_broker",
      specialty: "Industrial & Port Logistics",
      license_number: "TREC Demo #900000-DEMO",
      email: "jvance@bayoucommercial.example",
      phone: "(713) 555-0140",
      split_pct: 80,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 22000,
      bio: "Designated Managing Broker focused on Port of Houston cross-dock logistics, rail-served distribution, and institutional investment sales.",
      show_on_website: true,
      active: true,
      created_at: "2026-01-10T10:00:00Z",
    },
    {
      id: "ag_2",
      name: "Elena Castellanos",
      title: "Senior Office Leasing Advisor, Sales Agent",
      role: "sales_agent",
      specialty: "Office & Corporate Advisory",
      license_number: "TREC Demo #700002-DEMO",
      email: "ecastellanos@bayoucommercial.example",
      phone: "(713) 555-0142",
      split_pct: 75,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 20000,
      bio: "Licensed sales agent advising corporate occupiers and institutional office landlords across Uptown, West Loop, and Energy Corridor.",
      show_on_website: true,
      active: true,
      created_at: "2026-01-12T10:00:00Z",
    },
    {
      id: "ag_3",
      name: "Marcus Holloway",
      title: "Retail & Investment Advisor, Sales Agent",
      role: "sales_agent",
      specialty: "Retail & Investment Sales",
      license_number: "TREC Demo #800003-DEMO",
      email: "mholloway@bayoucommercial.example",
      phone: "(713) 555-0148",
      split_pct: 70,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 15500,
      bio: "Licensed sales agent handling infill retail leasing, pad-site dispositions, and NNN investment sales across Harris and Fort Bend counties.",
      show_on_website: true,
      active: true,
      created_at: "2026-01-15T10:00:00Z",
    },
  ];

  const listings: BrokerWebsiteListing[] = [
    {
      id: "lst_1",
      slug: "portway-logistics-center",
      name: "Portway Logistics Center — Suite 200 (Bldg A)",
      submarket: "North Beltway 8 / Port Feeder",
      address: "500 N Sam Houston Pkwy W · Houston, TX 77067",
      asset_class: "industrial",
      listing_type: "for_lease",
      badge: "For Lease · Class-A Industrial",
      price_main: "$10.75 / SF / yr NNN",
      price_sub: "Est. NNN $2.85 / SF / yr · Suite 200 of 162,288 SF Bldg (Reported)",
      rent_basis: "$/SF/yr NNN",
      sf: "93,888 Rentable SF",
      area_basis: "rentable",
      spec2_val: "32' Clear",
      spec2_lbl: "Clear Height",
      spec3_val: "2023 Built",
      spec3_lbl: "HCAD Vintage",
      record_id: "par_BDHND3J3CFSFE",
      image: "/images/prop-industrial.jpg",
      description:
        "Suite 200 (93,888 Rentable SF) within a 162,288 SF 2023 tilt-wall logistics facility (Suite 100, 68,400 SF, leased to Sabine River Industrial Supply). Features 32' clear height, ESFR fire protection, 185' truck court, and immediate Beltway 8 / I-45 access.",
      agent_id: "ag_1",
      agent_name: "Jordan Vance",
      agent_license: "TREC Demo #900000-DEMO",
      listing_agreement: { signed: true, starts_on: "2026-11-01", expires_on: "2027-10-31", commission_pct: 4.0, cooperating_pct: 2.0, protection_days: 180 },
      status: "published",
      published_at: "2026-11-28T15:00:00Z",
      created_at: "2026-11-28T15:00:00Z",
    },
    {
      id: "lst_2",
      slug: "west-loop-corporate-plaza",
      name: "West Loop Corporate Plaza — Suites 600–800",
      submarket: "West Loop / Uptown",
      address: "1510 W Loop S · Houston, TX 77027",
      asset_class: "office",
      listing_type: "for_lease",
      badge: "For Lease · Institutional Office",
      price_main: "$34.00 / SF / yr FSG",
      price_sub: "Full Service Gross · Contiguous 48,500 SF of 113,299 SF Bldg (Reported)",
      rent_basis: "$/SF/yr FSG",
      sf: "48,500 Rentable SF",
      area_basis: "rentable",
      spec2_val: "2000 Built",
      spec2_lbl: "HCAD Vintage",
      spec3_val: "4.0 / 1,000",
      spec3_lbl: "Structured Garage",
      record_id: "par_FJ8GKHHG6WZ2G",
      image: "/images/prop-office.jpg",
      description:
        "Three contiguous upper floors (48,500 Rentable SF within a 113,299 SF West Loop office building) featuring renovated stone lobby, conference center, covered garage access, and direct I-610 visibility.",
      agent_id: "ag_2",
      agent_name: "Elena Castellanos",
      agent_license: "TREC Demo #700002-DEMO",
      listing_agreement: { signed: true, starts_on: "2026-11-01", expires_on: "2027-10-31", commission_pct: 4.0, cooperating_pct: 2.0, protection_days: 180 },
      status: "published",
      published_at: "2026-11-29T15:00:00Z",
      created_at: "2026-11-29T15:00:00Z",
    },
    {
      id: "lst_3",
      slug: "town-country-retail-pavilion",
      name: "Town & Country Retail Pavilion — End-Cap",
      submarket: "Memorial / West Belt",
      address: "701 Town and Country Way · Houston, TX 77024",
      asset_class: "retail",
      listing_type: "for_lease",
      badge: "For Lease · Infill Retail",
      price_main: "$56.00 / SF / yr NNN",
      price_sub: "Est. NNN $13.80 / SF / yr · 12,400 SF of 35,108 SF Center (Reported)",
      rent_basis: "$/SF/yr NNN",
      sf: "12,400 Rentable SF",
      area_basis: "rentable",
      spec2_val: "1998 Built",
      spec2_lbl: "HCAD Vintage",
      spec3_val: "Patio Ready",
      spec3_lbl: "End-Cap Configuration",
      record_id: "par_PBREYYN9ER3SX",
      image: "/images/prop-retail.jpg",
      description:
        "High-visibility 12,400 Rentable SF corner end-cap within a 35,108 SF West Houston retail center near Beltway 8 and I-10, offering dedicated patio seating, grease-trap infrastructure, and generous surface parking.",
      agent_id: "ag_3",
      agent_name: "Marcus Holloway",
      agent_license: "TREC Demo #800003-DEMO",
      listing_agreement: { signed: true, starts_on: "2026-11-01", expires_on: "2027-10-31", commission_pct: 4.0, cooperating_pct: 2.0, protection_days: 180 },
      status: "published",
      published_at: "2026-11-30T15:00:00Z",
      created_at: "2026-11-30T15:00:00Z",
    },
    {
      id: "lst_4",
      slug: "bayport-distribution-investment",
      name: "Bayport Rail Distribution Hub — NNN Sale",
      submarket: "Port / Bayport Corridor",
      address: "10060 Porter Rd · La Porte, TX 77571",
      asset_class: "industrial",
      listing_type: "for_sale",
      badge: "Investment Sale · Single-Tenant NNN",
      price_main: "$25,850,000",
      price_sub: "6.40% Reported Cap · 165,738 SF · Reported Asking Price",
      rent_basis: "Sale Price (USD)",
      sf: "165,738 Gross SF",
      area_basis: "gross",
      spec2_val: "32' Clear",
      spec2_lbl: "Clear Height",
      spec3_val: "2007 Built",
      spec3_lbl: "HCAD Vintage",
      record_id: "par_JHSGX8E61WVTS",
      image: "/images/prop-bayport.jpg",
      description:
        "Stabilized 165,738 Gross SF Port-corridor industrial distribution asset in La Porte near Bayport Container Terminal, 100% NNN leased with 3.0% annual escalations and sealed tenant estoppel documentation.",
      agent_id: "ag_1",
      agent_name: "Jordan Vance",
      agent_license: "TREC Demo #900000-DEMO",
      listing_agreement: { signed: true, starts_on: "2026-11-01", expires_on: "2027-10-31", commission_pct: 2.0, cooperating_pct: 1.0, protection_days: 180 },
      status: "published",
      published_at: "2026-12-01T15:00:00Z",
      created_at: "2026-12-01T15:00:00Z",
    },
  ];

  const inquiries: BrokerInboundLead[] = [
    {
      id: "ld_1",
      name: "Morgan Sterling",
      company: "Gulf Coast Cold Logistics",
      email: "msterling@gulfcold.example",
      phone: "(713) 555-0188",
      interest: "Leasing Inquiry",
      message: "Interested in touring Portway Logistics Center Suite 200 (93,888 SF) for Q2 occupancy.",
      listing_slug: "portway-logistics-center",
      created_at: "2026-12-04T18:20:00Z",
    },
  ];

  const deals: BrokerDealItem[] = [
    {
      id: "d1",
      title: "Portway Logistics Center — Full-Asset Sale ($23.04M BPO)",
      submarket: "North Beltway 8 / Port Feeder",
      asset_class: "Industrial",
      deal_side: "sale_seller",
      volume: 23040000,
      fee: 460800,
      stage: "pitch_sent",
      record_id: "par_BDHND3J3CFSFE",
      trec: "Seller Pitch · 22 TAC §535.17 BPO Sealed",
      created_at: "2026-11-25T14:00:00Z",
    },
    {
      id: "d2",
      title: "Portway Logistics Center — Suite 200 Lease (93,888 SF)",
      submarket: "North Beltway 8 / Port Feeder",
      asset_class: "Industrial",
      deal_side: "lease_landlord",
      volume: 5046480,
      fee: 201859,
      stage: "touring",
      record_id: "par_BDHND3J3CFSFE",
      trec: "Landlord Exclusive Listing Agreement",
      created_at: "2026-11-29T14:00:00Z",
    },
    {
      id: "d3",
      title: "West Loop Corporate Plaza — Suites 600–800 (48,500 SF)",
      submarket: "West Loop / Uptown",
      asset_class: "Office",
      deal_side: "lease_landlord",
      volume: 11543000,
      fee: 461720,
      stage: "contract",
      record_id: "par_FJ8GKHHG6WZ2G",
      trec: "Landlord Agency · Lease Draft Out",
      created_at: "2026-12-01T14:00:00Z",
    },
    {
      id: "d4",
      title: "Bayport Rail Distribution Hub — NNN Investment Sale",
      submarket: "Port / Bayport Corridor",
      asset_class: "Industrial",
      deal_side: "sale_seller",
      volume: 25850000,
      fee: 517000,
      stage: "feasibility",
      record_id: "par_JHSGX8E61WVTS",
      trec: "Seller Exclusive · TXR-1801 Feasibility",
      created_at: "2026-12-02T16:00:00Z",
    },
  ];

  const drafts: BrokerAiDraft[] = [
    {
      id: "dr1",
      title: "Publish Offering Kit: Portway Logistics Suite 200 (93,888 SF)",
      kind: "listing_publish",
      record_id: "par_BDHND3J3CFSFE",
      summary:
        "Reconciled Suite 200 (93,888 SF available) + Suite 100 (68,400 SF leased to Sabine River Industrial Supply) = 162,288 SF exact match against 2026 HCAD parcel par_BDHND3J3CFSFE ($20,222,072 roll value).",
      flags: [],
      status: "pending",
    },
    {
      id: "dr2",
      title: "Owner Briefing: West Loop Office 2027 Assessment Calendar",
      kind: "client_email",
      record_id: "par_FJ8GKHHG6WZ2G",
      summary:
        "Prepared owner check-in comparing 1510 W Loop S ($176.48/SF 2026 HCAD roll) with Harris County Office (all classes) assessed median ($164.89/SF) and routing paid protest work to TDLR-registered tax partner.",
      flags: ["External domain link (tdlr.texas.gov) — requires Managing Broker review & resolution note before approval"],
      status: "pending",
    },
    {
      id: "dr3",
      title: "Lender Debt-Sizing Exhibit: Bayport Rail Distribution ($25.85M)",
      kind: "underwriting_memo",
      record_id: "par_JHSGX8E61WVTS",
      summary:
        "Prepared deterministic debt-sizing summary (65% max LTV / 1.25x min DSCR) for Bayport Rail Distribution Hub (165,738 SF, par_JHSGX8E61WVTS).",
      flags: [],
      status: "pending",
    },
  ];

  const activity: BrokerActivityEntry[] = [
    {
      id: "act_1",
      time: "Nov 28",
      action_text: "Published Portway Logistics Center Suite 200 (93,888 SF of 162,288 SF) matched to par_BDHND3J3CFSFE",
      badge: "Parcel Matched",
      badge_class: "green",
    },
    {
      id: "act_2",
      time: "Nov 25",
      action_text: "Sealed Portway Listing Pitch & BPO Packet ($23.04M · 22 TAC §535.17) for Gulf Coast Industrial Holdings",
      badge: "Packet Sealed",
      badge_class: "gold",
    },
  ];

  const comparables: BrokerComparableItem[] = [
    {
      id: "cmp_sale_1",
      comp_kind: "sale",
      parcel_record_id: null,
      property_name: "Beltway North Cross-Dock I",
      address: "780 N Sam Houston Pkwy W, Houston, TX 77067",
      submarket: "North Beltway 8 / Port Feeder",
      county: "Harris",
      asset_class: "industrial",
      area_sf: 155000,
      area_basis: "gross",
      transaction_date: "2026-09-18",
      sale_price_dollars: 22320000,
      price_psf_dollars: 144.0,
      cap_rate_pct: 6.15,
      annual_rent_psf_dollars: null,
      rent_basis: null,
      ti_allowance_psf_dollars: null,
      free_rent_months: null,
      term_months: null,
      buyer_or_tenant: "Sunbelt Industrial Income REIT",
      seller_or_landlord: "North Beltway Logistics Partners LP",
      provenance_label: "reported",
      source_citation: "Reported closing abstract per seller's broker (Texas non-disclosure)",
      checked_by_name: null,
      notes: "32' clear rear-load tilt-wall, 95% leased at closing.",
      created_at: "2026-10-01T12:00:00Z",
    },
    {
      id: "cmp_sale_2",
      comp_kind: "sale",
      parcel_record_id: null,
      property_name: "Greenspoint Intermodal Distribution II",
      address: "16150 Aldine Westfield Rd, Houston, TX 77032",
      submarket: "North Beltway 8 / Port Feeder",
      county: "Harris",
      asset_class: "industrial",
      area_sf: 168000,
      area_basis: "gross",
      transaction_date: "2026-08-05",
      sale_price_dollars: 23436000,
      price_psf_dollars: 139.5,
      cap_rate_pct: 6.35,
      annual_rent_psf_dollars: null,
      rent_basis: null,
      ti_allowance_psf_dollars: null,
      free_rent_months: null,
      term_months: null,
      buyer_or_tenant: "Gulf Coast Logistics Fund IV",
      seller_or_landlord: "Aldine Industrial Holdings LLC",
      provenance_label: "checked_by_person",
      source_citation: "Commercial Closing Settlement Statement (ALTA) reviewed by Jordan Vance",
      checked_by_name: "Jordan Vance",
      notes: "32' clear height, ESFR, multi-tenant two-suite tilt-wall.",
      created_at: "2026-09-02T12:00:00Z",
    },
    {
      id: "cmp_lease_1",
      comp_kind: "lease",
      parcel_record_id: null,
      property_name: "Bayport Intermodal Bldg C",
      address: "11400 Bay Area Blvd, Pasadena, TX 77507",
      submarket: "Port / Bayport Corridor",
      county: "Harris",
      asset_class: "industrial",
      area_sf: 88000,
      area_basis: "rentable",
      transaction_date: "2026-10-12",
      sale_price_dollars: null,
      price_psf_dollars: null,
      cap_rate_pct: null,
      annual_rent_psf_dollars: 10.5,
      rent_basis: "$/SF/yr NNN",
      ti_allowance_psf_dollars: 6.5,
      free_rent_months: 3,
      term_months: 60,
      buyer_or_tenant: "Coastal Container Drayage LLC",
      seller_or_landlord: "Bayport Industrial Owner LP",
      provenance_label: "checked_by_person",
      source_citation: "Executed lease abstract checked by Jordan Vance",
      checked_by_name: "Jordan Vance",
      notes: "3.25% annual escalations, $2.78/SF/yr NNN opex.",
      created_at: "2026-10-18T12:00:00Z",
    },
    {
      id: "cmp_lease_2",
      comp_kind: "lease",
      parcel_record_id: null,
      property_name: "Galleria West Corporate Tower",
      address: "1700 W Loop S, Houston, TX 77027",
      submarket: "West Loop / Uptown",
      county: "Harris",
      asset_class: "office",
      area_sf: 42000,
      area_basis: "rentable",
      transaction_date: "2026-09-29",
      sale_price_dollars: null,
      price_psf_dollars: null,
      cap_rate_pct: null,
      annual_rent_psf_dollars: 33.5,
      rent_basis: "$/SF/yr FSG",
      ti_allowance_psf_dollars: 65.0,
      free_rent_months: 8,
      term_months: 84,
      buyer_or_tenant: "Midstream Energy Engineering Inc.",
      seller_or_landlord: "Uptown Office Holdings LP",
      provenance_label: "reported",
      source_citation: "Reported tenant-rep comp survey Q4 2026",
      checked_by_name: null,
      notes: "2027 base year expense stop, 4.0/1,000 structured garage.",
      created_at: "2026-10-05T12:00:00Z",
    },
    {
      id: "cmp_demo_lse_01",
      comp_kind: "lease",
      parcel_record_id: "par_BDHND3J3CFSFE",
      property_name: "Portway Logistics Center — Bldg A (Suite 100)",
      address: "500 N Sam Houston Pkwy W, Houston, TX 77067",
      submarket: "North Beltway 8 / Port Feeder",
      county: "Harris",
      asset_class: "industrial",
      area_sf: 68400,
      area_basis: "rentable",
      transaction_date: "2024-03-15",
      sale_price_dollars: null,
      price_psf_dollars: null,
      cap_rate_pct: null,
      annual_rent_psf_dollars: 9.85,
      rent_basis: "$/SF/yr NNN ($2.85/SF OPEX)",
      ti_allowance_psf_dollars: 6.5,
      free_rent_months: 2,
      term_months: 84,
      buyer_or_tenant: "Sabine River Industrial Supply, Inc.",
      seller_or_landlord: "Gulf Coast Industrial Holdings LLC",
      provenance_label: "checked_by_person",
      source_citation: "Executed Industrial Net Lease & First Amendment in Bayou Commercial file (Opt-in Firm Network)",
      checked_by_name: "Jordan Vance, CCIM, SIOR",
      notes: "32ft clear, ESFR, 3.25% annual escalations, $62,500 security deposit.",
      created_at: "2026-10-10T12:00:00Z",
    },
    {
      id: "cmp_demo_lse_02",
      comp_kind: "lease",
      parcel_record_id: null,
      property_name: "Beltway North Cross-Dock I — Bay 200",
      address: "780 N Sam Houston Pkwy W, Houston, TX 77067",
      submarket: "North Beltway 8 / Port Feeder",
      county: "Harris",
      asset_class: "industrial",
      area_sf: 88500,
      area_basis: "rentable",
      transaction_date: "2026-08-22",
      sale_price_dollars: null,
      price_psf_dollars: null,
      cap_rate_pct: null,
      annual_rent_psf_dollars: 10.45,
      rent_basis: "$/SF/yr NNN ($2.92/SF OPEX)",
      ti_allowance_psf_dollars: 8.0,
      free_rent_months: 3,
      term_months: 60,
      buyer_or_tenant: "Lone Star Cold Chain Distribution LLC",
      seller_or_landlord: "North Beltway Logistics LP",
      provenance_label: "reported",
      source_citation: "Opt-in Houston SIOR Member Lease Abstract Q3 2026 (Texas non-disclosure)",
      checked_by_name: null,
      notes: "32ft clear rear-load tilt-wall; 3.50% annual escalations.",
      created_at: "2026-10-12T12:00:00Z",
    },
  ];

  const contacts: BrokerCrmContact[] = [
    {
      id: "cnt_elena",
      name: "Elena Rostova",
      title: "Managing Principal",
      company: "Gulf Coast Industrial Holdings LLC",
      role_type: "owner_client",
      email: "elena@gulfcoastindustrial.example",
      phone: "(713) 555-0141",
      assigned_agent_id: "ag1",
      assigned_agent_name: "Jordan Vance, CCIM, SIOR",
      linked_deal_id: "d1",
      last_touch_on: "2026-12-06",
      next_followup_on: "2026-12-14",
      notes: "Exclusive Seller & Landlord client on Portway Logistics Center Bldg A ($23.04M BPO + Suite 200 lease-up) and West Loop Corporate Plaza.",
      created_at: "2026-11-26T10:00:00Z",
    },
    {
      id: "cnt_claire",
      name: "Claire Sterling",
      title: "SVP Acquisitions",
      company: "Sunbelt Industrial Income REIT",
      role_type: "investor_buyer",
      email: "c.sterling@sunbeltreit-demo.example",
      phone: "(713) 555-0188",
      assigned_agent_id: "ag1",
      assigned_agent_name: "Jordan Vance, CCIM, SIOR",
      linked_deal_id: "d1",
      last_touch_on: "2026-12-07",
      next_followup_on: "2026-12-12",
      notes: "Submitted $22.80M all-cash LOI on Portway Logistics Center Bldg A ($250k EM, 45d feasibility / 30d close).",
      created_at: "2026-11-29T15:00:00Z",
    },
    {
      id: "cnt_mateo",
      name: "Mateo Alvarez",
      title: "VP Supply Chain",
      company: "Gulf Coast Cold Logistics LLC",
      role_type: "tenant_prospect",
      email: "m.alvarez@gulfcoastcold-demo.example",
      phone: "(713) 555-0162",
      assigned_agent_id: "ag1",
      assigned_agent_name: "Jordan Vance, CCIM, SIOR",
      linked_deal_id: "d2",
      last_touch_on: "2026-12-05",
      next_followup_on: "2026-12-11",
      notes: "85k–100k SF North Beltway 8 requirement; touring Portway Suite 200 (93,888 SF @ $10.25/SF NNN).",
      created_at: "2026-12-01T14:00:00Z",
    },
    {
      id: "cnt_carla",
      name: "Carla Morales",
      title: "Chief Financial Officer",
      company: "Sabine River Industrial Supply, Inc.",
      role_type: "tenant_prospect",
      email: "c.morales@sabineriver-demo.example",
      phone: "(713) 555-0177",
      assigned_agent_id: "ag1",
      assigned_agent_name: "Jordan Vance, CCIM, SIOR",
      linked_deal_id: "d1",
      last_touch_on: "2026-11-20",
      next_followup_on: "2027-01-15",
      notes: "Anchor Tenant in Portway Suite 100 (68,400 SF); certified Sealed Estoppel v2 ($62,500 security deposit).",
      created_at: "2026-11-18T14:00:00Z",
    },
    {
      id: "cnt_grant",
      name: "Grant Holloway",
      title: "Managing Broker",
      company: "Brazos Institutional Realty Advisors",
      role_type: "co_broker",
      email: "gholloway@brazosrealty-demo.example",
      phone: "(713) 555-0139",
      assigned_agent_id: "ag1",
      assigned_agent_name: "Jordan Vance, CCIM, SIOR",
      linked_deal_id: "d1",
      last_touch_on: "2026-12-06",
      next_followup_on: "2026-12-13",
      notes: "Cooperating buyer broker for Sunbelt Industrial Income REIT (1.00% cooperating split on Portway disposition).",
      created_at: "2026-11-29T15:00:00Z",
    },
  ];

  return { firm, agents, listings, inquiries, deals, drafts, activity, comparables, contacts };
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || `listing-${Date.now().toString(36)}`
  );
}

function defaultListingImage(assetClass: string, listingType: string): string {
  if (assetClass === "office") return "/images/prop-office.jpg";
  if (assetClass === "retail") return "/images/prop-retail.jpg";
  if (listingType === "for_sale") return "/images/prop-bayport.jpg";
  return "/images/prop-industrial.jpg";
}

function createInitialBrokerWorkspaceForOrg(ctx: WorkspaceRequestContext) {
  if (ctx.isDemo || !ctx.org || ctx.orgId === DEMO_BROKER_ORG_ID) {
    return createInitialBrokerWorkspace();
  }
  const org = ctx.org;
  const domain = org.custom_domain || `${org.slug}.factlot.com`;
  const theme = (["portfolio", "principal", "gallery", "index"].includes(String(org.site_theme))
    ? String(org.site_theme)
    : "portfolio") as BrokerFirmProfile["theme"];

  const firm: BrokerFirmProfile = {
    name: org.name,
    domain,
    theme,
    trec_broker_license: org.trec_broker_license || "TX #Pending",
    trec_iabs_url: `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(org.slug || "firm")}`,
    trec_cpn_url: "https://www.trec.texas.gov/forms/consumer-protection-notice",
    office_address: "Houston, TX",
    phone: "(713) 555-0100",
    require_listing_agreement: true,
  };

  const principalName = ctx.displayName || ctx.email?.split("@")[0] || "Managing Principal";
  const agents: BrokerAgent[] = [
    {
      id: `ag_${Date.now().toString(36)}`,
      name: principalName,
      title: org.title || "Managing Principal",
      role: "managing_broker",
      specialty: "Commercial Investment Sales & Agency Leasing",
      license_number: org.license_number || firm.trec_broker_license,
      email: ctx.email || `broker@${domain}`,
      phone: firm.phone,
      split_pct: 80,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 0,
      bio: `Managing Principal at ${org.name}, powered by FactLot's verified commercial real estate backbone.`,
      show_on_website: true,
      active: true,
      created_at: new Date().toISOString(),
    },
  ];

  const activity: BrokerActivityEntry[] = [
    {
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Initialized ${org.name} isolated brokerage workspace`,
      badge: "Workspace Ready",
      badge_class: "green",
    },
  ];

  return {
    firm,
    agents,
    listings: [] as BrokerWebsiteListing[],
    inquiries: [] as BrokerInboundLead[],
    deals: [] as BrokerDealItem[],
    drafts: [] as BrokerAiDraft[],
    activity,
    comparables: [] as BrokerComparableItem[],
    contacts: [] as BrokerCrmContact[],
  };
}

function fourYearsFromNowIso(): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() + 4);
  return d.toISOString();
}

function resolvePublicBaseUrl(c: { req: { header: (k: string) => string | undefined; url: string } }): string {
  const envOrigin = process.env.PUBLIC_SITE_ORIGIN?.trim();
  if (envOrigin && /^https?:\/\//i.test(envOrigin)) {
    return envOrigin.replace(/\/+$/, "");
  }
  const parsed = new URL(c.req.url);
  const fwdHost = (c.req.header("x-forwarded-host") ?? "").split(",")[0]!.trim();
  const host = fwdHost || (c.req.header("host") ?? "").split(",")[0]!.trim() || parsed.host;
  const fwdProto = (c.req.header("x-forwarded-proto") ?? "").split(",")[0]!.trim().toLowerCase();
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const proto = fwdProto || (isLocal ? parsed.protocol.replace(/:$/, "") : "https");
  return `${proto}://${host}`;
}

function validateSalesAgentTitle(role: BrokerAgent["role"], titleRaw: string): string | null {
  if (role === "managing_broker") return null;
  const title = titleRaw.trim();
  const impliesFirmControl =
    /\b(managing\s+broker|managing\s+principal|managing\s+director|managing\s+partner|designated\s+broker|broker\s+of\s+record|chief\s+executive|ceo|executive\s+director)\b/i.test(
      title,
    ) || /^(president|owner|principal)\b/i.test(title);
  const qualifiedAsAgent = /\b(sales\s+agent|broker\s+associate)\b/i.test(title);
  if (impliesFirmControl && !qualifiedAsAgent) {
    return `TREC 22 TAC §535.155(d) advertising guard: a non-managing license holder cannot use the title "${title}" without qualifying their status (e.g., append ", Sales Agent") because it implies control of the brokerage.`;
  }
  return null;
}

export function createBrokerRoutes(opts: {
  appPool: DbPool | null;
  sitePool?: DbPool | null;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
  getAuth: (c: { req: { raw: Request } }) => Promise<AuthContext | null>;
}) {
  const r = new Hono();

  async function loadBrokerWs(c: { req: { raw: Request } }) {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });
    const ws = await loadWorkspaceState(opts.appPool, ctx.orgId, "broker", () =>
      createInitialBrokerWorkspaceForOrg(ctx),
    );
    if (!Array.isArray((ws as { comparables?: unknown }).comparables)) {
      (ws as { comparables: BrokerComparableItem[] }).comparables = [];
    }
    return { ctx, ws };
  }

  // =========================================================================
  // LIVE MULTI-TENANT BROKERAGE CMS, ANALYTICS, SEO & AI-AGENT-NATIVE ENGINE
  // =========================================================================

  const memoryAnalytics: Array<{
    id: string;
    org_id: string;
    event_type: string;
    path: string;
    listing_slug: string | null;
    listing_name: string | null;
    agent_id: string | null;
    visitor_hash: string;
    referrer_host: string | null;
    utm_source: string | null;
    utm_medium: string | null;
    utm_campaign: string | null;
    visitor_kind: "human" | "ai_agent" | "search_bot";
    bot_name: string | null;
    device_type: string;
    created_at: string;
  }> = [];

  async function resolvePublicSiteState(c: {
    req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined; raw: Request; url: string };
  }) {
    const reqSlug = (c.req.query("org") ?? c.req.query("org_slug") ?? c.req.query("slug") ?? "").trim().toLowerCase();
    const reqDomain = (
      c.req.query("domain") ??
      c.req.header("x-forwarded-host") ??
      c.req.header("host") ??
      ""
    )
      .split(",")[0]!
      .trim()
      .toLowerCase();
    const baseUrl = resolvePublicBaseUrl(c);
    const pool = opts.sitePool ?? opts.appPool;
    if (pool) {
      const res = await pool.query<{ site: Record<string, unknown> | null }>(
        "SELECT public_site.get_workspace_site($1, $2) AS site",
        [reqDomain, reqSlug],
      );
      const site = res.rows[0]?.site;
      if (site) {
        const orgId = String(site.org_id);
        const slug = String(site.slug ?? "bayou-commercial");
        const domainStatus = String(site.domain_status ?? "active");
        const rawWs = site.workspace_state as ReturnType<typeof createInitialBrokerWorkspace> | null;
        let resolvedWs: ReturnType<typeof createInitialBrokerWorkspace>;
        if (!rawWs || !rawWs.firm) {
          resolvedWs =
            orgId === DEMO_BROKER_ORG_ID
              ? createInitialBrokerWorkspace()
              : {
                  firm: {
                    name: String(site.name ?? "Commercial Brokerage"),
                    domain: String(site.custom_domain ?? `${slug}.factlot.com`),
                    theme: (["portfolio", "principal", "gallery", "index"].includes(String(site.site_theme))
                      ? String(site.site_theme)
                      : "portfolio") as BrokerFirmProfile["theme"],
                    trec_broker_license: String(site.trec_broker_license ?? "TX #Pending"),
                    trec_iabs_url: `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(slug)}`,
                    trec_cpn_url: "https://www.trec.texas.gov/forms/consumer-protection-notice",
                    office_address: "Houston, TX",
                    phone: "(713) 555-0100",
                    require_listing_agreement: Boolean(site.require_listing_agreement),
                    seo_title: `${String(site.name ?? "Commercial Brokerage")} — Commercial Real Estate`,
                    seo_description: `${String(site.name ?? "Commercial Brokerage")} verified commercial listings powered by FactLot.`,
                    concierge_enabled: true,
                    ai_crawlers_allowed: true,
                  },
                  agents: [],
                  listings: [],
                  inquiries: [],
                  deals: [],
                  drafts: [],
                  activity: [],
                  comparables: [],
                  contacts: [],
                };
          if (opts.appPool && orgId === DEMO_BROKER_ORG_ID) {
            await saveWorkspaceState(opts.appPool, orgId, "broker", resolvedWs).catch(() => {});
          }
        } else {
          resolvedWs = {
            ...rawWs,
            comparables: Array.isArray(rawWs.comparables) ? rawWs.comparables : [],
            contacts: Array.isArray(rawWs.contacts) ? rawWs.contacts : [],
          };
        }
        return { orgId, slug, domainStatus, ws: resolvedWs, baseUrl };
      }
    }
    const { ws } = await loadBrokerWs(c);
    return { orgId: DEMO_BROKER_ORG_ID, slug: "bayou-commercial", domainStatus: "active", ws, baseUrl };
  }

  async function recordAnalyticsEvent(
    c: { req: { header: (k: string) => string | undefined } },
    ev: {
      orgId: string;
      eventType: string;
      path?: string;
      listingSlug?: string | null;
      listingName?: string | null;
      agentId?: string | null;
      referrer?: string | null;
      utmSource?: string | null;
      utmMedium?: string | null;
      utmCampaign?: string | null;
      hintKind?: string;
    },
  ) {
    const ua = c.req.header("user-agent") ?? "";
    const ip = (c.req.header("x-forwarded-for") ?? "0.0.0.0").split(",")[0]!.trim();
    const cls = classifyUserAgent(ua, ev.hintKind);
    const visitorHash = computeDailyVisitorHash(ev.orgId, ip, ua);
    const refHost = extractReferrerHost(ev.referrer ?? c.req.header("referer"));
    const pool = opts.sitePool ?? opts.appPool;
    if (pool) {
      await pool
        .query("SELECT public_site.record_site_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [
          ev.orgId,
          ev.eventType,
          ev.path || "/",
          ev.listingSlug || null,
          ev.listingName || null,
          ev.agentId || null,
          visitorHash,
          refHost,
          ev.utmSource || null,
          ev.utmMedium || null,
          ev.utmCampaign || null,
          cls.visitorKind,
          cls.botName,
          cls.deviceType,
        ])
        .catch(() => {});
      return;
    }
    memoryAnalytics.unshift({
      id: `ev_${Date.now().toString(36)}`,
      org_id: ev.orgId,
      event_type: ev.eventType,
      path: ev.path || "/",
      listing_slug: ev.listingSlug || null,
      listing_name: ev.listingName || null,
      agent_id: ev.agentId || null,
      visitor_hash: visitorHash,
      referrer_host: refHost,
      utm_source: ev.utmSource || null,
      utm_medium: ev.utmMedium || null,
      utm_campaign: ev.utmCampaign || null,
      visitor_kind: cls.visitorKind,
      bot_name: cls.botName,
      device_type: cls.deviceType,
      created_at: new Date().toISOString(),
    });
  }

  /** Public projection consumed by any brokerage's custom-domain visitor website. */
  r.get("/public-site", async (c) => {
    const { orgId, slug, domainStatus, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    const completedIabsUrl = resolveCompletedIabsUrl(ws.firm.trec_iabs_url, slug);
    const firmWithIabs: BrokerFirmProfile = { ...ws.firm, trec_iabs_url: completedIabsUrl };
    const publishedListings = (ws.listings || []).filter((l) => l.status === "published" && !l.archived_at);
    const verifiedListings = await Promise.all(
      publishedListings.map(async ({ listing_agreement: _la, entered_fields: _ef, archived_at: _aa, retention_until: _ru, ...publicListing }) => {
        const [v, parcelSnap] = await Promise.all([
          verifyListingAgainstParcel(publicListing, { allowOfflineFixture: !opts.appPool }),
          publicListing.record_id
            ? fetchRegistryParcel(publicListing.record_id, { allowOfflineFixture: !opts.appPool })
            : Promise.resolve(null),
        ]);
        const enriched = enrichBrokerListing(publicListing as unknown as Record<string, unknown>, parcelSnap);
        return {
          ...enriched,
          parcel_verified: v.parcel_verified,
          parcel_apn: v.parcel_apn ?? parcelSnap?.apn ?? null,
          hcad_latest_roll_dollars: parcelSnap?.latest_total_value ?? null,
          hcad_latest_tax_year: parcelSnap?.latest_tax_year ?? null,
        };
      }),
    );
    const jsonLd = buildBrokerJsonLd(firmWithIabs, slug, verifiedListings as unknown as BrokerWebsiteListing[], ws.agents || [], baseUrl);
    if (isDemo) c.header("X-Robots-Tag", "noindex, nofollow");
    return c.json({
      ok: true,
      org_id: orgId,
      slug,
      is_demo: isDemo,
      domain_status: domainStatus,
      firm: {
        name: firmWithIabs.name,
        domain: firmWithIabs.domain,
        theme: firmWithIabs.theme,
        trec_broker_license: firmWithIabs.trec_broker_license,
        trec_iabs_url: completedIabsUrl,
        trec_cpn_url: firmWithIabs.trec_cpn_url,
        office_address: firmWithIabs.office_address,
        phone: firmWithIabs.phone,
        seo_title: firmWithIabs.seo_title || `${firmWithIabs.name} — Greater Houston Commercial Real Estate`,
        seo_description:
          firmWithIabs.seo_description ||
          `${firmWithIabs.name} commercial listings linked to Harris County (HCAD) public records.`,
        seo_keywords: firmWithIabs.seo_keywords || "",
        concierge_enabled: firmWithIabs.concierge_enabled !== false,
        ai_crawlers_allowed: isDemo ? false : firmWithIabs.ai_crawlers_allowed !== false,
      },
      seo: {
        json_ld: jsonLd,
        iabs_url: completedIabsUrl,
        llms_txt_url: `/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`,
        facts_json_url: `/api/v1/broker/public-site/facts.json?slug=${encodeURIComponent(slug)}`,
        agent_card_url: `/api/v1/broker/public-site/agent.json?slug=${encodeURIComponent(slug)}`,
        sitemap_url: `/api/v1/broker/public-site/sitemap.xml?slug=${encodeURIComponent(slug)}`,
      },
      listings: verifiedListings,
      agents: (ws.agents || [])
        .filter((a) => a.active && a.show_on_website)
        .map((a) => ({
          id: a.id,
          name: a.name,
          title: a.title,
          specialty: a.specialty,
          license_number: a.license_number,
          email: a.email,
          phone: a.phone,
          photo_url: a.photo_url || null,
          bio: a.bio,
        })),
    });
  });

  /** Completed, print-ready 2026 TREC Form IABS 1-2 (SB 1968 & 22 TAC §531.20(b)). */
  r.get("/public-site/iabs", async (c) => {
    const { orgId, slug, ws } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    const html = renderCompletedTrecIabs2026Html({
      firm: ws.firm,
      slug,
      agents: ws.agents || [],
      isDemo,
      selectedAgentId: c.req.query("agent_id") || null,
    });
    const headers: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
    };
    if (isDemo) headers["x-robots-tag"] = "noindex, nofollow";
    return new Response(html, { status: 200, headers });
  });

  /** Single-Property Public Dossier (For Lease, For Sale & Flagship Showcase + Live 5-Yr HCAD Roll + JSON-LD). */
  r.get("/public-site/listings/:ListingSlug", async (c) => {
    const listingSlug = String(c.req.param("ListingSlug") ?? "").trim().toLowerCase();
    const { orgId, slug, domainStatus, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    const completedIabsUrl = resolveCompletedIabsUrl(ws.firm.trec_iabs_url, slug);
    const published = (ws.listings || []).filter((l) => l.status === "published" && !l.archived_at);
    const found = published.find((l) => l.slug.toLowerCase() === listingSlug || l.id.toLowerCase() === listingSlug);
    if (!found) {
      return c.json({ ok: false, code: "LISTING_NOT_FOUND", error: `Published listing '${listingSlug}' was not found.` }, 404);
    }

    await recordAnalyticsEvent(c, {
      orgId,
      eventType: "listing_view",
      path: `/listings/${found.slug}`,
      listingSlug: found.slug,
      listingName: found.name,
      agentId: found.agent_id,
    });

    const { listing_agreement: _la, entered_fields: _ef, archived_at: _aa, retention_until: _ru, ...publicListing } = found;
    const [v, parcelSnap] = await Promise.all([
      verifyListingAgainstParcel(publicListing, { allowOfflineFixture: !opts.appPool }),
      publicListing.record_id
        ? fetchRegistryParcel(publicListing.record_id, { allowOfflineFixture: !opts.appPool })
        : Promise.resolve(null),
    ]);
    const enriched = enrichBrokerListing(publicListing as unknown as Record<string, unknown>, parcelSnap);

    const publicAgents = (ws.agents || [])
      .filter((a) => a.active && a.show_on_website)
      .map((a) => ({
        id: a.id,
        name: a.name,
        title: a.title,
        role: a.role,
        specialty: a.specialty,
        license_number: a.license_number,
        email: a.email,
        phone: a.phone,
        photo_url: a.photo_url || null,
        bio: a.bio,
      }));
    const primaryAdvisor =
      publicAgents.find((a) => a.id === found.agent_id) ??
      publicAgents[0] ?? {
        id: found.agent_id,
        name: found.agent_name,
        title: "Commercial Advisor",
        role: "managing_broker",
        specialty: found.asset_class,
        license_number: found.agent_license,
        email: `advisory@${ws.firm.domain}`,
        phone: ws.firm.phone,
        photo_url: null,
        bio: "",
      };
    const secondaryAdvisor =
      (enriched.secondary_agent_id ? publicAgents.find((a) => a.id === enriched.secondary_agent_id) : null) ??
      publicAgents.find((a) => a.id !== primaryAdvisor.id) ??
      null;

    const relatedListings = await Promise.all(
      published
        .filter((l) => l.id !== found.id)
        .slice(0, 3)
        .map(async ({ listing_agreement: _a1, entered_fields: _e1, archived_at: _ar1, retention_until: _rt1, ...rel }) => {
          const rv = await verifyListingAgainstParcel(rel, { allowOfflineFixture: !opts.appPool });
          const rSnap = rel.record_id ? await fetchRegistryParcel(rel.record_id, { allowOfflineFixture: !opts.appPool }) : null;
          return {
            ...enrichBrokerListing(rel as unknown as Record<string, unknown>, rSnap),
            parcel_verified: rv.parcel_verified,
            parcel_apn: rv.parcel_apn ?? rSnap?.apn ?? null,
          };
        }),
    );

    const orgQuerySuffix = !isDemo && slug ? `?org=${encodeURIComponent(slug)}` : "";
    const listingUrl = `${baseUrl}/listings/${encodeURIComponent(found.slug)}${orgQuerySuffix}`;
    const flyerPrintUrl = `/flyer.html?slug=${encodeURIComponent(found.slug)}${slug ? `&org=${encodeURIComponent(slug)}` : ""}`;
    const flyerPdfUrl = `/api/v1/broker/public-site/listings/${encodeURIComponent(found.slug)}/flyer.pdf?org=${encodeURIComponent(slug)}`;
    const sealedPacketUrl = enriched.sealed_packet_token
      ? `/packet.html?t=${encodeURIComponent(enriched.sealed_packet_token)}`
      : null;

    const propertyJsonLd = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "RealEstateListing",
          "@id": `${listingUrl}#listing`,
          name: found.name,
          url: listingUrl,
          description: enriched.tagline || found.description,
          datePosted: found.published_at || found.created_at,
          image: `${baseUrl}${found.image}`,
          additionalProperty: [
            { "@type": "PropertyValue", name: "PageMode", value: enriched.page_mode },
            { "@type": "PropertyValue", name: "ListingType", value: found.listing_type },
            { "@type": "PropertyValue", name: "Submarket", value: found.submarket },
            { "@type": "PropertyValue", name: "FactLotRecordId", value: found.record_id || "unlinked" },
            { "@type": "PropertyValue", name: "AskingTermsReported", value: found.price_main },
          ],
          broker: {
            "@type": "RealEstateAgent",
            name: ws.firm.name,
            telephone: ws.firm.phone,
            identifier: ws.firm.trec_broker_license,
          },
        },
        ...(Array.isArray(enriched.faqs) && enriched.faqs.length > 0
          ? [
              {
                "@type": "FAQPage",
                "@id": `${listingUrl}#faq`,
                mainEntity: enriched.faqs.map((fq) => ({
                  "@type": "Question",
                  name: fq.q,
                  acceptedAnswer: { "@type": "Answer", text: fq.a },
                })),
              },
            ]
          : []),
      ],
    };

    if (isDemo) c.header("X-Robots-Tag", "noindex, nofollow");
    return c.json({
      ok: true,
      org_id: orgId,
      org_slug: slug,
      is_demo: isDemo,
      domain_status: domainStatus,
      firm: {
        ...ws.firm,
        trec_iabs_url: completedIabsUrl,
      },
      listing: {
        ...enriched,
        parcel_verified: v.parcel_verified,
        parcel_apn: v.parcel_apn ?? parcelSnap?.apn ?? null,
      },
      parcel_snapshot: parcelSnap,
      primary_advisor: primaryAdvisor,
      secondary_advisor: secondaryAdvisor,
      related_listings: relatedListings,
      links: {
        listing_url: listingUrl,
        listings_directory_url: `/listings${orgQuerySuffix}`,
        flyer_print_url: flyerPrintUrl,
        flyer_pdf_url: flyerPdfUrl,
        iabs_url: `${completedIabsUrl}${completedIabsUrl.includes("?") ? "&" : "?"}agent_id=${encodeURIComponent(primaryAdvisor.id)}`,
        sealed_packet_url: sealedPacketUrl,
      },
      json_ld: propertyJsonLd,
    });
  });

  /** Auto-Generated 4-Page CRECO-Style Vector PDF Flyer (or Custom Uploaded OM Override) + Page 4 2026 TREC IABS 1-2. */
  r.get("/public-site/listings/:ListingSlug/flyer.pdf", async (c) => {
    const listingSlug = String(c.req.param("ListingSlug") ?? "").trim().toLowerCase();
    const { orgId, slug, ws } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    const found = (ws.listings || []).find(
      (l) => !l.archived_at && (l.slug.toLowerCase() === listingSlug || l.id.toLowerCase() === listingSlug),
    );
    if (!found) {
      return c.json({ ok: false, code: "LISTING_NOT_FOUND", error: `Listing '${listingSlug}' not found.` }, 404);
    }

    await recordAnalyticsEvent(c, {
      orgId,
      eventType: "om_download",
      path: `/listings/${found.slug}/flyer.pdf`,
      listingSlug: found.slug,
      listingName: found.name,
      agentId: found.agent_id,
    });

    if (found.om_pdf_url && c.req.query("generated") !== "1") {
      return c.redirect(found.om_pdf_url, 302);
    }

    const parcelSnap = found.record_id
      ? await fetchRegistryParcel(found.record_id, { allowOfflineFixture: !opts.appPool })
      : null;
    const enriched = enrichBrokerListing(found as unknown as Record<string, unknown>, parcelSnap);

    const agents = ws.agents || [];
    const designated =
      agents.find((a) => a.role === "managing_broker") ??
      agents[0] ?? {
        name: found.agent_name || ws.firm.name,
        title: "Designated Managing Broker",
        license_number: ws.firm.trec_broker_license,
        email: `broker@${ws.firm.domain}`,
        phone: ws.firm.phone,
      };
    const primary =
      agents.find((a) => a.id === found.agent_id) ?? {
        name: found.agent_name || designated.name,
        title: "Listing Advisor",
        license_number: found.agent_license || ws.firm.trec_broker_license,
        email: designated.email,
        phone: ws.firm.phone,
      };
    const secondary = enriched.secondary_agent_id
      ? agents.find((a) => a.id === enriched.secondary_agent_id) ?? null
      : null;

    const pdfBytes = generateFourPageListingFlyerPdf({
      listing: enriched,
      firm: {
        name: ws.firm.name,
        domain: ws.firm.domain,
        trec_broker_license: ws.firm.trec_broker_license,
        office_address: ws.firm.office_address,
        phone: ws.firm.phone,
      },
      primaryAdvisor: {
        name: primary.name,
        title: primary.title,
        license_number: primary.license_number,
        email: primary.email,
        phone: primary.phone || ws.firm.phone,
      },
      secondaryAdvisor: secondary
        ? {
            name: secondary.name,
            title: secondary.title,
            license_number: secondary.license_number,
            email: secondary.email,
            phone: secondary.phone || ws.firm.phone,
          }
        : null,
      designatedBroker: {
        name: designated.name,
        license_number: designated.license_number,
        email: designated.email,
        phone: designated.phone || ws.firm.phone,
      },
      parcel: parcelSnap,
      isDemo,
    });

    const headers: Record<string, string> = {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${found.slug}-4page-flyer.pdf"`,
      "cache-control": "public, max-age=180",
    };
    if (isDemo) headers["x-robots-tag"] = "noindex, nofollow";
    return new Response(pdfBytes as unknown as BodyInit, { status: 200, headers });
  });

  /**
   * Bidirectional FactLot OS Deal-Flow Intake from Property Pages & Listings Directory:
   *  - `tour_request` | `space_inquiry` | `flyer_unlock` | `submit_loi` | `off_market_requirement`
   *  - Auto-creates/updates CRM Contact + Inbound Lead + Analytics Event, and stages a linked
   *    Sales or Leasing Kanban Deal for `submit_loi` and `tour_request`!
   */
  r.post("/public-site/listings/:ListingSlug/deal-flow", async (c) => {
    const listingSlug = String(c.req.param("ListingSlug") ?? "").trim().toLowerCase();
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    // Honeypot trap
    if (typeof b.website_url === "string" && b.website_url.trim()) {
      return c.json({ ok: true, trapped: true }, 200);
    }

    const name = String(b.name ?? "").trim();
    const email = String(b.email ?? "").trim();
    if (!name || !email || !email.includes("@")) {
      return c.json({ ok: false, error: "Valid name and work email are required." }, 400);
    }

    const actionKind = (
      ["tour_request", "space_inquiry", "flyer_unlock", "submit_loi", "off_market_requirement"].includes(String(b.action_kind))
        ? String(b.action_kind)
        : "space_inquiry"
    ) as "tour_request" | "space_inquiry" | "flyer_unlock" | "submit_loi" | "off_market_requirement";

    const { orgId: resolvedPublicOrgId, slug: publicOrgSlug, ws: publicWs } = await resolvePublicSiteState(c);
    const checkCtx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });
    // Route public property deal-flow strictly to the listing brokerage org when `?org=` / `?slug=` / custom domain
    // identifies a real tenant brokerage (even if the visitor is signed in as an Investor, Owner, or Tenant!),
    // falling back to the caller's signed-in brokerage only when no public org slug/domain was specified.
    const targetOrgId = !isDemoOrgId(resolvedPublicOrgId)
      ? resolvedPublicOrgId
      : !checkCtx.isDemo && checkCtx.org?.kind === "brokerage"
        ? checkCtx.orgId
        : resolvedPublicOrgId;
    const targetListing =
      (publicWs.listings || []).find((l) => l.slug.toLowerCase() === listingSlug || l.id.toLowerCase() === listingSlug) ?? null;

    const flyerPrintUrl = targetListing ? `/flyer.html?slug=${encodeURIComponent(targetListing.slug)}&org=${encodeURIComponent(publicOrgSlug)}` : null;
    const flyerPdfUrl = targetListing
      ? `/api/v1/broker/public-site/listings/${encodeURIComponent(targetListing.slug)}/flyer.pdf?slug=${encodeURIComponent(publicOrgSlug)}`
      : null;

    if (isDemoOrgId(targetOrgId) && checkCtx.isDemo && !opts.allowDemoWrites) {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error:
            "Live demo sandbox is read-only — sign in or create a free brokerage workspace to persist CRM contacts, leads, and Kanban deals.",
          demo_preview:
            actionKind === "flyer_unlock"
              ? { unlocked_preview: true, flyer_print_url: flyerPrintUrl, flyer_pdf_url: flyerPdfUrl }
              : null,
        },
        403,
      );
    }

    const ws = await loadWorkspaceState(opts.appPool, targetOrgId, "broker", createInitialBrokerWorkspace);
    if (!Array.isArray(ws.contacts)) ws.contacts = [];
    if (!Array.isArray(ws.inquiries)) ws.inquiries = [];
    if (!Array.isArray(ws.deals)) ws.deals = [];
    if (!Array.isArray(ws.activity)) ws.activity = [];

    const wsListing =
      (ws.listings || []).find((l) => l.slug.toLowerCase() === listingSlug || l.id.toLowerCase() === listingSlug) ??
      targetListing;
    const enrichedListing = wsListing ? enrichBrokerListing(wsListing as unknown as Record<string, unknown>, null) : null;
    const isSale = wsListing?.listing_type === "for_sale" || String(b.offer_type) === "sale";
    const company = String(b.company ?? "").trim() || "Private Principal";
    const phone = String(b.phone ?? "").trim();
    const spaceCategory = String(b.space_category ?? b.suite ?? "").trim();
    const useType = String(b.use_type ?? "").trim();
    const sfNeeded = String(b.sf_needed ?? "").trim();
    const timeline = String(b.timeline ?? "").trim();
    const tourDate = String(b.preferred_tour_date ?? "").trim();
    const rawMsg = String(b.message ?? "").trim();

    const detailParts = [
      spaceCategory ? `Space: ${spaceCategory}` : "",
      useType ? `Use: ${useType}` : "",
      sfNeeded ? `SF: ${sfNeeded}` : "",
      timeline ? `Timeline: ${timeline}` : "",
      tourDate ? `Preferred Tour: ${tourDate}` : "",
      b.offer_price_dollars ? `Offer Price: $${Number(b.offer_price_dollars).toLocaleString("en-US")}` : "",
      b.asking_rate_psf ? `Proposed Rate: $${Number(b.asking_rate_psf).toFixed(2)}/SF/yr` : "",
      b.term_months ? `Term: ${Number(b.term_months)} mos` : "",
      rawMsg,
    ].filter(Boolean);

    const interestLabel =
      actionKind === "flyer_unlock"
        ? "Offering Flyer / OM Unlock"
        : actionKind === "submit_loi"
          ? isSale
            ? "Purchase LOI Submitted"
            : "Lease Proposal / LOI Submitted"
          : actionKind === "tour_request"
            ? "Property Tour Request"
            : actionKind === "off_market_requirement"
              ? "Off-Market Requirement"
              : isSale
                ? "Investment Acquisition Inquiry"
                : "Space Leasing Inquiry";

    const assignedAdvisor =
      (wsListing ? (ws.agents || []).find((a) => a.id === wsListing.agent_id) : null) ?? ws.agents?.[0] ?? null;

    // 1. Upsert CRM Contact
    const todayIso = new Date().toISOString().slice(0, 10);
    const followupIso = addDays(todayIso, 2);
    let crmContact = ws.contacts.find((ct) => ct.email.toLowerCase() === email.toLowerCase());
    if (crmContact) {
      crmContact.last_touch_on = todayIso;
      crmContact.next_followup_on = followupIso;
      crmContact.notes = `${interestLabel}${wsListing ? ` (${wsListing.name})` : ""}: ${detailParts.join(" · ")}`.slice(0, 500);
    } else {
      crmContact = {
        id: `ct_${Date.now().toString(36)}`,
        name,
        title: String(b.title ?? "Principal"),
        company,
        role_type: isSale ? "investor_buyer" : "tenant_prospect",
        email,
        phone,
        assigned_agent_id: assignedAdvisor?.id ?? null,
        assigned_agent_name: assignedAdvisor?.name ?? null,
        linked_deal_id: null,
        last_touch_on: todayIso,
        next_followup_on: followupIso,
        notes: `${interestLabel}${wsListing ? ` (${wsListing.name})` : ""}: ${detailParts.join(" · ")}`.slice(0, 500),
        created_at: new Date().toISOString(),
      };
      ws.contacts.unshift(crmContact);
    }

    // 2. Create Inbound Lead
    const lead: BrokerInboundLead = {
      id: `ld_${Date.now().toString(36)}`,
      name,
      company,
      email,
      phone,
      interest: interestLabel,
      message: detailParts.join(" · ") || interestLabel,
      listing_slug: wsListing?.slug ?? (listingSlug !== "directory" ? listingSlug : null),
      agent_id: assignedAdvisor?.id ?? null,
      agent_name: assignedAdvisor?.name ?? null,
      created_at: new Date().toISOString(),
    };
    ws.inquiries.unshift(lead);

    // 3. Stage Kanban Deal automatically on Structured LOI or Tour Request
    let createdDeal: BrokerDealItem | null = null;
    if (actionKind === "submit_loi" || actionKind === "tour_request" || Boolean(b.auto_stage_deal)) {
      const parsedSfNum = Number(String(sfNeeded || wsListing?.sf || "0").replace(/[^0-9.]/g, "")) || 0;
      const offerDollars = Number(b.offer_price_dollars || 0);
      const ratePsf = Number(b.asking_rate_psf || 0);
      const termMos = Number(b.term_months || 60);
      const estVolume = isSale
        ? Math.max(0, Math.round(offerDollars))
        : ratePsf > 0 && parsedSfNum > 0
          ? Math.round(ratePsf * parsedSfNum * (termMos / 12))
          : 0;
      const estFee = estVolume > 0 ? Math.round(estVolume * (isSale ? 0.02 : 0.04)) : 0;

      createdDeal = {
        id: `d_flow_${Date.now().toString(36)}`,
        title: `${company} — ${wsListing ? wsListing.name : interestLabel}`,
        submarket: wsListing?.submarket ?? String(b.submarket ?? "Greater Houston"),
        asset_class: wsListing?.asset_class ?? String(b.asset_class ?? "Commercial"),
        deal_side: isSale ? "sale_buyer" : "lease_tenant",
        volume: estVolume,
        fee: estFee,
        stage: actionKind === "submit_loi" ? "loi_negotiation" : "touring",
        record_id: wsListing?.record_id ?? "",
        trec:
          actionKind === "submit_loi"
            ? "Structured Proposal / LOI Received · Deliver IABS 1-2 & Written Rep (§1101.806)"
            : "Property Tour Scheduled · SB 1968 IABS 1-2 Delivered",
        iabs_delivered_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      };
      ws.deals.unshift(createdDeal);
      crmContact.linked_deal_id = createdDeal.id;
    }

    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `${interestLabel} on ${wsListing?.name ?? "Listings Directory"} from ${name} (${company})${createdDeal ? ` -> staged in Kanban (${createdDeal.stage})` : ""}`,
      badge: actionKind === "submit_loi" ? "LOI -> Kanban" : actionKind === "flyer_unlock" ? "Flyer Unlock" : "Property Lead",
      badge_class: actionKind === "submit_loi" ? "gold" : "green",
    });

    await saveWorkspaceState(opts.appPool, targetOrgId, "broker", ws);
    await recordAnalyticsEvent(c, {
      orgId: targetOrgId,
      eventType: actionKind === "flyer_unlock" ? "om_download" : "lead_submit",
      path: wsListing ? `/listings/${wsListing.slug}` : "/listings",
      listingSlug: wsListing?.slug ?? null,
      listingName: wsListing?.name ?? null,
      agentId: assignedAdvisor?.id ?? null,
    });

    return c.json(
      {
        ok: true,
        action_kind: actionKind,
        lead,
        crm_contact: crmContact,
        deal: createdDeal,
        unlocked_flyer: {
          flyer_print_url: wsListing
            ? `/flyer.html?slug=${encodeURIComponent(wsListing.slug)}&org=${encodeURIComponent(publicOrgSlug)}`
            : flyerPrintUrl,
          flyer_pdf_url: wsListing
            ? `/api/v1/broker/public-site/listings/${encodeURIComponent(wsListing.slug)}/flyer.pdf?org=${encodeURIComponent(publicOrgSlug)}`
            : flyerPdfUrl,
        },
        sealed_packet_url: enrichedListing?.sealed_packet_token
          ? `/packet.html?t=${encodeURIComponent(enrichedListing.sealed_packet_token)}`
          : null,
      },
      201,
    );
  });

  /** Privacy-safe visitor & AI-agent event beacon (pageviews, listing opens, OM downloads). */
  r.post("/public-site/event", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const { orgId } = await resolvePublicSiteState(c);
    await recordAnalyticsEvent(c, {
      orgId,
      eventType: String(b.event_type ?? "pageview"),
      path: String(b.path ?? "/broker-site.html"),
      listingSlug: typeof b.listing_slug === "string" ? b.listing_slug : null,
      listingName: typeof b.listing_name === "string" ? b.listing_name : null,
      agentId: typeof b.agent_id === "string" ? b.agent_id : null,
      referrer: typeof b.referrer === "string" ? b.referrer : null,
      utmSource: typeof b.utm_source === "string" ? b.utm_source : null,
      utmMedium: typeof b.utm_medium === "string" ? b.utm_medium : null,
      utmCampaign: typeof b.utm_campaign === "string" ? b.utm_campaign : null,
    });
    return c.json({ ok: true }, 202);
  });

  /** Per-brokerage AI-Agent-Native llms.txt manifest (auto-tracks AI agent reads). */
  r.get("/public-site/llms.txt", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    await recordAnalyticsEvent(c, { orgId, eventType: "ai_llms_txt", path: "/llms.txt", hintKind: "ai_agent" });
    const firmWithIabs = { ...ws.firm, trec_iabs_url: resolveCompletedIabsUrl(ws.firm.trec_iabs_url, slug, baseUrl) };
    const txt = buildBrokerLlmsTxt(firmWithIabs, slug, ws.listings || [], ws.agents || [], baseUrl, isDemo);
    const headers: Record<string, string> = { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=120" };
    if (isDemo) headers["x-robots-tag"] = "noindex, nofollow";
    return new Response(txt, { status: 200, headers });
  });

  /** Per-brokerage canonical FactLot facts.json feed (auto-tracks AI agent reads). */
  r.get("/public-site/facts.json", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    await recordAnalyticsEvent(c, { orgId, eventType: "ai_facts_json", path: "/facts.json", hintKind: "ai_agent" });
    const firmWithIabs = { ...ws.firm, trec_iabs_url: resolveCompletedIabsUrl(ws.firm.trec_iabs_url, slug, baseUrl) };
    if (isDemo) c.header("X-Robots-Tag", "noindex, nofollow");
    return c.json(buildBrokerFactsJson(firmWithIabs, slug, ws.listings || [], ws.agents || [], baseUrl, isDemo));
  });

  /** Per-brokerage Google A2A Agent Card (agent.json). */
  r.get("/public-site/agent.json", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    await recordAnalyticsEvent(c, { orgId, eventType: "ai_agent_card", path: "/.well-known/agent.json", hintKind: "ai_agent" });
    if (isDemo) c.header("X-Robots-Tag", "noindex, nofollow");
    return c.json(buildBrokerAgentCard(ws.firm, slug, ws.listings || [], baseUrl, isDemo));
  });

  /** Per-brokerage dynamic XML Sitemap. */
  r.get("/public-site/sitemap.xml", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    await recordAnalyticsEvent(c, { orgId, eventType: "seo_sitemap", path: "/sitemap.xml" });
    const xml = buildBrokerSitemapXml(ws.firm, slug, isDemo ? [] : ws.listings || [], baseUrl);
    const headers: Record<string, string> = { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" };
    if (isDemo) headers["x-robots-tag"] = "noindex, nofollow";
    return new Response(xml, { status: 200, headers });
  });

  /** Per-brokerage AI-friendly robots.txt. */
  r.get("/public-site/robots.txt", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    const isDemo = isDemoOrgId(orgId);
    const txt = buildBrokerRobotsTxt(ws.firm, slug, baseUrl, isDemo);
    const headers: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300",
    };
    if (isDemo) headers["x-robots-tag"] = "noindex, nofollow";
    return new Response(txt, { status: 200, headers });
  });

  /** Approved-facts-only Deal Concierge embedded on the brokerage's public website. */
  r.post("/public-site/concierge", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { question?: string; slug?: string; domain?: string };
    const question = String(b.question ?? "").trim();
    if (question.length < 3) return c.json({ ok: false, error: "Please enter a question (min 3 characters)." }, 400);
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    await recordAnalyticsEvent(c, { orgId, eventType: "concierge_ask", path: "/concierge" });
    const result = await runBrokerConcierge({
      question,
      firm: ws.firm,
      slug,
      baseUrl,
      isDemo: isDemoOrgId(orgId),
      listings: ws.listings || [],
      agents: ws.agents || [],
    });
    return c.json({ ok: true, firm_name: ws.firm.name, ...result });
  });

  /** Public visitor inquiry submission -> flows directly into target Brokerage Admin Lead Inbox in Postgres. */
  r.post("/public-site/inquire", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    const email = String(b.email ?? "").trim();
    if (!name || !email) return c.json({ ok: false, error: "name and email are required" }, 400);
    const lead: BrokerInboundLead = {
      id: `ld_${Date.now().toString(36)}`,
      name,
      company: String(b.company ?? "").trim() || "Private Principal",
      email,
      phone: String(b.phone ?? "").trim(),
      interest: String(b.interest ?? "Leasing Inquiry").trim(),
      message: String(b.message ?? "").trim(),
      listing_slug: typeof b.listing_slug === "string" && b.listing_slug ? b.listing_slug : null,
      agent_id: typeof b.agent_id === "string" && b.agent_id ? b.agent_id : null,
      agent_name: typeof b.agent_name === "string" && b.agent_name ? b.agent_name : null,
      created_at: new Date().toISOString(),
    };

    const pool = opts.sitePool ?? opts.appPool;
    if (pool) {
      const reqSlug = String(b.slug ?? c.req.query("slug") ?? "").trim().toLowerCase();
      const reqDomain = String(b.domain ?? c.req.query("domain") ?? c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "")
        .split(",")[0]!
        .trim()
        .toLowerCase();
      let targetOrgId = typeof b.org_id === "string" && /^[0-9a-f-]{36}$/i.test(b.org_id) ? b.org_id : "";
      if (!targetOrgId) {
        const siteRes = await pool.query<{ site: { org_id?: string } | null }>(
          "SELECT public_site.get_workspace_site($1, $2) AS site",
          [reqDomain, reqSlug],
        );
        targetOrgId = siteRes.rows[0]?.site?.org_id ?? DEMO_BROKER_ORG_ID;
      }
      if (isDemoOrgId(targetOrgId) && !opts.allowDemoWrites) {
        const checkCtx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
          kind: "broker",
          firebaseProjectId: opts.firebaseProjectId,
          testBypassAuth: opts.testBypassAuth,
        });
        if (checkCtx.isDemo) {
          return c.json(
            {
              ok: false,
              code: "DEMO_READ_ONLY",
              error: "Live demo is read-only. Create your brokerage workspace to capture live website leads.",
            },
            403,
          );
        }
      }
      if (opts.appPool && targetOrgId === DEMO_BROKER_ORG_ID) {
        await loadWorkspaceState(opts.appPool, DEMO_BROKER_ORG_ID, "broker", createInitialBrokerWorkspace);
      }
      await pool.query("SELECT public_site.submit_workspace_inquiry($1, $2::jsonb)", [
        targetOrgId,
        JSON.stringify(lead),
      ]);
      await recordAnalyticsEvent(c, {
        orgId: targetOrgId,
        eventType: "lead_submit",
        path: "/inquire",
        listingSlug: lead.listing_slug,
        agentId: lead.agent_id,
      });
      return c.json({ ok: true, lead, org_id: targetOrgId }, 201);
    }

    const { ctx, ws } = await loadBrokerWs(c);
    if (ctx.isDemo && !opts.allowDemoWrites) {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error: "Live demo is read-only. Sign in or create a free brokerage workspace to test lead mutations.",
        },
        403,
      );
    }
    ws.inquiries.unshift(lead);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    await recordAnalyticsEvent(c, {
      orgId: ctx.orgId,
      eventType: "lead_submit",
      path: "/inquire",
      listingSlug: lead.listing_slug,
      agentId: lead.agent_id,
    });
    return c.json({ ok: true, lead }, 201);
  });

  /** Live Visitor & AI-Agent Analytics + SEO Readiness Audit (RLS-isolated per brokerage). */
  r.get("/workspace/analytics", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Brokerage Analytics",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);
    const days = Math.min(90, Math.max(7, Number(c.req.query("days") ?? 30)));
    const slug = ctx.org?.slug ?? "bayou-commercial";
    const domainStatus = ctx.org?.domain_status ?? "active";
    const baseUrl = resolvePublicBaseUrl(c);

    type EvRow = {
      event_type: string;
      path: string;
      listing_slug: string | null;
      listing_name: string | null;
      agent_id: string | null;
      visitor_hash: string | null;
      referrer_host: string | null;
      utm_source: string | null;
      visitor_kind: string;
      bot_name: string | null;
      device_type: string;
      created_at: string;
    };

    let rows: EvRow[] = [];
    if (opts.appPool) {
      rows = await withOrg(opts.appPool, ctx.orgId, async (client) => {
        const res = await client.query<EvRow>(
          `SELECT event_type, path, listing_slug, listing_name, agent_id, visitor_hash,
                  referrer_host, utm_source, visitor_kind, bot_name, device_type, created_at::text
             FROM app.site_analytics_events
            WHERE created_at >= now() - ($1::int || ' days')::interval
            ORDER BY created_at DESC
            LIMIT 2000`,
          [days],
        );
        return res.rows;
      });
    } else {
      rows = memoryAnalytics.filter((e) => e.org_id === ctx.orgId);
    }

    const humanEvents = rows.filter((r) => r.visitor_kind === "human");
    const aiEvents = rows.filter((r) => r.visitor_kind === "ai_agent");
    const searchBotEvents = rows.filter((r) => r.visitor_kind === "search_bot");
    const pageviews = rows.filter((r) => r.event_type === "pageview").length;
    const listingViews = rows.filter((r) => r.event_type === "listing_view").length;
    const omDownloads = rows.filter((r) => r.event_type === "om_download").length;
    const conciergeChats = rows.filter((r) => r.event_type === "concierge_ask").length;
    const leadSubmits = rows.filter((r) => r.event_type === "lead_submit").length;
    const uniqueVisitors = new Set(humanEvents.map((r) => r.visitor_hash).filter(Boolean)).size;
    const convDenom = Math.max(1, pageviews + listingViews);
    const conversionRatePct = Number(((leadSubmits / convDenom) * 100).toFixed(1));

    // 14-day daily chart series
    const seriesMap = new Map<string, { date: string; human: number; ai_agent: number; search_bot: number; leads: number }>();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      seriesMap.set(d, { date: d, human: 0, ai_agent: 0, search_bot: 0, leads: 0 });
    }
    for (const ev of rows) {
      const d = String(ev.created_at).slice(0, 10);
      const bucket = seriesMap.get(d);
      if (!bucket) continue;
      if (ev.visitor_kind === "ai_agent") bucket.ai_agent++;
      else if (ev.visitor_kind === "search_bot") bucket.search_bot++;
      else bucket.human++;
      if (ev.event_type === "lead_submit") bucket.leads++;
    }

    // Top listings breakdown
    const listingStats = new Map<string, { slug: string; name: string; views: number; om_downloads: number; leads: number }>();
    for (const l of ws.listings || []) {
      listingStats.set(l.slug, { slug: l.slug, name: l.name, views: 0, om_downloads: 0, leads: 0 });
    }
    for (const ev of rows) {
      if (!ev.listing_slug) continue;
      const cur = listingStats.get(ev.listing_slug) ?? {
        slug: ev.listing_slug,
        name: ev.listing_name || ev.listing_slug,
        views: 0,
        om_downloads: 0,
        leads: 0,
      };
      if (ev.event_type === "listing_view") cur.views++;
      if (ev.event_type === "om_download") cur.om_downloads++;
      if (ev.event_type === "lead_submit") cur.leads++;
      listingStats.set(ev.listing_slug, cur);
    }

    // Referrer / Traffic sources
    const sourceMap = new Map<string, { source: string; hits: number; kind: string }>();
    for (const ev of rows) {
      const label =
        ev.visitor_kind === "ai_agent"
          ? ev.bot_name || "AI Agent (llms.txt / facts.json)"
          : ev.utm_source
            ? `utm:${ev.utm_source}`
            : ev.referrer_host || "Direct / Custom Domain";
      const cur = sourceMap.get(label) ?? { source: label, hits: 0, kind: ev.visitor_kind };
      cur.hits++;
      sourceMap.set(label, cur);
    }

    // AI Bot breakdown
    const botMap = new Map<string, { bot: string; kind: string; hits: number; last_seen: string }>();
    for (const ev of [...aiEvents, ...searchBotEvents]) {
      const name = ev.bot_name || (ev.visitor_kind === "ai_agent" ? "AI Agent" : "Search Bot");
      const cur = botMap.get(name) ?? { bot: name, kind: ev.visitor_kind, hits: 0, last_seen: ev.created_at };
      cur.hits++;
      botMap.set(name, cur);
    }

    // Agent performance attribution (redact colleague cap_progress_pct for non-managing roles!)
    const canSeeAllCaps = hasPermission(ctx.role, "crm.commissions.manage");
    const callerEmailLower = (ctx.email ?? "").trim().toLowerCase();
    const agentPerf = (ws.agents || []).map((a) => {
      const assignedListings = (ws.listings || []).filter((l) => l.agent_id === a.id);
      const assignedSlugs = new Set(assignedListings.map((l) => l.slug));
      const views = rows.filter(
        (ev) => ev.event_type === "listing_view" && (ev.agent_id === a.id || (ev.listing_slug && assignedSlugs.has(ev.listing_slug))),
      ).length;
      const leads = (ws.inquiries || []).filter(
        (ld) => ld.agent_id === a.id || (ld.listing_slug && assignedSlugs.has(ld.listing_slug)),
      ).length;
      const isSelf = callerEmailLower.length > 0 && a.email.trim().toLowerCase() === callerEmailLower;
      return {
        agent_id: a.id,
        name: a.name,
        title: a.title,
        listings_count: assignedListings.length,
        views,
        leads,
        cap_progress_pct:
          canSeeAllCaps || isSelf
            ? a.annual_cap_dollars > 0
              ? Math.min(100, Math.round((a.ytd_house_dollars / a.annual_cap_dollars) * 100))
              : 100
            : null,
      };
    });

    const audit = computeSeoAiAudit(ws.firm, ws.listings || [], ws.agents || [], domainStatus);

    return c.json({
      ok: true,
      days,
      slug,
      summary: {
        total_events: rows.length,
        pageviews,
        unique_visitors: uniqueVisitors,
        listing_views: listingViews,
        om_downloads: omDownloads,
        concierge_chats: conciergeChats,
        lead_conversions: leadSubmits,
        conversion_rate_pct: conversionRatePct,
        human_hits: humanEvents.length,
        ai_agent_hits: aiEvents.length,
        search_bot_hits: searchBotEvents.length,
      },
      daily_series: [...seriesMap.values()],
      top_listings: [...listingStats.values()].sort((a, b) => b.views - a.views || b.leads - a.leads).slice(0, 8),
      traffic_sources: [...sourceMap.values()].sort((a, b) => b.hits - a.hits).slice(0, 10),
      ai_crawlers: [...botMap.values()].sort((a, b) => b.hits - a.hits),
      agent_performance: agentPerf,
      recent_events: rows.slice(0, 20),
      seo_ai_audit: audit,
      machine_endpoints: {
        public_site: `${baseUrl}/broker-site.html?slug=${encodeURIComponent(slug)}`,
        llms_txt: `${baseUrl}/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`,
        facts_json: `${baseUrl}/api/v1/broker/public-site/facts.json?slug=${encodeURIComponent(slug)}`,
        agent_card: `${baseUrl}/api/v1/broker/public-site/agent.json?slug=${encodeURIComponent(slug)}`,
        sitemap_xml: `${baseUrl}/api/v1/broker/public-site/sitemap.xml?slug=${encodeURIComponent(slug)}`,
        robots_txt: `${baseUrl}/api/v1/broker/public-site/robots.txt?slug=${encodeURIComponent(slug)}`,
      },
    });
  });

  /** Full Broker Back-End Admin Workspace (RBAC-isolated + intra-firm split redaction for non-managing brokers). */
  r.get("/workspace", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Broker Deal OS",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);

    let incomingMandates: Array<Record<string, unknown>> = [];
    let investorLois: unknown[] = [];
    let dbComparables: BrokerComparableItem[] = [];
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const [mRes, lRes, cRes] = await Promise.all([
          db.query<Record<string, unknown>>("SELECT * FROM app.list_incoming_mandates($1)", [ctx.orgId]),
          db.query("SELECT * FROM app.investor_lois WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 30"),
          db.query<Record<string, unknown>>("SELECT * FROM app.broker_comparables WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 100"),
        ]);
        incomingMandates = mRes.rows;
        investorLois = lRes.rows;
        dbComparables = cRes.rows.map(mapDbCompRow);
      }).catch(() => {});
    }
    const rawActiveListings = (ws.listings || []).filter((l) => !l.archived_at && l.status !== "archived");
    const activeListings = await Promise.all(
      rawActiveListings.map(async (l) => {
        const v = await verifyListingAgainstParcel(l, { allowOfflineFixture: !opts.appPool });
        const enriched = enrichBrokerListing(l as unknown as Record<string, unknown>, null) as unknown as BrokerWebsiteListing;
        return { ...enriched, parcel_verified: v.parcel_verified, parcel_apn: v.parcel_apn };
      }),
    );
    const activeInquiries = (ws.inquiries || []).filter((x) => !x.archived_at);
    const activeDeals = (ws.deals || []).filter((d) => !d.archived_at);
    const seenCompIds = new Set(dbComparables.map((x) => x.id));
    const activeComparables = [
      ...dbComparables,
      ...(((ws as { comparables?: BrokerComparableItem[] }).comparables || []).filter((cp) => !cp.archived_at && !seenCompIds.has(cp.id))),
    ];

    const activeContacts = ((ws as { contacts?: BrokerCrmContact[] }).contacts || []);
    const continuityAttestation = {
      data_portability: "1-click full JSON & CSV export (/api/v1/broker/workspace/export, /api/v1/broker/commissions/export.csv, /api/v1/broker/workspace/calendar.ics)",
      offline_seal_verification: "Apache-2.0 open-source @factlot/tools RFC 8785 + RFC 6962 Merkle + Ed25519 verifier runs 100% offline without FactLot servers",
      signing_key_custody: "Per-organization sender Ed25519 keypair isolated in Cloud SQL internal_keystore with FORCE ROW LEVEL SECURITY",
      infrastructure_resilience: "Google Cloud Run (us-east1) + PostgreSQL 17 automated point-in-time backups & TLS 1.3 / HSTS preload",
      public_pricing_alignment: "$0 Starter Free · $49/seat/mo FactLot OS Pro (5,000 calls/mo) · $599/mo FactLot OS Team & Brokerage (up to 15 seats, 5 API keys, 100,000 calls/mo — aligned with factlot.com/pricing)",
    };

    const payload = {
      ok: true,
      org_id: ctx.orgId,
      role: ctx.role,
      slug: ctx.org?.slug ?? "bayou-commercial",
      is_demo: ctx.isDemo,
      domain_status: ctx.org?.domain_status ?? "active",
      persisted: Boolean(opts.appPool),
      firm: ws.firm,
      listings: activeListings as unknown as Array<Record<string, unknown>>,
      agents: ws.agents as unknown as Array<Record<string, unknown>>,
      contacts: activeContacts,
      leasing_stages: BROKER_LEASING_STAGES,
      continuity_attestation: continuityAttestation,
      inquiries: activeInquiries,
      deals: activeDeals as unknown as Array<Record<string, unknown>>,
      comparables: activeComparables,
      drafts: ws.drafts,
      activity: ws.activity,
      incoming_mandates: incomingMandates,
      investor_lois: investorLois,
      stats: {
        published_listings: activeListings.filter((l) => l.status === "published").length,
        draft_listings: activeListings.filter((l) => l.status === "draft").length,
        active_agents: ws.agents.filter((a) => a.active).length,
        public_agents: ws.agents.filter((a) => a.active && a.show_on_website).length,
        crm_contacts: activeContacts.length,
        inbound_leads: activeInquiries.length,
        pending_drafts: ws.drafts.filter((d) => d.status === "pending").length,
        incoming_mandates: incomingMandates.filter((m) => (m as { status?: string }).status === "active").length,
        open_lois: investorLois.filter((l) => (l as { status?: string }).status === "submitted").length,
        comparables_count: activeComparables.length,
        sale_comps_count: activeComparables.filter((c) => c.comp_kind === "sale").length,
        lease_comps_count: activeComparables.filter((c) => c.comp_kind === "lease").length,
      },
    };
    return c.json(redactBrokerWorkspaceForRole(payload, ctx));
  });

  /** CRM Contacts & Companies Directory (`GET/POST /workspace/contacts`). */
  r.get("/workspace/contacts", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Broker CRM Contacts",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);
    return c.json({ ok: true, contacts: (ws as { contacts?: BrokerCrmContact[] }).contacts || [] });
  });

  r.post("/workspace/contacts", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "add CRM contact",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Partial<BrokerCrmContact>;
    const name = String(b.name ?? "").trim();
    const company = String(b.company ?? "").trim();
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!name || !company || !email.includes("@")) {
      return c.json({ ok: false, error: "name, company, and valid email are required." }, 400);
    }
    const validRoleTypes = ["owner_client", "investor_buyer", "tenant_prospect", "lender", "co_broker"] as const;
    const roleType = (validRoleTypes as readonly string[]).includes(String(b.role_type))
      ? (b.role_type as BrokerCrmContact["role_type"])
      : "investor_buyer";
    const assignedAgent = (ws.agents || []).find((a) => a.id === b.assigned_agent_id) ?? ws.agents?.[0];
    const contact: BrokerCrmContact = {
      id: `cnt_${Date.now().toString(36)}`,
      name,
      title: String(b.title ?? "Principal").trim(),
      company,
      role_type: roleType,
      email,
      phone: String(b.phone ?? "").trim(),
      assigned_agent_id: assignedAgent?.id ?? null,
      assigned_agent_name: assignedAgent?.name ?? null,
      linked_deal_id: b.linked_deal_id ? String(b.linked_deal_id).trim() : null,
      last_touch_on: new Date().toISOString().slice(0, 10),
      next_followup_on: b.next_followup_on ? String(b.next_followup_on).trim() : null,
      notes: b.notes ? String(b.notes).trim() : null,
      created_at: new Date().toISOString(),
    };
    const wsWithContacts = ws as typeof ws & { contacts?: BrokerCrmContact[] };
    wsWithContacts.contacts = [contact, ...(wsWithContacts.contacts || [])];
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", wsWithContacts);
    return c.json({ ok: true, contact }, 201);
  });

  /** RFC 5545 Calendar Sync (`.ics`) for Broker Deal Close Dates, Feasibility Deadlines, 1031 & Listing Expirations. */
  r.get("/workspace/calendar.ics", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Broker Calendar Feed",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);

    const events: Array<{ uid: string; date: string; summary: string; desc: string }> = [];
    for (const d of (ws.deals || []).filter((x) => !x.archived_at)) {
      const cd = d.contract_dates;
      if (cd?.feasibility_ends_on) {
        events.push({
          uid: `${d.id}-feas@factlot.com`,
          date: cd.feasibility_ends_on.replace(/-/g, ""),
          summary: `[Feasibility Ends] ${d.title}`,
          desc: `TXR-1801 Feasibility expiration for ${d.title} (${d.submarket}).`,
        });
      }
      if (cd?.target_close_on) {
        events.push({
          uid: `${d.id}-close@factlot.com`,
          date: cd.target_close_on.replace(/-/g, ""),
          summary: `[Target Close] ${d.title}`,
          desc: `Target closing / execution date for ${d.title} ($${Number(d.volume || 0).toLocaleString()}).`,
        });
      }
      if (d.exchange_1031?.active && d.exchange_1031.identification_45_day_due_on) {
        events.push({
          uid: `${d.id}-1031-45d@factlot.com`,
          date: d.exchange_1031.identification_45_day_due_on.replace(/-/g, ""),
          summary: `[1031 45-Day ID Deadline] ${d.title}`,
          desc: `IRC §1031 45-day replacement identification deadline.`,
        });
      }
    }
    for (const l of (ws.listings || []).filter((x) => !x.archived_at)) {
      if (l.listing_agreement?.expires_on) {
        events.push({
          uid: `${l.id}-la-exp@factlot.com`,
          date: l.listing_agreement.expires_on.replace(/-/g, ""),
          summary: `[Listing Agreement Expiry] ${l.name}`,
          desc: `Exclusive listing agreement expiration for ${l.name} (${l.record_id}).`,
        });
      }
    }
    for (const ct of ((ws as { contacts?: BrokerCrmContact[] }).contacts || [])) {
      if (ct.next_followup_on && /^\d{4}-\d{2}-\d{2}$/.test(ct.next_followup_on)) {
        events.push({
          uid: `${ct.id}-fup@factlot.com`,
          date: ct.next_followup_on.replace(/-/g, ""),
          summary: `[CRM Follow-Up] ${ct.name} (${ct.company})`,
          desc: ct.notes || `Scheduled CRM follow-up with ${ct.name}.`,
        });
      }
    }

    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//FactLot OS//Broker Deal & CRM Calendar//EN",
      "CALSCALE:GREGORIAN",
      `X-WR-CALNAME:${ws.firm.name} — FactLot Deal & CRM Deadlines`,
    ];
    for (const ev of events) {
      if (!/^\d{8}$/.test(ev.date)) continue;
      lines.push(
        "BEGIN:VEVENT",
        `UID:${ev.uid}`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${ev.date}`,
        `SUMMARY:${ev.summary.replace(/[\r\n]+/g, " ")}`,
        `DESCRIPTION:${ev.desc.replace(/[\r\n]+/g, " ")}`,
        "END:VEVENT",
      );
    }
    lines.push("END:VCALENDAR");
    return new Response(lines.join("\r\n"), {
      status: 200,
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": `attachment; filename="${slugify(ws.firm.name)}-crm-calendar.ics"`,
      },
    });
  });

  /** Listing CSV / JSON Bulk Import (`POST /workspace/listings/import`) so nothing is keyed twice. */
  r.post("/workspace/listings/import", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.listings.draft",
      actionLabel: "import listings",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      csv_text?: string;
      listings?: Array<Record<string, unknown>>;
    };

    let rawItems: Array<Record<string, unknown>> = Array.isArray(b.listings) ? b.listings : [];
    if (!rawItems.length && typeof b.csv_text === "string" && b.csv_text.trim()) {
      const lines = b.csv_text.trim().split(/\r?\n/).filter((ln) => ln.trim());
      if (lines.length >= 2) {
        const headers = lines[0]!.split(",").map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_"));
        rawItems = lines.slice(1).map((ln) => {
          const cols = ln.split(",").map((v) => v.trim().replace(/^"|"$/g, ""));
          const obj: Record<string, unknown> = {};
          headers.forEach((h, idx) => {
            obj[h] = cols[idx] ?? "";
          });
          return obj;
        });
      }
    }

    if (!rawItems.length) {
      return c.json({ ok: false, error: "Provide listings array or csv_text with header + >=1 row." }, 400);
    }

    const leadAgent = ws.agents?.[0];
    const imported: BrokerWebsiteListing[] = [];
    for (const item of rawItems.slice(0, 50)) {
      const name = String(item.name ?? item.property_name ?? "").trim();
      const address = String(item.address ?? "").trim();
      if (!name || !address) continue;
      const assetClassRaw = String(item.asset_class ?? "industrial").toLowerCase();
      const assetClass: "industrial" | "office" | "retail" =
        assetClassRaw.includes("office") ? "office" : assetClassRaw.includes("retail") ? "retail" : "industrial";
      const listingTypeRaw = String(item.listing_type ?? "for_lease").toLowerCase();
      const listingType: "for_lease" | "for_sale" = listingTypeRaw.includes("sale") ? "for_sale" : "for_lease";
      const sfStr = String(item.sf ?? item.rentable_sf ?? "25,000 SF").trim();
      const priceMain = String(item.price_main ?? item.asking_price ?? item.asking_rent ?? "Contact Advisor").trim();
      const recordId = String(item.record_id ?? item.parcel_record_id ?? "").trim();
      const lst: BrokerWebsiteListing = {
        id: `lst_imp_${Date.now().toString(36)}_${imported.length}`,
        slug: slugify(name),
        name,
        submarket: String(item.submarket ?? "Greater Houston").trim(),
        address,
        asset_class: assetClass,
        listing_type: listingType,
        badge: listingType === "for_sale" ? "For Sale (Draft Import)" : "For Lease (Draft Import)",
        price_main: priceMain,
        price_sub: String(item.price_sub ?? (listingType === "for_sale" ? "Reported Asking" : "NNN")).trim(),
        sf: sfStr.toLowerCase().includes("sf") ? sfStr : `${sfStr} SF`,
        area_basis: "rentable",
        spec2_lbl: "Provenance",
        spec2_val: recordId ? "HCAD Linked" : "Draft Import",
        spec3_lbl: "Submarket",
        spec3_val: String(item.submarket ?? "Houston").trim(),
        record_id: recordId,
        image: defaultListingImage(assetClass, listingType),
        description: String(item.description ?? `${name} at ${address}. Imported to draft queue pending listing agreement check.`).trim(),
        agent_id: leadAgent?.id ?? "ag1",
        agent_name: leadAgent?.name ?? "Designated Broker",
        agent_license: leadAgent?.license_number ?? ws.firm.trec_broker_license,
        listing_agreement: { signed: Boolean(item.listing_agreement_signed) },
        status: "draft",
        published_at: null,
        created_at: new Date().toISOString(),
      };
      imported.push(lst);
    }

    if (!imported.length) {
      return c.json({ ok: false, error: "No valid rows with name and address found in import payload." }, 400);
    }
    ws.listings = [...imported, ...(ws.listings || [])];
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, imported_count: imported.length, listings: imported }, 201);
  });

  /** 1-Click Portable Brokerage Workspace Export & Continuity Bundle (`GET /workspace/export`). */
  r.get("/workspace/export", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker"],
      surfaceLabel: "Brokerage Full Data Export",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);

    return c.json({
      ok: true,
      schema: "factlot.workspace_export.broker.v1",
      exported_at: new Date().toISOString(),
      org_id: ctx.orgId,
      is_demo: ctx.isDemo,
      continuity_attestation: {
        lock_in_free: true,
        offline_verifier_package: "@factlot/tools (Apache-2.0)",
        database_engine: "Cloud SQL PostgreSQL 17 with FORCE ROW LEVEL SECURITY",
        signing_key_scope: "sender_organization_keypair",
      },
      firm: ws.firm,
      agents: ws.agents,
      contacts: (ws as { contacts?: BrokerCrmContact[] }).contacts || [],
      deals: (ws.deals || []).filter((d) => !d.archived_at),
      listings: (ws.listings || []).filter((l) => !l.archived_at),
      comparables: (ws as { comparables?: BrokerComparableItem[] }).comparables || [],
      inquiries: (ws.inquiries || []).filter((q) => !q.archived_at),
    });
  });

  /** Accept an incoming Owner Listing Agreement / Mandate -> creates a persisted Deal in Broker Kanban. */
  r.post("/workspace/mandates/:id/accept", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "accept Owner listing agreement",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    let mandateRow: Record<string, unknown> | null = null;
    if (opts.appPool && /^[0-9a-f-]{36}$/i.test(id)) {
      mandateRow = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const res = await db.query<Record<string, unknown>>(
          "SELECT * FROM app.mark_mandate_accepted($1::uuid, $2::uuid)",
          [id, ctx.orgId],
        );
        return res.rows[0] ?? null;
      });
    }
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(mandateRow?.title ?? mandateRow?.property_name ?? b.title ?? "").trim();
    if (!title) return c.json({ ok: false, error: "Mandate not found or missing title" }, 404);
    const mandateType = String(mandateRow?.mandate_type ?? b.mandate_type ?? "Investment Disposition");
    const rowVol = mandateRow?.volume_cents ? Math.round(Number(mandateRow.volume_cents) / 100) : null;
    const rowFee = mandateRow?.fee_cents ? Math.round(Number(mandateRow.fee_cents) / 100) : null;
    const volume = Math.max(0, Number(rowVol ?? b.volume ?? 0));
    const fee = Math.max(0, Number(rowFee ?? b.fee ?? 0));
    const deal: BrokerDealItem = {
      id: `d_mnd_${Date.now().toString(36)}`,
      title: title.includes("—") ? title : `${title} — ${mandateType}`,
      submarket: String(mandateRow?.submarket ?? b.submarket ?? "Greater Houston"),
      asset_class: String(mandateRow?.asset_class ?? b.asset_class ?? "Commercial"),
      deal_side: mandateType.toLowerCase().includes("leas") ? "lease_landlord" : "sale_seller",
      volume,
      fee,
      stage: "prospecting",
      record_id: String(mandateRow?.record_id ?? b.record_id ?? "").trim(),
      trec: "Seller/Landlord Exclusive Listing Agreement",
      representation_agreement: {
        signed: true,
        starts_on: typeof mandateRow?.starts_on === "string" ? mandateRow.starts_on : new Date().toISOString().slice(0, 10),
        expires_on: typeof mandateRow?.expires_on === "string" ? mandateRow.expires_on : null,
      },
      created_at: new Date().toISOString(),
    };
    ws.deals.unshift(deal);

    // Upstream OS Backbone Loop: Auto-provision a linked Draft Property Page & 4-Page Flyer from accepted Owner Mandate!
    const existingListing = (ws.listings || []).find(
      (l) => !l.archived_at && ((deal.record_id && l.record_id === deal.record_id) || l.linked_deal_id === deal.id),
    );
    let draftListing: BrokerWebsiteListing | null = existingListing ?? null;
    if (!draftListing) {
      const parcelSnap = deal.record_id
        ? await fetchRegistryParcel(deal.record_id, { allowOfflineFixture: !opts.appPool })
        : null;
      const isLeaseMandate = (deal.deal_side ?? "").startsWith("lease");
      const hydrated = buildHydratedListingDraft(
        {
          name: title,
          submarket: deal.submarket,
          asset_class: deal.asset_class.toLowerCase(),
          listing_type: isLeaseMandate ? "for_lease" : "for_sale",
          page_mode: isLeaseMandate ? "for_lease" : "for_sale",
          record_id: deal.record_id,
          price_main: !isLeaseMandate && volume > 0 ? `$${volume.toLocaleString("en-US")}` : "Contact Advisor for Terms",
        },
        parcelSnap,
      ).hydrated;
      const leadAgent = ws.agents[0];
      draftListing = {
        id: `lst_mnd_${Date.now().toString(36)}`,
        slug: `${slugify(title)}-${Date.now().toString(36).slice(-3)}`,
        name: title,
        submarket: deal.submarket,
        address: String(hydrated.address || `${deal.submarket} · Houston, TX`),
        asset_class: (["industrial", "office", "retail"].includes(deal.asset_class.toLowerCase())
          ? deal.asset_class.toLowerCase()
          : "industrial") as "industrial" | "office" | "retail",
        listing_type: isLeaseMandate ? "for_lease" : "for_sale",
        page_mode: isLeaseMandate ? "for_lease" : "for_sale",
        flyer_email_gated: !isLeaseMandate,
        badge: isLeaseMandate ? `For Lease · ${deal.asset_class}` : `Investment Sale · ${deal.asset_class}`,
        price_main: String(hydrated.price_main),
        price_sub: isLeaseMandate
          ? "Owner Mandate Accepted · Landlord's Exclusive Broker"
          : "Owner Mandate Accepted · Seller's Exclusive Broker",
        sf: String(hydrated.sf || ""),
        spec2_val: String(hydrated.spec2_val || ""),
        spec2_lbl: String(hydrated.spec2_lbl || ""),
        spec3_val: String(hydrated.spec3_val || ""),
        spec3_lbl: String(hydrated.spec3_lbl || ""),
        record_id: deal.record_id,
        image: defaultListingImage(
          (["industrial", "office", "retail"].includes(deal.asset_class.toLowerCase())
            ? deal.asset_class.toLowerCase()
            : "industrial") as "industrial" | "office" | "retail",
          isLeaseMandate ? "for_lease" : "for_sale",
        ),
        description: String(hydrated.description || ""),
        agent_id: leadAgent?.id ?? "ag_1",
        agent_name: leadAgent?.name ?? ws.firm.name,
        agent_license: leadAgent?.license_number ?? ws.firm.trec_broker_license,
        linked_deal_id: deal.id,
        listing_agreement: {
          signed: true,
          starts_on: deal.representation_agreement?.starts_on ?? new Date().toISOString().slice(0, 10),
          expires_on: deal.representation_agreement?.expires_on ?? null,
        },
        highlights: hydrated.highlights,
        strong_fits: hydrated.strong_fits,
        suites: hydrated.suites,
        demographics: hydrated.demographics,
        nearby_anchors: hydrated.nearby_anchors,
        faqs: hydrated.faqs,
        status: "draft",
        published_at: null,
        created_at: new Date().toISOString(),
      };
      ws.listings.unshift(draftListing);
    }

    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Accepted Owner listing agreement into Deal Pipeline & staged Draft Property Page: ${deal.title}`,
      badge: "Agreement Accepted",
      badge_class: "green",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal, draft_listing: draftListing, mandate_id: id }, 201);
  });

  /** Convert an Inbound Website Lead into a persisted Deal in Broker Kanban (zero invented volume/fee/parcel!). */
  r.post("/workspace/leads/:id/convert", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "convert website lead into deal",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const lead = ws.inquiries.find((x) => x.id === id && !x.archived_at);
    if (!lead) return c.json({ ok: false, error: "Lead not found" }, 404);
    const matchedListing = lead.listing_slug ? ws.listings.find((l) => l.slug === lead.listing_slug) : undefined;
    const isSale = lead.interest.toLowerCase().includes("sale") || matchedListing?.listing_type === "for_sale";
    const deal: BrokerDealItem = {
      id: `d_ld_${Date.now().toString(36)}`,
      title: `${lead.company || lead.name} — ${lead.interest}`,
      submarket: matchedListing?.submarket || "Greater Houston",
      asset_class: matchedListing?.asset_class || (isSale ? "Investment Sale" : "Leasing"),
      deal_side: isSale ? "sale_buyer" : "lease_tenant",
      volume: 0,
      fee: 0,
      stage: "prospecting",
      record_id: matchedListing?.record_id || "",
      trec: "Inbound Lead · Deliver IABS 1-2 & Written Rep Agreement (§1101.806)",
      created_at: new Date().toISOString(),
    };
    ws.deals.unshift(deal);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Converted website lead (${lead.name} · ${lead.company}) into Prospecting Deal`,
      badge: "Lead -> Deal",
      badge_class: "green",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal, lead_id: id }, 201);
  });

  /** Live Custom-Domain DNS Verification Check (Managing Broker only). */
  r.post("/workspace/domain/verify", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.settings.manage",
      actionLabel: "verify custom brokerage domain",
    });
    if (!check.ok) return c.json(check.body, check.status);
    const b = (await c.req.json().catch(() => ({}))) as { domain?: string };
    const hostname = String(b.domain ?? ws.firm.domain ?? "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/|\/.*$/g, "");
    if (!hostname || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(hostname)) {
      return c.json({ ok: false, error: "Valid custom domain hostname is required" }, 400);
    }

    const slug = ctx.org?.slug ?? "bayou-commercial";
    const expectedTxt = `factlot-verify=${slug}`;
    const expectedCnameTarget = process.env.CUSTOM_DOMAIN_CNAME_TARGET || "sites.factlot.com";

    let cnameFound: string[] = [];
    let txtFound: string[] = [];
    try {
      cnameFound = await resolveCname(hostname);
    } catch {
      cnameFound = [];
    }
    try {
      const rawTxt = await resolveTxt(`_factlot.${hostname}`);
      txtFound = rawTxt.map((parts) => parts.join(""));
    } catch {
      txtFound = [];
    }

    const verified =
      cnameFound.some((t) => t.toLowerCase().replace(/\.$/, "") === expectedCnameTarget) ||
      txtFound.some((t) => t.trim() === expectedTxt);
    const status = verified ? "active" : "pending";

    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (client) => {
        await client.query(
          `INSERT INTO app.tenant_domains (org_id, hostname, is_primary, verification_status, verified_at)
           VALUES ($1, $2, true, $3, CASE WHEN $3 = 'active' THEN now() ELSE NULL END)
           ON CONFLICT (hostname) DO UPDATE
             SET verification_status = EXCLUDED.verification_status,
                 verified_at = CASE WHEN EXCLUDED.verification_status = 'active' THEN now() ELSE app.tenant_domains.verified_at END`,
          [ctx.orgId, hostname, status],
        );
      }).catch(() => {});
    }

    return c.json({
      ok: true,
      hostname,
      verified,
      status,
      dns_records: [
        { type: "CNAME", host: hostname, value: expectedCnameTarget },
        { type: "TXT", host: `_factlot.${hostname}`, value: expectedTxt },
      ],
      observed: { cname: cnameFound, txt: txtFound },
    });
  });

  /** Create a new deal in the live Broker Pipeline Kanban (full Houston CRE lifecycle: rep agreement, intermediary, TXR-1801 dates, 1031 clock, Ch. 62 lien). */
  r.post("/workspace/deals", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "create brokerage deal",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(b.title ?? "").trim();
    if (!title) return c.json({ ok: false, error: "title is required" }, 400);
    const stage = ((BROKER_DEAL_STAGES as readonly string[]).includes(String(b.stage))
      ? String(b.stage)
      : "prospecting") as BrokerDealStage;
    const dealSide = (["sale_seller", "sale_buyer", "lease_landlord", "lease_tenant"].includes(String(b.deal_side))
      ? String(b.deal_side)
      : "lease_landlord") as NonNullable<BrokerDealItem["deal_side"]>;

    const volume = Math.max(0, Number(b.volume ?? 0));
    const commPct = b.commission_pct !== undefined && Number(b.commission_pct) >= 0 ? Number(b.commission_pct) : null;
    const fee =
      b.fee !== undefined && Number(b.fee) >= 0
        ? Number(b.fee)
        : commPct !== null && volume > 0
          ? Math.round((volume * commPct) / 100)
          : 0;

    // F17: Deterministic 1031 Exchange 45/180-day deadlines when relinquished closing date is attached!
    let exchange1031Info: BrokerDealItem["exchange_1031"] = null;
    if (typeof b.exchange_1031_relinquished_close_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.exchange_1031_relinquished_close_on)) {
      const closeDt = b.exchange_1031_relinquished_close_on;
      try {
        const calc1031 = exchange1031({
          relinquished_transfer_date: closeDt,
          relinquished: { sale_price: Math.max(1, volume || 1_000_000), selling_expenses: 0, debt_relieved: 0 },
          cash_received_at_sale: 0,
        });
        const v1031 = calc1031.value as unknown as Record<string, unknown>;
        exchange1031Info = {
          active: true,
          relinquished_close_on: closeDt,
          identification_45_day_due_on: String(v1031.identification_deadline ?? addDays(closeDt, 45)),
          completion_180_day_due_on: String(v1031.exchange_period_deadline ?? addDays(closeDt, 180)),
          formula: `${calc1031.formula.id}@${calc1031.formula.version}`,
        };
      } catch {
        exchange1031Info = {
          active: true,
          relinquished_close_on: closeDt,
          identification_45_day_due_on: addDays(closeDt, 45),
          completion_180_day_due_on: addDays(closeDt, 180),
          formula: "calc.exchange_1031@1",
        };
      }
    }

    const effectiveOn = typeof b.effective_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.effective_on) ? b.effective_on : null;
    const feasDays = b.feasibility_days !== undefined && Number(b.feasibility_days) > 0 ? Number(b.feasibility_days) : null;
    const targetCloseOn = typeof b.target_close_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.target_close_on) ? b.target_close_on : null;

    const deal: BrokerDealItem = {
      id: `d_${Date.now().toString(36)}`,
      title,
      submarket: String(b.submarket ?? "Greater Houston").trim() || "Greater Houston",
      asset_class: String(b.asset_class ?? "Commercial").trim() || "Commercial",
      deal_side: dealSide,
      volume,
      fee,
      stage,
      // ZERO fallback to demo par_GKAQ9YCGEMN95! (F1)
      record_id: String(b.record_id ?? "").trim(),
      trec: String(b.trec ?? (dealSide.startsWith("sale") ? "Seller/Buyer Brokerage" : "Landlord/Tenant Brokerage")).trim(),
      iabs_delivered_at: b.iabs_delivered ? new Date().toISOString() : null,
      representation_agreement:
        b.representation_agreement && typeof b.representation_agreement === "object"
          ? (b.representation_agreement as BrokerDealItem["representation_agreement"])
          : b.representation_agreement_signed !== undefined
            ? {
                signed: Boolean(b.representation_agreement_signed),
                commission_pct: commPct,
                installments: dealSide.startsWith("lease") ? "50% at execution, 50% at rent commencement" : "100% at closing",
              }
            : null,
      intermediary:
        b.intermediary && typeof b.intermediary === "object"
          ? (b.intermediary as BrokerDealItem["intermediary"])
          : null,
      cooperating_broker:
        b.cooperating_broker && typeof b.cooperating_broker === "object"
          ? (b.cooperating_broker as BrokerDealItem["cooperating_broker"])
          : null,
      contract_dates:
        effectiveOn || feasDays || targetCloseOn
          ? {
              effective_on: effectiveOn,
              earnest_money_dollars: b.earnest_money_dollars !== undefined ? Number(b.earnest_money_dollars) : null,
              feasibility_days: feasDays,
              feasibility_ends_on: effectiveOn && feasDays ? addDays(effectiveOn, feasDays) : null,
              target_close_on: targetCloseOn,
            }
          : null,
      escrow_party:
        b.escrow_party && typeof b.escrow_party === "object"
          ? (b.escrow_party as BrokerDealItem["escrow_party"])
          : null,
      houston_diligence:
        b.houston_diligence && typeof b.houston_diligence === "object"
          ? (b.houston_diligence as BrokerDealItem["houston_diligence"])
          : null,
      exchange_1031: exchange1031Info,
      commission_schedule:
        commPct !== null || targetCloseOn
          ? {
              formula_kind: dealSide.startsWith("lease") ? "lease_pct" : commPct !== null ? "sale_pct" : "fixed",
              rate_pct: commPct,
              coop_share_pct: b.coop_share_pct !== undefined ? Number(b.coop_share_pct) : null,
              lease_split: dealSide.startsWith("lease") ? "50_signing_50_commencement" : null,
              // F12: Texas Property Code Ch. 62 Broker's Lien notice reminder before closing!
              ch62_lien_notice_due_on: targetCloseOn ? addDays(targetCloseOn, -3) : null,
            }
          : null,
      created_at: new Date().toISOString(),
    };
    ws.deals.unshift(deal);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Created deal: ${deal.title}${deal.record_id ? ` (${deal.record_id})` : ""}`,
      badge: "New Deal",
      badge_class: "green",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal }, 201);
  });

  /** Advance or update a deal (stages, contract dates, title/escrow, Houston diligence, 1031 clock, intermediary, cooperating broker). */
  r.patch("/workspace/deals/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "update brokerage deal",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const deal = ws.deals.find((d) => d.id === id && !d.archived_at);
    if (!deal) return c.json({ ok: false, error: "Deal not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if ((BROKER_DEAL_STAGES as readonly string[]).includes(String(b.stage))) {
      deal.stage = String(b.stage) as BrokerDealStage;
      ws.activity.unshift({
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `Moved "${deal.title}" to ${deal.stage}`,
        badge: "Pipeline",
        badge_class: "gold",
      });
    }
    if (typeof b.volume === "number" && Number.isFinite(b.volume) && b.volume >= 0) deal.volume = b.volume;
    if (typeof b.fee === "number" && Number.isFinite(b.fee) && b.fee >= 0) deal.fee = b.fee;
    if (typeof b.record_id === "string") deal.record_id = b.record_id.trim();
    if (b.representation_agreement && typeof b.representation_agreement === "object") {
      deal.representation_agreement = { ...(deal.representation_agreement ?? { signed: false }), ...(b.representation_agreement as Record<string, unknown>) };
    }
    if (b.intermediary && typeof b.intermediary === "object") {
      deal.intermediary = { ...(deal.intermediary ?? { active: false }), ...(b.intermediary as Record<string, unknown>) };
    }
    if (b.cooperating_broker && typeof b.cooperating_broker === "object") {
      deal.cooperating_broker = b.cooperating_broker as BrokerDealItem["cooperating_broker"];
    }
    if (b.contract_dates && typeof b.contract_dates === "object") {
      const incomingDates = b.contract_dates as Record<string, unknown>;
      const merged = { ...(deal.contract_dates ?? {}), ...incomingDates } as NonNullable<BrokerDealItem["contract_dates"]>;
      if (
        merged.effective_on &&
        merged.feasibility_days !== null &&
        merged.feasibility_days !== undefined &&
        Number(merged.feasibility_days) > 0 &&
        (incomingDates.effective_on !== undefined || incomingDates.feasibility_days !== undefined || !merged.feasibility_ends_on)
      ) {
        merged.feasibility_ends_on = addDays(merged.effective_on, Number(merged.feasibility_days));
      }
      if (merged.target_close_on && /^\d{4}-\d{2}-\d{2}$/.test(merged.target_close_on)) {
        deal.commission_schedule = {
          ...(deal.commission_schedule ?? {
            formula_kind: (deal.deal_side ?? "").startsWith("lease") ? "lease_pct" : "sale_pct",
          }),
          ch62_lien_notice_due_on: addDays(merged.target_close_on, -3),
        };
      }
      deal.contract_dates = merged;
    }
    if (b.escrow_party && typeof b.escrow_party === "object") {
      deal.escrow_party = { ...(deal.escrow_party ?? {}), ...(b.escrow_party as Record<string, unknown>) };
    }
    if (b.houston_diligence && typeof b.houston_diligence === "object") {
      deal.houston_diligence = { ...(deal.houston_diligence ?? {}), ...(b.houston_diligence as Record<string, unknown>) };
    }
    if (b.commission_schedule && typeof b.commission_schedule === "object") {
      deal.commission_schedule = b.commission_schedule as BrokerDealItem["commission_schedule"];
    }
    if (typeof b.exchange_1031_relinquished_close_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.exchange_1031_relinquished_close_on)) {
      const closeDt = b.exchange_1031_relinquished_close_on;
      deal.exchange_1031 = {
        active: true,
        relinquished_close_on: closeDt,
        identification_45_day_due_on: addDays(closeDt, 45),
        completion_180_day_due_on: addDays(closeDt, 180),
        formula: "calc.exchange_1031@1",
      };
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal });
  });

  /** Archive a deal for 4 years (22 TAC §535.2(h), F4 — Managing Broker only, never hard-deleted!). */
  r.delete("/workspace/deals/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker"],
      actionLabel: "archive brokerage deal record",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const target = ws.deals.find((d) => d.id === id && !d.archived_at);
    if (!target) return c.json({ ok: false, error: "Deal not found" }, 404);
    target.archived_at = new Date().toISOString();
    target.retention_until = fourYearsFromNowIso();
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, archived: true, retention_until: target.retention_until, removed: target });
  });

  /** Submit a Draft-First AI Assistant Proposal into the Approval Queue (with untruncated guardrail risk scanning). */
  r.post("/workspace/drafts", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.agent.draft",
      actionLabel: "queue AI assistant draft",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      kind?: string;
      record_id?: string;
      summary?: string;
    };
    const title = String(b.title ?? "").trim();
    if (!title) return c.json({ ok: false, error: "title is required" }, 400);
    const summary = String(b.summary ?? "").trim();
    const flagRes = computeDraftFlags(`${title}\n${summary}`, {
      emails: ws.agents.map((a) => a.email),
      hosts: [ws.firm.domain, "factlot.com", "trec.texas.gov"],
    });
    const flags = flagRes.map((f) => `${f.kind}: ${f.value} (${f.reason})`);
    const draft: BrokerAiDraft = {
      id: `dr_${Date.now().toString(36)}`,
      title,
      kind: String(b.kind ?? "new_deal"),
      record_id: String(b.record_id ?? "").trim(),
      summary: summary || "Prepared by FactLot AI assistant for Managing Broker review.",
      flags,
      status: "pending",
    };
    ws.drafts.unshift(draft);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `AI Assistant queued draft for approval: ${draft.title} (${flags.length} flags)`,
      badge: "AI Draft",
      badge_class: flags.length ? "warn" : "gold",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, draft }, 201);
  });

  /** Approve or dismiss an AI Assistant Draft (Managing Broker `crm.agent.approve` ONLY!). */
  r.post("/workspace/drafts/:id/decide", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.agent.approve",
      actionLabel: "approve or reject AI assistant draft",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const draft = ws.drafts.find((d) => d.id === id);
    if (!draft) return c.json({ ok: false, error: "Draft not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as {
      action?: "approve" | "reject" | "reset";
      acknowledge_flags?: boolean;
      flag_resolution_note?: string;
    };
    let executedEffect: string | null = null;
    if (b.action === "reset") {
      draft.status = "pending";
      draft.flag_resolution_note = null;
    } else if (b.action !== "reject" && Array.isArray(draft.flags) && draft.flags.length > 0) {
      const note = String(b.flag_resolution_note ?? "").trim();
      if (!b.acknowledge_flags || note.length < 8) {
        return c.json(
          {
            ok: false,
            code: "DRAFT_FLAGS_UNRESOLVED",
            error:
              "Flagged AI drafts cannot be approved until each flag is reviewed and logged (`acknowledge_flags: true` and `flag_resolution_note` of at least 8 characters).",
            flags: draft.flags,
          },
          422,
        );
      }
      draft.flag_resolution_note = note;
      draft.status = "approved";
    }
    if (b.action !== "reset") {
      if (b.action === "reject") {
        draft.status = "rejected";
      } else {
        draft.status = "approved";
      }
      if (draft.status === "approved" && draft.kind === "new_deal") {
        const createdDeal: BrokerDealItem = {
          id: `d_ai_${Date.now().toString(36)}`,
          title: draft.title.replace(/^Create Deal:\s*/i, ""),
          submarket: "Greater Houston",
          asset_class: "Commercial",
          volume: 0,
          fee: 0,
          stage: "prospecting",
          record_id: draft.record_id || "",
          trec: "AI Draft Approved by Managing Broker",
          created_at: new Date().toISOString(),
        };
        ws.deals.unshift(createdDeal);
        executedEffect = `created_deal:${createdDeal.id}`;
      }
      ws.activity.unshift({
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `${draft.status === "approved" ? "Approved & executed" : "Dismissed"} AI draft: ${draft.title}${draft.flag_resolution_note ? ` (Flag resolved: ${draft.flag_resolution_note})` : ""}`,
        badge: draft.status === "approved" ? "AI Executed" : "Dismissed",
        badge_class: draft.status === "approved" ? "green" : "warn",
      });
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, draft, executed_effect: executedEffect });
  });

  /** Archive an inbound website lead (4-year retention, Managing Broker only). */
  r.delete("/workspace/inquiries/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker"],
      actionLabel: "archive inbound lead record",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const target = ws.inquiries.find((x) => x.id === id && !x.archived_at);
    if (!target) return c.json({ ok: false, error: "Lead not found" }, 404);
    target.archived_at = new Date().toISOString();
    target.retention_until = fourYearsFromNowIso();
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, archived: true, retention_until: target.retention_until, removed: target });
  });

  /** Update Brokerage Firm Profile, Custom Domain, Theme & TREC Compliance Settings (Managing Broker ONLY). */
  r.patch("/workspace/firm", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.settings.manage",
      actionLabel: "update firm settings",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Partial<BrokerFirmProfile>;
    if (typeof b.name === "string" && b.name.trim()) ws.firm.name = b.name.trim();
    if (typeof b.domain === "string" && b.domain.trim()) {
      ws.firm.domain = b.domain.trim().toLowerCase().replace(/^https?:\/\/|\/.*$/g, "");
    }
    if (b.theme && ["portfolio", "principal", "gallery", "index"].includes(b.theme)) ws.firm.theme = b.theme;
    if (typeof b.trec_broker_license === "string") ws.firm.trec_broker_license = b.trec_broker_license.trim();
    if (
      typeof b.trec_iabs_url === "string" &&
      (/^https:\/\//i.test(b.trec_iabs_url.trim()) || /^\/api\/v1\/broker\/public-site\/iabs\b/.test(b.trec_iabs_url.trim()))
    ) {
      ws.firm.trec_iabs_url = b.trec_iabs_url.trim();
    }
    if (typeof b.trec_cpn_url === "string" && /^https:\/\//i.test(b.trec_cpn_url.trim())) ws.firm.trec_cpn_url = b.trec_cpn_url.trim();
    if (typeof b.office_address === "string") ws.firm.office_address = b.office_address.trim();
    if (typeof b.phone === "string") ws.firm.phone = b.phone.trim();
    if (typeof b.require_listing_agreement === "boolean") ws.firm.require_listing_agreement = b.require_listing_agreement;
    if (typeof b.seo_title === "string") ws.firm.seo_title = b.seo_title.trim();
    if (typeof b.seo_description === "string") ws.firm.seo_description = b.seo_description.trim();
    if (typeof b.seo_keywords === "string") ws.firm.seo_keywords = b.seo_keywords.trim();
    if (typeof b.concierge_enabled === "boolean") ws.firm.concierge_enabled = b.concierge_enabled;
    if (typeof b.ai_crawlers_allowed === "boolean") ws.firm.ai_crawlers_allowed = b.ai_crawlers_allowed;

    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (client) => {
        await client.query(
          `UPDATE app.organizations
              SET name = $1, trec_broker_license = $2, site_theme = $3,
                  require_listing_agreement = $4, updated_at = now()
            WHERE id = $5`,
          [ws.firm.name, ws.firm.trec_broker_license, ws.firm.theme, ws.firm.require_listing_agreement, ctx.orgId],
        );
        if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(ws.firm.domain)) {
          await client.query(
            `INSERT INTO app.tenant_domains (org_id, hostname, is_primary, verification_status)
             VALUES ($1, $2, true, 'pending')
             ON CONFLICT (hostname) DO NOTHING`,
            [ctx.orgId, ws.firm.domain],
          );
        }
      }).catch(() => {});
    }
    return c.json({ ok: true, firm: ws.firm });
  });

  /** 1-Click CMS Auto-Hydration from Live HCAD Parcel Snapshot + Greater Houston Submarket Intelligence. */
  r.post("/workspace/listings/hydrate", async (c) => {
    const { ctx } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Listing HCAD & Submarket Hydration",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const recordId = String(b.record_id ?? "").trim();
    const parcelSnap = recordId
      ? await fetchRegistryParcel(recordId, { allowOfflineFixture: !opts.appPool })
      : null;
    const out = buildHydratedListingDraft(
      {
        name: typeof b.name === "string" ? b.name : undefined,
        address: typeof b.address === "string" ? b.address : undefined,
        submarket: typeof b.submarket === "string" ? b.submarket : undefined,
        asset_class: typeof b.asset_class === "string" ? b.asset_class : undefined,
        listing_type: typeof b.listing_type === "string" ? b.listing_type : undefined,
        page_mode: typeof b.page_mode === "string" ? b.page_mode : undefined,
        record_id: recordId || undefined,
        price_main: typeof b.price_main === "string" ? b.price_main : undefined,
      },
      parcelSnap,
    );
    return c.json({ ok: true, ...out });
  });

  /**
   * Add a commercial property listing (F1 & F2 Fix):
   *  - ZERO invented defaults ("50,000 SF", "32' Clear", "par_GKAQ9YCGEMN95", or "Verified" stamps on user-typed pricing!)
   *  - Defaults to `status: "draft"`; publishing live (`status: "published"`) requires Managing Broker (`crm.listings.publish`)
   *    AND a signed listing agreement (or audited broker `publish_override_reason`) per 22 TAC §§535.2, 535.155 & Occ. Code §1101.806!
   */
  r.post("/workspace/listings", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.listings.draft",
      actionLabel: "create property listing",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    const address = String(b.address ?? "").trim();
    if (!name || !address) return c.json({ ok: false, error: "name and address are required" }, 400);

    const description = String(b.description ?? "").trim();
    const copyCheck = evaluateCopyGuard(`${name}\n${description}`, {
      role: ctx.role,
      surface: "public_listing",
    });
    if (!copyCheck.allowed) {
      return c.json(
        { ok: false, error: "Listing copy blocked by Texas brokerage compliance guard", issues: copyCheck.issues },
        422,
      );
    }

    const requestedStatus = String(b.status) === "published" ? "published" : "draft";
    const agreementObj =
      b.listing_agreement && typeof b.listing_agreement === "object"
        ? (b.listing_agreement as Record<string, unknown>)
        : {};
    const agreementSigned = Boolean(b.agreement_signed ?? b.listing_agreement_signed ?? agreementObj.signed);
    const overrideReason = String(b.publish_override_reason ?? agreementObj.override_reason ?? "").trim() || null;

    if (requestedStatus === "published") {
      if (!hasPermission(ctx.role, "crm.listings.publish")) {
        return c.json(
          {
            ok: false,
            code: "PUBLISH_SUPERVISOR_REQUIRED",
            error: "Forbidden: only a Managing Broker may publish listings live (22 TAC §§535.2, 535.155). Submit with status 'draft' instead.",
          },
          403,
        );
      }
      if (ws.firm.require_listing_agreement && !agreementSigned && !overrideReason) {
        return c.json(
          {
            ok: false,
            code: "LISTING_AGREEMENT_REQUIRED",
            error:
              "Firm policy & Tex. Occ. Code §1101.806 require a signed listing agreement (`agreement_signed: true`) or an audited Managing Broker `publish_override_reason` before publishing live.",
          },
          422,
        );
      }
    }

    const enteredFields = Object.keys(b).filter((k) => b[k] !== undefined && b[k] !== "");
    const assetClass = (["industrial", "office", "retail"].includes(String(b.asset_class))
      ? String(b.asset_class)
      : "industrial") as "industrial" | "office" | "retail";
    const listingType = (String(b.listing_type) === "for_sale" ? "for_sale" : "for_lease") as "for_lease" | "for_sale";
    const assignedAgent = ws.agents.find((a) => a.id === String(b.agent_id)) ?? ws.agents[0];
    const typeLabel = listingType === "for_sale" ? "For Sale" : "For Lease";
    const classLabel = assetClass === "office" ? "Office" : assetClass === "retail" ? "Retail" : "Industrial";
    const rawImage = String(b.image ?? "").trim();
    const safeImage =
      rawImage.startsWith("/images/") || rawImage.startsWith("/api/v1/media/") || rawImage.startsWith("https://")
        ? rawImage
        : defaultListingImage(assetClass, listingType);
    const rawOm = String(b.om_pdf_url ?? "").trim();
    const safeOm = rawOm.startsWith("/api/v1/media/") || rawOm.startsWith("https://") ? rawOm : null;
    const areaBasis = (["rentable", "usable", "gross"].includes(String(b.area_basis))
      ? String(b.area_basis)
      : "rentable") as "rentable" | "usable" | "gross";

    // ZERO invented "50,000 SF", "32' Clear", "par_GKAQ9YCGEMN95", or "Verified FactLot Public-Record Provenance"!
    const created: BrokerWebsiteListing = {
      id: `lst_${Date.now().toString(36)}`,
      slug: `${slugify(name)}-${Date.now().toString(36).slice(-3)}`,
      name,
      submarket: String(b.submarket ?? "").trim() || "Greater Houston",
      address,
      asset_class: assetClass,
      listing_type: listingType,
      badge: String(b.badge ?? `${typeLabel} · ${classLabel}`).trim(),
      price_main: String(b.price_main ?? "").trim() || "Contact Broker for Terms",
      price_sub:
        String(b.price_sub ?? "").trim() ||
        (listingType === "for_sale"
          ? "Reported Asking Price · Seller's Broker"
          : "Reported Asking Terms · Landlord's Broker"),
      rent_basis: typeof b.rent_basis === "string" && b.rent_basis.trim() ? b.rent_basis.trim() : null,
      sf: String(b.sf ?? "").trim(),
      area_basis: areaBasis,
      spec2_val: String(b.spec2_val ?? "").trim(),
      spec2_lbl: String(b.spec2_lbl ?? "").trim(),
      spec3_val: String(b.spec3_val ?? "").trim(),
      spec3_lbl: String(b.spec3_lbl ?? "").trim(),
      record_id: String(b.record_id ?? "").trim(),
      image: safeImage,
      om_pdf_url: safeOm,
      seo_title: typeof b.seo_title === "string" && b.seo_title.trim() ? b.seo_title.trim() : null,
      seo_description: typeof b.seo_description === "string" && b.seo_description.trim() ? b.seo_description.trim() : null,
      target_keywords: typeof b.target_keywords === "string" && b.target_keywords.trim() ? b.target_keywords.trim() : null,
      description,
      agent_id: assignedAgent?.id ?? "ag_principal",
      agent_name: assignedAgent?.name ?? ws.firm.name,
      agent_license: assignedAgent?.license_number ?? ws.firm.trec_broker_license,
      listing_agreement: {
        signed: agreementSigned,
        starts_on: typeof (b.agreement_starts_on ?? agreementObj.starts_on) === "string" ? String(b.agreement_starts_on ?? agreementObj.starts_on) : null,
        expires_on: typeof (b.agreement_expires_on ?? agreementObj.expires_on) === "string" ? String(b.agreement_expires_on ?? agreementObj.expires_on) : null,
        commission_pct: (b.commission_pct ?? agreementObj.commission_pct) !== undefined ? Number(b.commission_pct ?? agreementObj.commission_pct) : null,
        cooperating_pct: (b.cooperating_pct ?? agreementObj.cooperating_pct) !== undefined ? Number(b.cooperating_pct ?? agreementObj.cooperating_pct) : null,
        protection_days: (b.protection_days ?? agreementObj.protection_days) !== undefined ? Number(b.protection_days ?? agreementObj.protection_days) : null,
        override_reason: overrideReason,
      },
      entered_fields: enteredFields,
      ...(b.page_mode === "flagship" || b.page_mode === "for_sale" || b.page_mode === "for_lease"
        ? { page_mode: b.page_mode as PropertyPageMode }
        : {}),
      ...(typeof b.flyer_email_gated === "boolean" ? { flyer_email_gated: b.flyer_email_gated } : {}),
      ...(typeof b.banner_strip === "string" && b.banner_strip.trim() ? { banner_strip: b.banner_strip.trim() } : {}),
      ...(typeof b.tagline === "string" && b.tagline.trim() ? { tagline: b.tagline.trim() } : {}),
      ...(typeof b.lot_acres === "number" && b.lot_acres > 0 ? { lot_acres: b.lot_acres } : {}),
      ...(typeof b.year_built_num === "number" && b.year_built_num > 1800 ? { year_built_num: b.year_built_num } : {}),
      ...(typeof b.clear_height === "string" && b.clear_height.trim() ? { clear_height: b.clear_height.trim() } : {}),
      ...(typeof b.dock_doors === "string" && b.dock_doors.trim() ? { dock_doors: b.dock_doors.trim() } : {}),
      ...(typeof b.parking_ratio === "string" && b.parking_ratio.trim() ? { parking_ratio: b.parking_ratio.trim() } : {}),
      ...(typeof b.traffic_vpd === "string" && b.traffic_vpd.trim() ? { traffic_vpd: b.traffic_vpd.trim() } : {}),
      ...(typeof b.zoning_or_restrictions === "string" && b.zoning_or_restrictions.trim()
        ? { zoning_or_restrictions: b.zoning_or_restrictions.trim() }
        : {}),
      ...(typeof b.secondary_agent_id === "string" && b.secondary_agent_id.trim()
        ? { secondary_agent_id: b.secondary_agent_id.trim() }
        : {}),
      ...(typeof b.linked_deal_id === "string" && b.linked_deal_id.trim()
        ? { linked_deal_id: b.linked_deal_id.trim() }
        : {}),
      ...(typeof b.sealed_packet_token === "string" && b.sealed_packet_token.trim()
        ? { sealed_packet_token: b.sealed_packet_token.trim() }
        : {}),
      ...(Array.isArray(b.highlights) ? { highlights: b.highlights.map(String).filter(Boolean) } : {}),
      ...(Array.isArray(b.strong_fits) ? { strong_fits: b.strong_fits.map(String).filter(Boolean) } : {}),
      ...(Array.isArray(b.gallery) ? { gallery: b.gallery as BrokerWebsiteListing["gallery"] } : {}),
      ...(Array.isArray(b.suites) ? { suites: b.suites as BrokerWebsiteListing["suites"] } : {}),
      ...(b.investment_metrics && typeof b.investment_metrics === "object"
        ? { investment_metrics: b.investment_metrics as BrokerWebsiteListing["investment_metrics"] }
        : {}),
      ...(Array.isArray(b.flagship_components)
        ? { flagship_components: b.flagship_components as BrokerWebsiteListing["flagship_components"] }
        : {}),
      ...(Array.isArray(b.why_cards) ? { why_cards: b.why_cards as BrokerWebsiteListing["why_cards"] } : {}),
      ...(b.demographics && typeof b.demographics === "object"
        ? { demographics: b.demographics as BrokerWebsiteListing["demographics"] }
        : {}),
      ...(Array.isArray(b.nearby_anchors)
        ? { nearby_anchors: b.nearby_anchors as BrokerWebsiteListing["nearby_anchors"] }
        : {}),
      ...(Array.isArray(b.faqs) ? { faqs: b.faqs as BrokerWebsiteListing["faqs"] } : {}),
      status: requestedStatus,
      published_at: requestedStatus === "published" ? new Date().toISOString() : null,
      created_at: new Date().toISOString(),
    };
    ws.listings.unshift(created);
    if (requestedStatus === "published" && overrideReason) {
      ws.activity.unshift({
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `Published listing "${created.name}" with Managing Broker override: ${overrideReason}`,
        badge: "Publish Override",
        badge_class: "warn",
      });
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, listing: created }, 201);
  });

  /** Publish, unpublish, or edit an existing property listing (enforces Managing Broker + signed listing agreement gate on publish!). */
  r.patch("/workspace/listings/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const item = ws.listings.find((l) => l.id === id && !l.archived_at);
    if (!item) return c.json({ ok: false, error: "Listing not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

    const wantsPublish = b.status === "published" || (item.status === "published" && b.status !== "draft");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: wantsPublish ? "crm.listings.publish" : "crm.listings.draft",
      actionLabel: wantsPublish ? "publish or edit live listing" : "edit draft listing",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (b.listing_agreement && typeof b.listing_agreement === "object") {
      item.listing_agreement = {
        ...(item.listing_agreement ?? { signed: false }),
        ...(b.listing_agreement as Record<string, unknown>),
      };
    }
    if (typeof b.agreement_signed === "boolean" || typeof b.listing_agreement_signed === "boolean") {
      const signedFlag = Boolean(b.agreement_signed ?? b.listing_agreement_signed);
      item.listing_agreement = { ...(item.listing_agreement ?? { signed: false }), signed: signedFlag };
    }
    if (typeof b.publish_override_reason === "string" && b.publish_override_reason.trim()) {
      item.listing_agreement = {
        ...(item.listing_agreement ?? { signed: false }),
        override_reason: b.publish_override_reason.trim(),
      };
    }

    if (typeof b.name === "string" && b.name.trim()) item.name = b.name.trim();
    if (typeof b.address === "string" && b.address.trim()) item.address = b.address.trim();
    if (typeof b.submarket === "string" && b.submarket.trim()) item.submarket = b.submarket.trim();
    if (typeof b.description === "string") item.description = b.description.trim();
    if (typeof b.spec2_val === "string") item.spec2_val = b.spec2_val.trim();
    if (typeof b.spec2_lbl === "string") item.spec2_lbl = b.spec2_lbl.trim();
    if (typeof b.spec3_val === "string") item.spec3_val = b.spec3_val.trim();
    if (typeof b.spec3_lbl === "string") item.spec3_lbl = b.spec3_lbl.trim();

    const copyCheck = evaluateCopyGuard(`${item.name}\n${item.description}`, {
      role: ctx.role,
      surface: "public_listing",
    });
    if (!copyCheck.allowed) {
      return c.json(
        { ok: false, error: "Listing copy blocked by Texas brokerage compliance guard", issues: copyCheck.issues },
        422,
      );
    }

    const resultingStatus = b.status === "draft" ? "draft" : b.status === "published" ? "published" : item.status;
    if (resultingStatus === "published") {
      const hasAgreement = Boolean(item.listing_agreement?.signed);
      const hasOverride = Boolean(item.listing_agreement?.override_reason);
      if (ws.firm.require_listing_agreement && !hasAgreement && !hasOverride) {
        return c.json(
          {
            ok: false,
            code: "LISTING_AGREEMENT_REQUIRED",
            error:
              "Firm policy & Tex. Occ. Code §1101.806 require a signed listing agreement (`agreement_signed: true`) or an audited Managing Broker `publish_override_reason` before publishing live.",
          },
          422,
        );
      }
      item.status = "published";
      if (!item.published_at) item.published_at = new Date().toISOString();
    } else {
      item.status = "draft";
    }

    if (typeof b.price_main === "string" && b.price_main.trim()) item.price_main = b.price_main.trim();
    if (typeof b.price_sub === "string") item.price_sub = b.price_sub.trim();
    if (typeof b.sf === "string") item.sf = b.sf.trim();
    if (typeof b.record_id === "string") item.record_id = b.record_id.trim();
    if (typeof b.image === "string" && (b.image.startsWith("/images/") || b.image.startsWith("/api/v1/media/") || b.image.startsWith("https://"))) {
      item.image = b.image.trim();
    }
    if (typeof b.om_pdf_url === "string" && (b.om_pdf_url.startsWith("/api/v1/media/") || b.om_pdf_url.startsWith("https://"))) {
      item.om_pdf_url = b.om_pdf_url.trim();
    }
    if (b.asset_class && ["industrial", "office", "retail"].includes(String(b.asset_class))) {
      item.asset_class = String(b.asset_class) as "industrial" | "office" | "retail";
    }
    if (b.listing_type === "for_sale" || b.listing_type === "for_lease") {
      item.listing_type = b.listing_type;
    }
    if (b.page_mode === "flagship" || b.page_mode === "for_sale" || b.page_mode === "for_lease") {
      item.page_mode = b.page_mode;
    }
    if (typeof b.flyer_email_gated === "boolean") item.flyer_email_gated = b.flyer_email_gated;
    if (typeof b.banner_strip === "string") item.banner_strip = b.banner_strip.trim() || null;
    if (typeof b.tagline === "string") item.tagline = b.tagline.trim() || null;
    if (typeof b.lot_acres === "number") item.lot_acres = b.lot_acres > 0 ? b.lot_acres : null;
    if (typeof b.year_built_num === "number") item.year_built_num = b.year_built_num > 1800 ? b.year_built_num : null;
    if (typeof b.clear_height === "string") item.clear_height = b.clear_height.trim() || null;
    if (typeof b.dock_doors === "string") item.dock_doors = b.dock_doors.trim() || null;
    if (typeof b.parking_ratio === "string") item.parking_ratio = b.parking_ratio.trim() || null;
    if (typeof b.traffic_vpd === "string") item.traffic_vpd = b.traffic_vpd.trim() || null;
    if (typeof b.zoning_or_restrictions === "string") item.zoning_or_restrictions = b.zoning_or_restrictions.trim() || null;
    if (typeof b.secondary_agent_id === "string") item.secondary_agent_id = b.secondary_agent_id.trim() || null;
    if (typeof b.linked_deal_id === "string") item.linked_deal_id = b.linked_deal_id.trim() || null;
    if (typeof b.sealed_packet_token === "string") item.sealed_packet_token = b.sealed_packet_token.trim() || null;
    if (Array.isArray(b.highlights)) item.highlights = b.highlights.map(String).filter(Boolean);
    if (Array.isArray(b.strong_fits)) item.strong_fits = b.strong_fits.map(String).filter(Boolean);
    if (Array.isArray(b.gallery)) item.gallery = b.gallery as BrokerWebsiteListing["gallery"];
    if (Array.isArray(b.suites)) item.suites = b.suites as BrokerWebsiteListing["suites"];
    if (b.investment_metrics && typeof b.investment_metrics === "object") {
      item.investment_metrics = b.investment_metrics as BrokerWebsiteListing["investment_metrics"];
    }
    if (Array.isArray(b.flagship_components)) {
      item.flagship_components = b.flagship_components as BrokerWebsiteListing["flagship_components"];
    }
    if (Array.isArray(b.why_cards)) item.why_cards = b.why_cards as BrokerWebsiteListing["why_cards"];
    if (b.demographics && typeof b.demographics === "object") {
      item.demographics = b.demographics as BrokerWebsiteListing["demographics"];
    }
    if (Array.isArray(b.nearby_anchors)) item.nearby_anchors = b.nearby_anchors as BrokerWebsiteListing["nearby_anchors"];
    if (Array.isArray(b.faqs)) item.faqs = b.faqs as BrokerWebsiteListing["faqs"];
    if (typeof b.agent_id === "string") {
      const ag = ws.agents.find((a) => a.id === b.agent_id);
      if (ag) {
        item.agent_id = ag.id;
        item.agent_name = ag.name;
        item.agent_license = ag.license_number;
      }
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, listing: item });
  });

  /** Archive a property listing for 4 years (22 TAC §535.2(h), F4 — Managing Broker only). */
  r.delete("/workspace/listings/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.listings.publish",
      actionLabel: "archive property listing",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const target = ws.listings.find((l) => l.id === id && !l.archived_at);
    if (!target) return c.json({ ok: false, error: "Listing not found" }, 404);
    target.status = "archived";
    target.archived_at = new Date().toISOString();
    target.retention_until = fourYearsFromNowIso();
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, archived: true, retention_until: target.retention_until, removed: target });
  });

  // =========================================================================
  // HOUSTON SALE & LEASE COMPARABLES VAULT (F16 & T37: TX Non-Disclosure Safe!)
  // =========================================================================

  function mapDbCompRow(row: Record<string, unknown>): BrokerComparableItem {
    return {
      id: String(row.id),
      comp_kind: row.comp_kind === "lease" ? "lease" : "sale",
      parcel_record_id: typeof row.parcel_record_id === "string" ? row.parcel_record_id : null,
      property_name: String(row.property_name ?? ""),
      address: String(row.address ?? ""),
      submarket: String(row.submarket ?? "Greater Houston"),
      county: String(row.county ?? "Harris"),
      asset_class: String(row.asset_class ?? "industrial"),
      area_sf: row.area_sf !== null && row.area_sf !== undefined ? Number(row.area_sf) : null,
      area_basis: (["rentable", "usable", "gross"].includes(String(row.area_basis)) ? String(row.area_basis) : "gross") as BrokerComparableItem["area_basis"],
      transaction_date: row.transaction_date ? String(row.transaction_date).slice(0, 10) : null,
      sale_price_dollars: row.sale_price_cents !== null && row.sale_price_cents !== undefined ? Math.round(Number(row.sale_price_cents) / 100) : null,
      price_psf_dollars: row.price_psf_cents !== null && row.price_psf_cents !== undefined ? Number((Number(row.price_psf_cents) / 100).toFixed(2)) : null,
      cap_rate_pct: row.cap_rate_bps !== null && row.cap_rate_bps !== undefined ? Number((Number(row.cap_rate_bps) / 100).toFixed(2)) : null,
      annual_rent_psf_dollars:
        row.annual_rent_psf_cents !== null && row.annual_rent_psf_cents !== undefined
          ? Number((Number(row.annual_rent_psf_cents) / 100).toFixed(2))
          : null,
      rent_basis: typeof row.rent_basis === "string" ? row.rent_basis : null,
      ti_allowance_psf_dollars:
        row.ti_allowance_psf_cents !== null && row.ti_allowance_psf_cents !== undefined
          ? Number((Number(row.ti_allowance_psf_cents) / 100).toFixed(2))
          : null,
      free_rent_months: row.free_rent_months !== null && row.free_rent_months !== undefined ? Number(row.free_rent_months) : null,
      term_months: row.term_months !== null && row.term_months !== undefined ? Number(row.term_months) : null,
      buyer_or_tenant: typeof row.buyer_or_tenant === "string" ? row.buyer_or_tenant : null,
      seller_or_landlord: typeof row.seller_or_landlord === "string" ? row.seller_or_landlord : null,
      provenance_label: (["reported", "checked_by_person", "extracted"].includes(String(row.provenance_label))
        ? String(row.provenance_label)
        : "reported") as BrokerComparableItem["provenance_label"],
      source_citation: String(row.source_citation ?? ""),
      checked_by_name: typeof row.checked_by_name === "string" ? row.checked_by_name : null,
      notes: typeof row.notes === "string" ? row.notes : null,
      archived_at: row.archived_at ? String(row.archived_at) : null,
      created_at: String(row.created_at ?? new Date().toISOString()),
    };
  }

  r.get("/workspace/comparables", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Brokerage Comparables Vault",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);
    const kindFilter = c.req.query("kind");
    let dbComps: BrokerComparableItem[] = [];
    if (opts.appPool) {
      dbComps = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const q = await db.query<Record<string, unknown>>(
          "SELECT * FROM app.broker_comparables WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 100",
        );
        return q.rows.map(mapDbCompRow);
      }).catch(() => []);
    }
    const seenIds = new Set(dbComps.map((x) => x.id));
    const wsComps = ((ws as { comparables?: BrokerComparableItem[] }).comparables || []).filter(
      (cp) => !cp.archived_at && !seenIds.has(cp.id),
    );
    const list = [...dbComps, ...wsComps].filter((cp) => !kindFilter || cp.comp_kind === kindFilter);
    return c.json({ ok: true, comparables: list });
  });

  r.post("/workspace/comparables", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "record sale or lease comparable",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const compKind = b.comp_kind === "sale" ? "sale" : b.comp_kind === "lease" ? "lease" : null;
    const propName = String(b.property_name ?? "").trim();
    const address = String(b.address ?? "").trim();
    const sourceCitation = String(b.source_citation ?? "").trim();
    if (!compKind || !propName || !address || !sourceCitation) {
      return c.json({
        ok: false,
        error: "comp_kind ('sale' | 'lease'), property_name, address, and source_citation are required.",
      }, 400);
    }
    if (String(b.provenance_label) === "public_record") {
      return c.json({
        ok: false,
        error: "Texas is a non-disclosure state: sale and lease transaction comparables must be labelled 'reported', 'checked_by_person', or 'extracted', never 'public_record'.",
      }, 422);
    }
    const provLabel = (["reported", "checked_by_person", "extracted"].includes(String(b.provenance_label))
      ? String(b.provenance_label)
      : "reported") as BrokerComparableItem["provenance_label"];
    const areaSf = b.area_sf !== undefined && Number(b.area_sf) > 0 ? Math.round(Number(b.area_sf)) : null;
    const salePrice = b.sale_price_dollars !== undefined && Number(b.sale_price_dollars) > 0 ? Number(b.sale_price_dollars) : null;

    const comp: BrokerComparableItem = {
      id: `cmp_${Date.now().toString(36)}`,
      comp_kind: compKind,
      parcel_record_id: typeof b.parcel_record_id === "string" && b.parcel_record_id.trim() ? b.parcel_record_id.trim() : null,
      property_name: propName,
      address,
      submarket: String(b.submarket ?? "Greater Houston").trim() || "Greater Houston",
      county: String(b.county ?? "Harris").trim() || "Harris",
      asset_class: String(b.asset_class ?? "industrial").trim(),
      area_sf: areaSf,
      area_basis: (["rentable", "usable", "gross"].includes(String(b.area_basis))
        ? String(b.area_basis)
        : compKind === "sale"
          ? "gross"
          : "rentable") as BrokerComparableItem["area_basis"],
      transaction_date: typeof b.transaction_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.transaction_date) ? b.transaction_date : null,
      sale_price_dollars: salePrice,
      price_psf_dollars:
        b.price_psf_dollars !== undefined && Number(b.price_psf_dollars) > 0
          ? Number(b.price_psf_dollars)
          : salePrice && areaSf
            ? Number((salePrice / areaSf).toFixed(2))
            : null,
      cap_rate_pct: b.cap_rate_pct !== undefined && Number(b.cap_rate_pct) > 0 ? Number(b.cap_rate_pct) : null,
      annual_rent_psf_dollars:
        b.annual_rent_psf_dollars !== undefined && Number(b.annual_rent_psf_dollars) > 0 ? Number(b.annual_rent_psf_dollars) : null,
      rent_basis: typeof b.rent_basis === "string" && b.rent_basis.trim() ? b.rent_basis.trim() : null,
      ti_allowance_psf_dollars:
        b.ti_allowance_psf_dollars !== undefined && Number(b.ti_allowance_psf_dollars) >= 0 ? Number(b.ti_allowance_psf_dollars) : null,
      free_rent_months:
        b.free_rent_months !== undefined && Number(b.free_rent_months) >= 0 ? Number(b.free_rent_months) : null,
      term_months: b.term_months !== undefined && Number(b.term_months) > 0 ? Number(b.term_months) : null,
      buyer_or_tenant: typeof b.buyer_or_tenant === "string" && b.buyer_or_tenant.trim() ? b.buyer_or_tenant.trim() : null,
      seller_or_landlord: typeof b.seller_or_landlord === "string" && b.seller_or_landlord.trim() ? b.seller_or_landlord.trim() : null,
      provenance_label: provLabel,
      source_citation: sourceCitation,
      checked_by_name: provLabel === "checked_by_person" ? String(b.checked_by_name ?? ctx.displayName ?? "").trim() || null : null,
      notes: typeof b.notes === "string" && b.notes.trim() ? b.notes.trim() : null,
      created_at: new Date().toISOString(),
    };
    (ws as { comparables: BrokerComparableItem[] }).comparables.unshift(comp);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);

    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        await db.query(
          `INSERT INTO app.broker_comparables (
             id, org_id, comp_kind, parcel_record_id, property_name, address, submarket, county,
             asset_class, area_sf, area_basis, transaction_date, sale_price_cents, price_psf_cents,
             cap_rate_bps, annual_rent_psf_cents, rent_basis, ti_allowance_psf_cents, free_rent_months,
             term_months, buyer_or_tenant, seller_or_landlord, provenance_label, source_citation,
             checked_by_name, notes, created_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
           ON CONFLICT (id) DO NOTHING`,
          [
            comp.id,
            ctx.orgId,
            comp.comp_kind,
            comp.parcel_record_id,
            comp.property_name,
            comp.address,
            comp.submarket,
            comp.county,
            comp.asset_class,
            comp.area_sf,
            comp.area_basis,
            comp.transaction_date,
            comp.sale_price_dollars !== null ? Math.round(comp.sale_price_dollars * 100) : null,
            comp.price_psf_dollars !== null ? Math.round(comp.price_psf_dollars * 100) : null,
            comp.cap_rate_pct !== null ? Math.round(comp.cap_rate_pct * 100) : null,
            comp.annual_rent_psf_dollars !== null ? Math.round(comp.annual_rent_psf_dollars * 100) : null,
            comp.rent_basis,
            comp.ti_allowance_psf_dollars !== null ? Math.round(comp.ti_allowance_psf_dollars * 100) : null,
            comp.free_rent_months,
            comp.term_months,
            comp.buyer_or_tenant,
            comp.seller_or_landlord,
            comp.provenance_label,
            comp.source_citation,
            comp.checked_by_name,
            comp.notes,
            ctx.userId,
          ],
        );
      }).catch(() => {});
    }

    return c.json({ ok: true, comparable: comp }, 201);
  });

  r.delete("/workspace/comparables/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker"],
      actionLabel: "archive comparable record",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const target = ((ws as { comparables?: BrokerComparableItem[] }).comparables || []).find((cp) => cp.id === id && !cp.archived_at);
    let archivedInDb = false;
    if (opts.appPool) {
      archivedInDb = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const upd = await db.query(
          "UPDATE app.broker_comparables SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING id",
          [id],
        );
        return upd.rows.length > 0;
      }).catch(() => false);
    }
    if (!target && !archivedInDb) return c.json({ ok: false, error: "Comparable not found" }, 404);
    if (target) {
      target.archived_at = new Date().toISOString();
      await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    }
    return c.json({ ok: true, archived: true, id });
  });

  /** Add a new licensed Sales Agent / Team Member to the Brokerage Admin roster (Managing Broker ONLY!). */
  r.post("/workspace/agents", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.commissions.manage",
      actionLabel: "add sales agent to brokerage roster",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    if (!name) return c.json({ ok: false, error: "name is required" }, 400);
    const role = (["managing_broker", "senior_director", "sales_agent", "analyst", "coordinator"].includes(String(b.role))
      ? String(b.role)
      : "sales_agent") as BrokerAgent["role"];
    const agentTitle = String(b.title ?? "Sales Agent").trim() || "Sales Agent";
    const titleErr = validateSalesAgentTitle(role, agentTitle);
    if (titleErr) {
      return c.json({ ok: false, code: "MISLEADING_SALES_AGENT_TITLE", error: titleErr }, 422);
    }
    const rawPhoto = String(b.photo_url ?? "").trim();
    const safePhoto =
      rawPhoto.startsWith("/api/v1/media/") || rawPhoto.startsWith("/images/") || rawPhoto.startsWith("https://")
        ? rawPhoto
        : null;

    const agent: BrokerAgent = {
      id: `ag_${Date.now().toString(36)}`,
      name,
      title: String(b.title ?? "Sales Agent").trim() || "Sales Agent",
      role,
      specialty: String(b.specialty ?? "Commercial Leasing & Sales").trim(),
      license_number: String(b.license_number ?? "TX #Pending").trim() || "TX #Pending",
      license_expires_on: typeof b.license_expires_on === "string" && b.license_expires_on.trim() ? b.license_expires_on.trim() : null,
      email: String(b.email ?? `${slugify(name)}@${ws.firm.domain}`).trim().toLowerCase(),
      phone: String(b.phone ?? ws.firm.phone).trim(),
      photo_url: safePhoto,
      split_pct: Math.min(100, Math.max(10, Number(b.split_pct ?? 70))),
      annual_cap_dollars: Math.max(0, Number(b.annual_cap_dollars ?? 25000)),
      ytd_house_dollars: Math.max(0, Number(b.ytd_house_dollars ?? 0)),
      bio:
        String(b.bio ?? "").trim() ||
        "Licensed Greater Houston commercial real estate sales agent focused on agency and tenant representation.",
      show_on_website: b.show_on_website !== false,
      active: true,
      created_at: new Date().toISOString(),
    };
    ws.agents.push(agent);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, agent }, 201);
  });

  /** Full Edit for a team member (Managing Broker `crm.commissions.manage` ONLY!). */
  r.patch("/workspace/agents/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.commissions.manage",
      actionLabel: "edit sales agent roster or commission split",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const ag = ws.agents.find((a) => a.id === id);
    if (!ag) return c.json({ ok: false, error: "Sales agent not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as Partial<BrokerAgent>;
    const nextRole =
      b.role && ["managing_broker", "senior_director", "sales_agent", "analyst", "coordinator"].includes(b.role)
        ? b.role
        : ag.role;
    const nextTitle = typeof b.title === "string" && b.title.trim() ? b.title.trim() : ag.title;
    const patchTitleErr = validateSalesAgentTitle(nextRole, nextTitle);
    if (patchTitleErr) {
      return c.json({ ok: false, code: "MISLEADING_SALES_AGENT_TITLE", error: patchTitleErr }, 422);
    }
    if (typeof b.name === "string" && b.name.trim()) ag.name = b.name.trim();
    ag.title = nextTitle;
    ag.role = nextRole;
    if (typeof b.specialty === "string" && b.specialty.trim()) ag.specialty = b.specialty.trim();
    if (typeof b.license_number === "string" && b.license_number.trim()) ag.license_number = b.license_number.trim();
    if (typeof b.license_expires_on === "string") ag.license_expires_on = b.license_expires_on.trim() || null;
    if (typeof b.email === "string" && b.email.trim()) ag.email = b.email.trim().toLowerCase();
    if (typeof b.phone === "string") ag.phone = b.phone.trim();
    if (typeof b.bio === "string") ag.bio = b.bio.trim();
    if (
      typeof b.photo_url === "string" &&
      (b.photo_url.startsWith("/api/v1/media/") || b.photo_url.startsWith("/images/") || b.photo_url.startsWith("https://"))
    ) {
      ag.photo_url = b.photo_url.trim();
    }
    if (typeof b.show_on_website === "boolean") ag.show_on_website = b.show_on_website;
    if (typeof b.active === "boolean") ag.active = b.active;
    if (typeof b.split_pct === "number" && Number.isFinite(b.split_pct)) ag.split_pct = Math.min(100, Math.max(10, b.split_pct));
    if (typeof b.annual_cap_dollars === "number" && Number.isFinite(b.annual_cap_dollars)) ag.annual_cap_dollars = Math.max(0, b.annual_cap_dollars);
    if (typeof b.ytd_house_dollars === "number" && Number.isFinite(b.ytd_house_dollars)) ag.ytd_house_dollars = Math.max(0, b.ytd_house_dollars);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, agent: ag });
  });

  /** Deactivate a sales agent on the brokerage roster (Managing Broker ONLY, preserves historical deal records). */
  r.delete("/workspace/agents/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.commissions.manage",
      actionLabel: "deactivate sales agent from brokerage roster",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const ag = ws.agents.find((a) => a.id === id);
    if (!ag) return c.json({ ok: false, error: "Sales agent not found" }, 404);
    ag.active = false;
    ag.show_on_website = false;
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deactivated: true, removed: ag });
  });

  async function requireAuth(c: { req: { raw: Request }; json: (b: unknown, s?: number) => Response }) {
    const auth = await opts.getAuth(c);
    if (!auth) return { error: c.json({ ok: false, error: "Unauthorized" }, 401) as Response };
    if (!opts.appPool) return { error: c.json({ ok: false, error: "Platform database not configured" }, 503) as Response };
    return { auth, pool: opts.appPool };
  }

  // ---- Properties (anchored to canonical cre_record par_* IDs) ----
  r.get("/properties", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.deals.read") && !hasPermission(ctx.auth.role, "owner.portfolio.read")) {
      return c.json({ ok: false, error: "Forbidden" }, 403);
    }
    const rows = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        "SELECT * FROM app.properties WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 100",
      );
      return res.rows;
    });
    return c.json({ ok: true, properties: rows });
  });

  r.post("/properties", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.deals.write") && !hasPermission(ctx.auth.role, "owner.portfolio.write")) {
      return c.json({ ok: false, error: "Forbidden" }, 403);
    }
    const b = (await c.req.json()) as Record<string, unknown>;
    const parcelRid = typeof b.parcel_record_id === "string" && b.parcel_record_id.trim() ? b.parcel_record_id.trim() : null;
    if (parcelRid && !isValidRecordId(parcelRid, "parcel")) {
      return c.json({ ok: false, error: "Invalid FactLot parcel_record_id (expected valid par_...)" }, 400);
    }
    const buildingRid = mintRecordId("building");
    const row = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.properties
          (org_id, parcel_record_id, building_record_id, state_fips, county_fips, apn, name, address_line, city, state_code, postal_code, submarket, asset_class, building_sf, land_sf, year_built, lat, lng, ownership_mode, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         RETURNING *`,
        [
          ctx.auth.orgId,
          parcelRid,
          buildingRid,
          b.state_fips ?? "48",
          b.county_fips ?? "201",
          b.apn ?? null,
          b.name,
          b.address_line,
          b.city ?? "Houston",
          b.state_code ?? "TX",
          b.postal_code ?? null,
          b.submarket ?? null,
          b.asset_class ?? "commercial",
          b.building_sf ?? null,
          b.land_sf ?? null,
          b.year_built ?? null,
          b.lat ?? null,
          b.lng ?? null,
          b.ownership_mode ?? "listed",
          ctx.auth.userId,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, property: row }, 201);
  });

  // ---- Deals Pipeline (strips broker-only fees for non-authorized roles) ----
  r.get("/deals", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.deals.read")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const canSeeFees = hasPermission(ctx.auth.role, "crm.deals.fees_view");
    const rows = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `SELECT id, org_id, property_id, space_id, title, deal_type, stage, lead_user_id,
                supervising_broker_user_id, appointed_owner_side_user_id, appointed_other_side_user_id,
                consideration_cents,
                ${canSeeFees ? "commission_amount_cents, commission_variance_note," : "NULL::bigint AS commission_amount_cents, NULL::text AS commission_variance_note,"}
                target_close_on, closed_on, next_action, next_action_due_on, created_at, updated_at
           FROM app.deals WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 100`,
      );
      return res.rows;
    });
    return c.json({ ok: true, deals: rows });
  });

  r.post("/deals", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.deals.write")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as Record<string, unknown>;
    const deal = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.deals
          (org_id, property_id, space_id, title, deal_type, stage, lead_user_id, consideration_cents, commission_amount_cents, target_close_on, next_action, next_action_due_on, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          ctx.auth.orgId,
          b.property_id ?? null,
          b.space_id ?? null,
          b.title,
          b.deal_type ?? "lease_landlord",
          b.stage ?? "lead",
          b.lead_user_id ?? ctx.auth.userId,
          b.consideration_cents ?? null,
          b.commission_amount_cents ?? null,
          b.target_close_on ?? null,
          b.next_action ?? null,
          b.next_action_due_on ?? null,
          ctx.auth.userId,
        ],
      );
      const created = res.rows[0]!;
      await db.query(
        `INSERT INTO app.activity_log (org_id, actor_type, actor_user_id, entity_kind, entity_id, action, after_json, event_digest)
         VALUES ($1,'user',$2,'deal',$3,'deal.created',$4,$5)`,
        [ctx.auth.orgId, ctx.auth.userId, created.id, JSON.stringify(created), factlotDigest("auditEvent", { action: "deal.created", id: created.id })],
      );
      return created;
    });
    return c.json({ ok: true, deal }, 201);
  });

  // ---- Listings & Broker Publish Gate (enforces TREC agreement gate + copy guard) ----
  r.post("/listings", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.listings.draft")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as Record<string, unknown>;
    const copyCheck = evaluateCopyGuard(`${b.headline ?? ""}\n${b.summary ?? ""}`, {
      role: ctx.auth.role,
      surface: "public_listing",
    });
    if (!copyCheck.allowed) {
      return c.json({ ok: false, error: "Listing copy blocked by compliance guard", issues: copyCheck.issues }, 422);
    }
    const listing = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.listings
          (org_id, property_id, space_id, slug, listing_type, status, headline, summary, asking_price_cents, asking_rent_psf_cents, nnn_psf_cents, available_sf, lead_broker_user_id, agreement_document_id, agreement_starts_on, agreement_expires_on, facts_proof_json, created_by)
         VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          ctx.auth.orgId,
          b.property_id,
          b.space_id ?? null,
          b.slug,
          b.listing_type ?? "for_lease",
          b.headline,
          b.summary ?? null,
          b.asking_price_cents ?? null,
          b.asking_rent_psf_cents ?? null,
          b.nnn_psf_cents ?? null,
          b.available_sf ?? null,
          b.lead_broker_user_id ?? ctx.auth.userId,
          b.agreement_document_id ?? null,
          b.agreement_starts_on ?? null,
          b.agreement_expires_on ?? null,
          JSON.stringify(b.facts_proof_json ?? []),
          ctx.auth.userId,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, listing }, 201);
  });

  r.post("/listings/:id/publish", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.listings.publish")) {
      return c.json({ ok: false, error: "Only supervising brokers may publish listings" }, 403);
    }
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { override_reason?: string };

    const result = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const orgRow = (await db.query<{ require_listing_agreement: boolean }>("SELECT require_listing_agreement FROM app.organizations WHERE id = $1", [ctx.auth.orgId])).rows[0];
      const lRow = (await db.query("SELECT * FROM app.listings WHERE id = $1", [id])).rows[0];
      if (!lRow) return { status: 404 as const, body: { ok: false, error: "Listing not found" } };

      if (orgRow?.require_listing_agreement && !lRow.agreement_document_id && !body.override_reason) {
        return {
          status: 422 as const,
          body: { ok: false, error: "Firm policy requires a signed listing agreement before publishing (or an audited broker override_reason)." },
        };
      }
      const copyCheck = evaluateCopyGuard(`${lRow.headline}\n${lRow.summary ?? ""}`, {
        role: ctx.auth.role,
        surface: "public_listing",
      });
      if (!copyCheck.allowed) {
        return { status: 422 as const, body: { ok: false, error: "Listing copy blocked by compliance guard", issues: copyCheck.issues } };
      }

      const updated = (
        await db.query(
          `UPDATE app.listings SET status = 'published', published_at = now(), publish_override_reason = $2, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [id, body.override_reason ?? null],
        )
      ).rows[0]!;
      await db.query(
        `INSERT INTO app.activity_log (org_id, actor_type, actor_user_id, entity_kind, entity_id, action, after_json, event_digest)
         VALUES ($1,'user',$2,'listing',$3,'listing.published',$4,$5)`,
        [ctx.auth.orgId, ctx.auth.userId, id, JSON.stringify({ status: "published", override: body.override_reason ?? null }), factlotDigest("auditEvent", { action: "listing.published", id })],
      );
      return { status: 200 as const, body: { ok: true, listing: updated } };
    });
    return c.json(result.body, result.status);
  });

  // ---- Leads Inbox ----
  r.get("/leads", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.deals.read")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const leads = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      return (await db.query("SELECT * FROM app.leads ORDER BY created_at DESC LIMIT 100")).rows;
    });
    return c.json({ ok: true, leads });
  });

  // ---- Commission Split & Full Waterfall Preview (Co-Broke, Referral, Team & Annual Tiered Cap) ----
  r.post("/commissions/calculate", async (c) => {
    const b = (await c.req.json()) as {
      gross_commission_cents?: number;
      co_broke_pct_bps?: number;
      referral_pct_bps?: number;
      team_member_pct_bps?: number;
      firm_side_fee_cents?: number;
      agent_pct_bps: number;
      cap_cents?: number | null;
      after_cap_pct_bps?: number | null;
      house_kept_ytd_cents?: number;
    };
    const coBrokeBps = Math.max(0, Math.min(9000, Math.trunc(Number(b.co_broke_pct_bps ?? 0))));
    const referralBps = Math.max(0, Math.min(5000, Math.trunc(Number(b.referral_pct_bps ?? 0))));
    const teamBps = Math.max(0, Math.min(9000, Math.trunc(Number(b.team_member_pct_bps ?? 0))));

    const hasGross = b.gross_commission_cents !== undefined && Number(b.gross_commission_cents) > 0;
    const grossCents = hasGross
      ? Math.max(0, Math.trunc(Number(b.gross_commission_cents)))
      : Math.max(0, Math.trunc(Number(b.firm_side_fee_cents ?? 0)));
    const coBrokeCents = hasGross ? Math.round((grossCents * coBrokeBps) / 10000) : 0;
    const afterCoBrokeCents = Math.max(0, grossCents - coBrokeCents);
    const referralCents = Math.round((afterCoBrokeCents * referralBps) / 10000);
    const firmSideFeeCents = hasGross
      ? Math.max(0, afterCoBrokeCents - referralCents)
      : Math.max(0, Math.trunc(Number(b.firm_side_fee_cents ?? 0)) - referralCents);

    const out = computeCommissionSplit({
      firmSideFeeCents,
      agentPctBps: Number(b.agent_pct_bps ?? 7000),
      capCents: b.cap_cents ?? null,
      afterCapPctBps: b.after_cap_pct_bps ?? null,
      houseKeptYtdCents: Number(b.house_kept_ytd_cents ?? 0),
    });
    const teamMemberShareCents = Math.round((out.agentShareCents * teamBps) / 10000);
    const primaryAgentNetCents = out.agentShareCents - teamMemberShareCents;

    return c.json({
      ok: true,
      split: {
        ...out,
        grossCommissionCents: grossCents,
        coBrokeCents,
        referralCents,
        firmSideFeeCents,
        teamMemberShareCents,
        primaryAgentNetCents,
      },
    });
  });

  /** Accounting / QuickBooks Commission Waterfall CSV Export (`GET /commissions/export.csv`). */
  r.get("/commissions/export.csv", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker"],
      surfaceLabel: "Commission Accounting Export",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);

    const leadAgent = ws.agents?.[0];
    const agentBps = Math.round(Number(leadAgent?.split_pct ?? 75) * 100);
    const capCents = leadAgent?.annual_cap_dollars ? Math.round(leadAgent.annual_cap_dollars * 100) : 2_500_000;
    let runningHouseYtdCents = Math.round(Number(leadAgent?.ytd_house_dollars ?? 0) * 100);

    const csvEsc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [
      [
        "deal_id",
        "deal_title",
        "deal_side",
        "stage",
        "submarket",
        "volume_usd",
        "gross_fee_usd",
        "co_broke_usd",
        "firm_side_gci_usd",
        "house_split_usd",
        "agent_net_payout_usd",
        "hit_annual_cap",
        "assigned_advisor",
      ].join(","),
    ];

    for (const d of (ws.deals || []).filter((x) => !x.archived_at)) {
      const grossFeeCents = Math.round(Number(d.fee || 0) * 100);
      const coopPct = Number(d.cooperating_broker?.coop_fee_pct ?? 0);
      const totalRatePct = Number(d.commission_schedule?.rate_pct ?? 0);
      const coopShareRatio = totalRatePct > 0 && coopPct > 0 ? Math.min(0.6, coopPct / totalRatePct) : 0;
      const coBrokeCents = Math.round(grossFeeCents * coopShareRatio);
      const firmSideCents = Math.max(0, grossFeeCents - coBrokeCents);
      const sp = computeCommissionSplit({
        firmSideFeeCents: firmSideCents,
        agentPctBps: agentBps,
        capCents,
        afterCapPctBps: 9500,
        houseKeptYtdCents: runningHouseYtdCents,
      });
      if (d.stage === "closed" || d.stage === "closing" || d.stage === "contract") {
        runningHouseYtdCents += sp.houseShareCents;
      }
      rows.push(
        [
          csvEsc(d.id),
          csvEsc(d.title),
          csvEsc(d.deal_side || "sale_seller"),
          csvEsc(d.stage),
          csvEsc(d.submarket),
          (Number(d.volume || 0)).toFixed(2),
          (grossFeeCents / 100).toFixed(2),
          (coBrokeCents / 100).toFixed(2),
          (firmSideCents / 100).toFixed(2),
          (sp.houseShareCents / 100).toFixed(2),
          (sp.agentShareCents / 100).toFixed(2),
          sp.hitCap ? "true" : "false",
          csvEsc(leadAgent?.name || ws.firm.name),
        ].join(","),
      );
    }

    return new Response(rows.join("\r\n"), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${slugify(ws.firm.name)}-commissions.csv"`,
      },
    });
  });

  /**
   * 10-Minute Deterministic Broker Price Opinion (BPO / CMA) Builder (`POST /bpo/build`).
   * Computes BOTH As-Is and Stabilized indicated values with explicit lease-up cost deductions
   * (downtime rent loss, TI $/SF, leasing commissions %, CapEx reserve), >= 3 comparables,
   * and mandatory verbatim TREC 22 TAC §535.17(c) disclosure + ready-to-seal packet facts.
   */
  r.post("/bpo/build", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const readCheck = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "10-Minute BPO Builder",
    });
    if (!readCheck.ok) return c.json(readCheck.body, readCheck.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      property_name?: string;
      parcel_record_id?: string;
      asset_class?: string;
      building_sf?: number;
      in_place_occupied_sf?: number;
      in_place_noi_dollars?: number;
      stabilized_noi_dollars?: number;
      as_is_cap_rate?: number;
      stabilized_cap_rate?: number;
      market_rent_psf_yr?: number;
      downtime_months?: number;
      ti_allowance_psf?: number;
      leasing_commission_pct?: number;
      lease_term_years?: number;
      capex_reserve_annual_dollars?: number;
      comp_ids?: string[];
    };

    const propertyName = String(b.property_name ?? "Portway Logistics Center — Bldg A").trim();
    const parcelRecordId = String(b.parcel_record_id ?? "par_BDHND3J3CFSFE").trim();
    const assetClass = String(b.asset_class ?? "industrial").toLowerCase();
    const buildingSf = Math.max(1, Number(b.building_sf ?? 162288));
    const occupiedSf = Math.min(buildingSf, Math.max(0, Number(b.in_place_occupied_sf ?? 68400)));
    const vacantSf = Math.max(0, buildingSf - occupiedSf);
    const inPlaceNoi = Number(b.in_place_noi_dollars ?? 673740);
    const stabilizedNoi = Number(b.stabilized_noi_dollars ?? 1479430);
    const stabilizedCap = Math.min(0.25, Math.max(0.02, Number(b.stabilized_cap_rate ?? 0.0625)));
    const asIsCap = Math.min(0.25, Math.max(0.02, Number(b.as_is_cap_rate ?? stabilizedCap + 0.005)));
    const capexReserve = Math.max(0, Number(b.capex_reserve_annual_dollars ?? Math.round(buildingSf * 0.25)));

    const marketRentPsf = Math.max(0, Number(b.market_rent_psf_yr ?? 10.25));
    const downtimeMonths = Math.max(0, Number(b.downtime_months ?? 6));
    const tiPsf = Math.max(0, Number(b.ti_allowance_psf ?? 8.0));
    const lcPct = Math.max(0, Math.min(20, Number(b.leasing_commission_pct ?? 6.0))) / 100;
    const leaseTermYears = Math.max(1, Number(b.lease_term_years ?? 5));

    // Deterministic @factlot/calc directCap runs
    const stabCapOut = directCap({
      noi: stabilizedNoi,
      noi_basis: "stabilized",
      cap_rate: stabilizedCap,
      capex_reserve_annual: capexReserve,
      area_sf: buildingSf,
    });
    const inPlaceCapOut = directCap({
      noi: Math.max(1, inPlaceNoi),
      noi_basis: "trailing_12",
      cap_rate: asIsCap,
      capex_reserve_annual: capexReserve,
      area_sf: buildingSf,
    });

    const stabilizedValue = Math.round(
      Number((stabCapOut.value as { stabilized_value?: number; as_is_value?: number }).stabilized_value ??
        (stabCapOut.value as { as_is_value?: number }).as_is_value ??
        (stabilizedNoi - capexReserve) / stabilizedCap),
    );
    const stabilizedPsf = Number((stabilizedValue / buildingSf).toFixed(2));

    // Lease-up cost deductions to bridge Stabilized -> Residual As-Is
    const downtimeRentLoss = Math.round(vacantSf * marketRentPsf * (downtimeMonths / 12));
    const tiCost = Math.round(vacantSf * tiPsf);
    const lcCost = Math.round(vacantSf * marketRentPsf * leaseTermYears * lcPct);
    const totalLeaseUpCost = downtimeRentLoss + tiCost + lcCost;

    const residualAsIsValue = Math.max(0, stabilizedValue - totalLeaseUpCost);
    const directInPlaceValue = Math.round(
      Number((inPlaceCapOut.value as { as_is_value?: number; stabilized_value?: number }).as_is_value ??
        (inPlaceCapOut.value as { stabilized_value?: number }).stabilized_value ??
        Math.max(0, inPlaceNoi - capexReserve) / asIsCap),
    );
    const indicatedAsIsValue = residualAsIsValue;
    const indicatedAsIsPsf = Number((indicatedAsIsValue / buildingSf).toFixed(2));

    // Load >= 3 comps from firm's vault (DB + workspace seed)
    let allComps: BrokerComparableItem[] = [...(((ws as { comparables?: BrokerComparableItem[] }).comparables || []))];
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const cRes = await db.query<Record<string, unknown>>(
          "SELECT * FROM app.broker_comparables WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 50",
        );
        const dbMapped = cRes.rows.map(mapDbCompRow);
        const ids = new Set(dbMapped.map((x) => x.id));
        allComps = [...dbMapped, ...allComps.filter((x) => !ids.has(x.id))];
      }).catch(() => {});
    }

    const requestedIds = Array.isArray(b.comp_ids) && b.comp_ids.length ? new Set(b.comp_ids) : null;
    let selectedComps = requestedIds
      ? allComps.filter((cp) => requestedIds.has(cp.id))
      : allComps.filter((cp) => cp.comp_kind === "sale" && cp.asset_class.toLowerCase() === assetClass);
    if (selectedComps.length < 3) {
      const extras = allComps.filter((cp) => !selectedComps.some((s) => s.id === cp.id));
      selectedComps = [...selectedComps, ...extras].slice(0, Math.max(3, selectedComps.length));
    }

    const salePsfs = selectedComps
      .map((cp) => cp.price_psf_dollars)
      .filter((v): v is number => typeof v === "number" && v > 0)
      .sort((a, b) => a - b);
    const compMedianPsf = salePsfs.length
      ? salePsfs[Math.floor(salePsfs.length / 2)]!
      : stabilizedPsf;

    return c.json({
      ok: true,
      formula: "calc.direct_cap@1",
      trec_bpo_disclosure: TREC_BPO_CMA_STATEMENT,
      subject: {
        property_name: propertyName,
        parcel_record_id: parcelRecordId,
        asset_class: assetClass,
        building_sf: buildingSf,
        in_place_occupied_sf: occupiedSf,
        in_place_occupancy_pct: Number(((occupiedSf / buildingSf) * 100).toFixed(1)),
        vacant_sf: vacantSf,
      },
      as_is: {
        in_place_noi_dollars: inPlaceNoi,
        as_is_cap_rate: asIsCap,
        direct_in_place_cap_value_dollars: directInPlaceValue,
        stabilized_less_leaseup_value_dollars: residualAsIsValue,
        indicated_as_is_value_dollars: indicatedAsIsValue,
        indicated_as_is_psf_dollars: indicatedAsIsPsf,
      },
      lease_up_costs: {
        vacant_sf: vacantSf,
        downtime_months: downtimeMonths,
        market_rent_psf_yr: marketRentPsf,
        downtime_rent_loss_dollars: downtimeRentLoss,
        ti_allowance_psf: tiPsf,
        ti_cost_dollars: tiCost,
        leasing_commission_pct: Number((lcPct * 100).toFixed(2)),
        leasing_commission_dollars: lcCost,
        total_lease_up_deduction_dollars: totalLeaseUpCost,
      },
      stabilized: {
        stabilized_noi_dollars: stabilizedNoi,
        capex_reserve_annual_dollars: capexReserve,
        stabilized_cap_rate: stabilizedCap,
        indicated_stabilized_value_dollars: stabilizedValue,
        indicated_stabilized_psf_dollars: stabilizedPsf,
      },
      comparables_summary: {
        comp_count: selectedComps.length,
        meets_three_comp_minimum: selectedComps.length >= 3,
        sale_comp_median_psf_dollars: compMedianPsf,
        comparables: selectedComps,
      },
      ready_packet_draft: {
        packet_type: "listing_pitch",
        title: `${propertyName} — Broker Price Opinion (As-Is $${(indicatedAsIsValue / 1e6).toFixed(2)}M / Stabilized $${(stabilizedValue / 1e6).toFixed(2)}M)`,
        parcel_record_id: parcelRecordId,
        facts: [
          {
            label: "Building Rentable Area",
            value: buildingSf,
            unit: "SF",
            honest_label: "public_record",
            source_citation: `HCAD Certified Roll (${parcelRecordId})`,
          },
          {
            label: "Indicated As-Is BPO Price (Stabilized Less Lease-Up)",
            value: indicatedAsIsValue,
            unit: "USD",
            honest_label: "calculated",
            formula: "calc.direct_cap@1",
            input_labels: ["reported"],
            source_citation: `Stabilized $${stabilizedValue.toLocaleString()} less $${totalLeaseUpCost.toLocaleString()} lease-up deductions`,
          },
          {
            label: "Indicated Stabilized BPO Price",
            value: stabilizedValue,
            unit: "USD",
            honest_label: "calculated",
            formula: "calc.direct_cap@1",
            input_labels: ["reported"],
            source_citation: `Direct Cap on $${stabilizedNoi.toLocaleString()} stabilized NOI @ ${(stabilizedCap * 100).toFixed(2)}% cap`,
          },
        ],
      },
    });
  });

  // ---- AI Agent Draft Approval Queue (Draft-First Autonomy) ----
  r.get("/agent/drafts", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.agent.draft") && !hasPermission(ctx.auth.role, "crm.agent.approve")) {
      return c.json({ ok: false, error: "Forbidden" }, 403);
    }
    const rows = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      return (await db.query("SELECT * FROM app.agent_drafts ORDER BY created_at DESC LIMIT 50")).rows;
    });
    return c.json({ ok: true, drafts: rows });
  });

  r.post("/agent/drafts", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.agent.draft")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as {
      draft_kind: string;
      title: string;
      payload_json: Record<string, unknown>;
      citations_json?: unknown[];
    };
    const serialized = JSON.stringify(b.payload_json ?? {});
    const draft = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      // Load verified firm emails & domains so computeDraftFlags checks ALL candidates (no truncation!)
      const contacts = await db.query<{ email: string }>("SELECT email FROM app.contacts WHERE email IS NOT NULL AND archived_at IS NULL");
      const domains = await db.query<{ hostname: string }>("SELECT hostname FROM app.tenant_domains WHERE verification_status = 'active'");
      const flags = computeDraftFlags(serialized, {
        emails: contacts.rows.map((x) => x.email),
        hosts: domains.rows.map((x) => x.hostname),
      });
      const guard = evaluateCopyGuard(serialized, {
        role: ctx.auth.role,
        surface: b.draft_kind === "followup_email" || b.draft_kind === "listing_kit" ? "broker_client_copy" : "broker_internal",
      });
      const res = await db.query(
        `INSERT INTO app.agent_drafts
          (org_id, requested_by_user_id, draft_kind, title, payload_json, flags_json, guard_issues_json, citations_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING *`,
        [
          ctx.auth.orgId,
          ctx.auth.userId,
          b.draft_kind,
          b.title,
          serialized,
          JSON.stringify(flags),
          JSON.stringify(guard.issues),
          JSON.stringify(b.citations_json ?? []),
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, draft }, 201);
  });

  r.post("/agent/drafts/:id/approve", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "crm.agent.approve")) {
      return c.json({ ok: false, error: "Your role may prepare drafts but cannot approve writes" }, 403);
    }
    const id = c.req.param("id");
    const b = (await c.req.json().catch(() => ({}))) as { acknowledge_flags?: boolean };

    const out = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const dRes = await db.query("SELECT * FROM app.agent_drafts WHERE id = $1 FOR UPDATE", [id]);
      const draft = dRes.rows[0];
      if (!draft) return { status: 404 as const, body: { ok: false, error: "Draft not found" } };
      if (draft.status !== "pending") return { status: 409 as const, body: { ok: false, error: `Draft is already ${draft.status}` } };
      if (new Date(draft.expires_at).getTime() < Date.now()) {
        await db.query("UPDATE app.agent_drafts SET status = 'expired' WHERE id = $1", [id]);
        return { status: 410 as const, body: { ok: false, error: "Draft expired" } };
      }

      const flags = Array.isArray(draft.flags_json) ? draft.flags_json : [];
      if (flags.length > 0 && !b.acknowledge_flags) {
        return {
          status: 422 as const,
          body: { ok: false, error: "Draft has ungrounded external flags — pass acknowledge_flags: true after reviewing", flags },
        };
      }
      const guardIssues = Array.isArray(draft.guard_issues_json) ? draft.guard_issues_json : [];
      if (guardIssues.some((i: { severity?: string }) => i.severity === "block")) {
        return {
          status: 422 as const,
          body: { ok: false, error: "Draft contains compliance-blocked valuation or tax-advice wording", guard_issues: guardIssues },
        };
      }

      let appliedId: string | null = null;
      if (draft.draft_kind === "new_deal") {
        const p = draft.payload_json as Record<string, unknown>;
        const ins = await db.query<{ id: string }>(
          `INSERT INTO app.deals (org_id, property_id, title, deal_type, stage, lead_user_id, next_action, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [ctx.auth.orgId, p.property_id ?? null, p.title ?? draft.title, p.deal_type ?? "lease_landlord", "lead", ctx.auth.userId, p.next_action ?? null, ctx.auth.userId],
        );
        appliedId = ins.rows[0]!.id;
      } else if (draft.draft_kind === "task") {
        const p = draft.payload_json as Record<string, unknown>;
        const ins = await db.query<{ id: string }>(
          `INSERT INTO app.tasks (org_id, entity_kind, entity_id, title, due_on, assignee_user_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [ctx.auth.orgId, p.entity_kind ?? null, p.entity_id ?? null, p.title ?? draft.title, p.due_on ?? null, ctx.auth.userId, ctx.auth.userId],
        );
        appliedId = ins.rows[0]!.id;
      }

      const updated = (
        await db.query(
          `UPDATE app.agent_drafts
              SET status = 'applied', flags_acknowledged = $2, decided_by_user_id = $3, decided_at = now(), applied_resource_id = $4
            WHERE id = $1 RETURNING *`,
          [id, Boolean(b.acknowledge_flags), ctx.auth.userId, appliedId],
        )
      ).rows[0]!;

      await db.query(
        `INSERT INTO app.activity_log (org_id, actor_type, actor_user_id, entity_kind, entity_id, action, after_json, event_digest)
         VALUES ($1,'user',$2,'agent_draft',$3,'draft.applied',$4,$5)`,
        [ctx.auth.orgId, ctx.auth.userId, id, JSON.stringify({ applied_resource_id: appliedId }), factlotDigest("auditEvent", { action: "draft.applied", id, appliedId })],
      );
      return { status: 200 as const, body: { ok: true, draft: updated, applied_resource_id: appliedId } };
    });

    return c.json(out.body, out.status);
  });

  return r;
}
