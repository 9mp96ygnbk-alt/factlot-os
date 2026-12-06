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
import { computeDraftFlags, evaluateCopyGuard } from "@factlot-platform/guardrails";
import type { AuthContext } from "./auth.ts";
import {
  DEMO_BROKER_ORG_ID,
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
  runBrokerConcierge,
} from "./broker-seo-ai.ts";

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

export interface BrokerWebsiteListing {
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
  sf: string;
  spec2_val: string;
  spec2_lbl: string;
  spec3_val: string;
  spec3_lbl: string;
  record_id: string;
  image: string;
  om_pdf_url?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  target_keywords?: string | null;
  description: string;
  agent_id: string;
  agent_name: string;
  agent_license: string;
  status: "published" | "draft";
  published_at: string | null;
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
  created_at: string;
}

export interface BrokerDealItem {
  id: string;
  title: string;
  submarket: string;
  asset_class: string;
  volume: number;
  fee: number;
  stage: "prospecting" | "touring" | "contract" | "closed";
  record_id: string;
  trec: string;
  created_at: string;
}

export interface BrokerAiDraft {
  id: string;
  title: string;
  kind: string;
  record_id: string;
  summary: string;
  flags: string[];
  status: "pending" | "approved" | "rejected";
}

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
    domain: "bayoucommercial.com",
    theme: "portfolio",
    trec_broker_license: "9001234",
    trec_iabs_url: "https://www.trec.texas.gov/forms/information-about-brokerage-services",
    trec_cpn_url: "https://www.trec.texas.gov/forms/consumer-protection-notice",
    office_address: "2800 Post Oak Blvd, Suite 4100 · Houston, TX 77056",
    phone: "(713) 555-0194",
    require_listing_agreement: true,
    seo_title: "Bayou Commercial Partners — Houston Industrial, Office & Retail CRE",
    seo_description:
      "Institutional Greater Houston commercial real estate brokerage offering verified industrial logistics, Class-A office, and retail listings backed by 5-year HCAD public records.",
    seo_keywords:
      "Houston commercial real estate, Houston industrial warehouse for lease, Harris County CRE brokerage, Port of Houston logistics, Energy Corridor office",
    concierge_enabled: true,
    ai_crawlers_allowed: true,
  };

  const agents: BrokerAgent[] = [
    {
      id: "ag_1",
      name: "Jordan Vance",
      title: "Managing Principal",
      role: "managing_broker",
      specialty: "Industrial & Port Logistics",
      license_number: "TX #9001234",
      email: "jvance@bayoucommercial.example",
      phone: "(713) 555-0140",
      split_pct: 80,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 22000,
      bio: "Specializes in Port of Houston cross-dock developments, rail-served distribution, and institutional sale-leasebacks.",
      show_on_website: true,
      active: true,
      created_at: "2026-01-10T10:00:00Z",
    },
    {
      id: "ag_2",
      name: "Elena Castellanos",
      title: "Executive Director",
      role: "senior_director",
      specialty: "Office & Corporate Advisory",
      license_number: "TX #741920",
      email: "ecastellanos@bayoucommercial.example",
      phone: "(713) 555-0142",
      split_pct: 75,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 20000,
      bio: "Advises Fortune 500 headquarters and institutional landlords across Energy Corridor, Uptown, and The Woodlands.",
      show_on_website: true,
      active: true,
      created_at: "2026-01-12T10:00:00Z",
    },
    {
      id: "ag_3",
      name: "Marcus Holloway",
      title: "Senior Vice President",
      role: "sales_agent",
      specialty: "Retail & Investment Sales",
      license_number: "TX #812445",
      email: "mholloway@bayoucommercial.example",
      phone: "(713) 555-0148",
      split_pct: 70,
      annual_cap_dollars: 25000,
      ytd_house_dollars: 15500,
      bio: "Leads urban infill retail leasing, pad-site dispositions, and NNN investment sales across Harris and Fort Bend counties.",
      show_on_website: true,
      active: true,
      created_at: "2026-01-15T10:00:00Z",
    },
  ];

  const listings: BrokerWebsiteListing[] = [
    {
      id: "lst_1",
      slug: "portway-logistics-center",
      name: "Portway Logistics Center — Bldg A",
      submarket: "Port / Ship Channel",
      address: "1000 Portway Blvd · Houston, TX 77015",
      asset_class: "industrial",
      listing_type: "for_lease",
      badge: "For Lease · Class-A Industrial",
      price_main: "$10.50 / SF NNN",
      price_sub: "Est. NNN $2.85 / SF · Available Immediately",
      sf: "100,000 SF",
      spec2_val: "32' Clear",
      spec2_lbl: "Clear Height",
      spec3_val: "24 Dock High",
      spec3_lbl: "Loading",
      record_id: "par_GKAQ9YCGEMN95",
      image: "/images/prop-industrial.jpg",
      description:
        "Institutional-grade rear-load cross-dock logistics facility 4.2 miles from Barbours Cut Container Terminal with 185' concrete truck court, ESFR fire suppression, 3,000 amps heavy power, and immediate Beltway 8 / I-10 access.",
      agent_id: "ag_1",
      agent_name: "Jordan Vance",
      agent_license: "TX #9001234",
      status: "published",
      published_at: "2026-11-28T15:00:00Z",
      created_at: "2026-11-28T15:00:00Z",
    },
    {
      id: "lst_2",
      slug: "energy-plaza-west",
      name: "Energy Plaza West — Tower II",
      submarket: "Energy Corridor",
      address: "14200 Katy Freeway · Houston, TX 77079",
      asset_class: "office",
      listing_type: "for_lease",
      badge: "For Lease · Class-A Office",
      price_main: "$34.00 / SF FSG",
      price_sub: "Full Service Gross · Divisible to 8,500 SF",
      sf: "64,500 SF",
      spec2_val: "LEED Gold",
      spec2_lbl: "Certification",
      spec3_val: "4.0 / 1,000",
      spec3_lbl: "Structured Parking",
      record_id: "par_Q106ZGVANQN68",
      image: "/images/prop-office.jpg",
      description:
        "Flagship glass-and-limestone corporate campus with double-height travertine lobby, executive conference center, tenant fitness club, and direct I-10 visibility in the heart of Houston's Energy Corridor.",
      agent_id: "ag_2",
      agent_name: "Elena Castellanos",
      agent_license: "TX #741920",
      status: "published",
      published_at: "2026-11-29T15:00:00Z",
      created_at: "2026-11-29T15:00:00Z",
    },
    {
      id: "lst_3",
      slug: "river-oaks-pavilion",
      name: "River Oaks Pavilion — Corner Anchor",
      submarket: "River Oaks / Uptown",
      address: "3815 Westheimer Rd · Houston, TX 77027",
      asset_class: "retail",
      listing_type: "for_lease",
      badge: "For Lease · Luxury Retail",
      price_main: "$58.00 / SF NNN",
      price_sub: "Est. NNN $14.20 / SF · Patio & Valet Ready",
      sf: "28,400 SF",
      spec2_val: "52,400 VPD",
      spec2_lbl: "Traffic Count",
      spec3_val: "$198K AHHI",
      spec3_lbl: "1-Mile Income",
      record_id: "par_GKAQ9YCGEMN95",
      image: "/images/prop-retail.jpg",
      description:
        "Architectural travertine-and-bronze open-air retail & culinary destination fronting Westheimer Road. Exceptional visibility, shaded pedestrian promenade, dedicated valet court, and institutional co-tenancy.",
      agent_id: "ag_3",
      agent_name: "Marcus Holloway",
      agent_license: "TX #812445",
      status: "published",
      published_at: "2026-11-30T15:00:00Z",
      created_at: "2026-11-30T15:00:00Z",
    },
    {
      id: "lst_4",
      slug: "bayport-distribution-investment",
      name: "Bayport Distribution Park — NNN Sale",
      submarket: "Port / Ship Channel",
      address: "11850 Bay Area Blvd · Pasadena, TX 77507",
      asset_class: "industrial",
      listing_type: "for_sale",
      badge: "Investment Sale · Single-Tenant NNN",
      price_main: "$29,400,000",
      price_sub: "6.25% Stated Cap · 7.4-Year WALT",
      sf: "215,000 SF",
      spec2_val: "36' Clear",
      spec2_lbl: "Clear Height",
      spec3_val: "2023 Built",
      spec3_lbl: "Vintage",
      record_id: "par_GKAQ9YCGEMN95",
      image: "/images/prop-bayport.jpg",
      description:
        "Stabilized institutional industrial investment 100% leased to an investment-grade global logistics operator with 3.25% annual escalations, zero landlord roof/structure obligations, and verified FactLot estoppel package ready for lender review.",
      agent_id: "ag_1",
      agent_name: "Jordan Vance",
      agent_license: "TX #9001234",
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
      message: "Seeking 80,000–120,000 SF cross-dock near Barbours Cut with 32'+ clear height for Q2 move-in.",
      listing_slug: "portway-logistics-center",
      created_at: "2026-12-04T18:20:00Z",
    },
  ];

  const deals: BrokerDealItem[] = [
    {
      id: "d1",
      title: "Portway Logistics Center — 100k SF",
      submarket: "Port / Ship Channel",
      asset_class: "Industrial",
      volume: 10500000,
      fee: 420000,
      stage: "touring",
      record_id: "par_GKAQ9YCGEMN95",
      trec: "Landlord Agency",
      created_at: "2026-12-01T14:00:00Z",
    },
    {
      id: "d2",
      title: "Energy Plaza West — Tower II Lease",
      submarket: "Energy Corridor",
      asset_class: "Office",
      volume: 14200000,
      fee: 385000,
      stage: "contract",
      record_id: "par_Q106ZGVANQN68",
      trec: "Tenant Rep",
      created_at: "2026-12-02T14:00:00Z",
    },
    {
      id: "d3",
      title: "Bayport Distribution — NNN Sale",
      submarket: "Pasadena / Port",
      asset_class: "Investment",
      volume: 29400000,
      fee: 588000,
      stage: "contract",
      record_id: "par_GKAQ9YCGEMN95",
      trec: "Seller Exclusive",
      created_at: "2026-12-02T16:00:00Z",
    },
    {
      id: "d4",
      title: "River Oaks Pavilion — Corner Anchor",
      submarket: "River Oaks / Uptown",
      asset_class: "Retail",
      volume: 8200000,
      fee: 328000,
      stage: "prospecting",
      record_id: "par_GKAQ9YCGEMN95",
      trec: "Intermediary Ack",
      created_at: "2026-12-03T11:00:00Z",
    },
    {
      id: "d5",
      title: "Westpark Industrial BTS — 78k SF",
      submarket: "Southwest Houston",
      asset_class: "Industrial",
      volume: 6100000,
      fee: 220000,
      stage: "closed",
      record_id: "par_GKAQ9YCGEMN95",
      trec: "Closed · Certified",
      created_at: "2026-11-28T11:00:00Z",
    },
  ];

  const drafts: BrokerAiDraft[] = [
    {
      id: "dr1",
      title: "Publish Offering Kit: Portway Logistics 100k SF",
      kind: "listing_publish",
      record_id: "par_GKAQ9YCGEMN95",
      summary:
        "All square footage, 2026 HCAD assessed values, and taxing districts matched verified public records. Zero unverified claims or valuation language detected.",
      flags: [],
      status: "pending",
    },
    {
      id: "dr2",
      title: "Off-Market Outreach: Energy Corridor Owner Brief",
      kind: "client_email",
      record_id: "par_Q106ZGVANQN68",
      summary:
        "Drafted bilingual intro comparing Harris County Class-A office median $/SF ($164.89/SF) with statutory Texas Tax Code §41.44 protest timing.",
      flags: ["1 external link requires explicit broker acknowledgment"],
      status: "pending",
    },
    {
      id: "dr3",
      title: "Create Lender Debt-Sizing Memo: Bayport Distribution",
      kind: "underwriting_memo",
      record_id: "par_GKAQ9YCGEMN95",
      summary:
        "Prepared deterministic calc_debt_sizing@3 package (65% LTV / 1.25x DSCR) ready to attach to the Bayport NNN data room.",
      flags: [],
      status: "pending",
    },
  ];

  const activity: BrokerActivityEntry[] = [
    {
      id: "act_1",
      time: "Verified",
      action_text: "Published Portway Logistics Center to bayoucommercial.com",
      badge: "Verified",
      badge_class: "green",
    },
    {
      id: "act_2",
      time: "Synced",
      action_text: "Synced 5-yr HCAD roll for par_GKAQ9YCGEMN95",
      badge: "FactLot AI",
      badge_class: "gold",
    },
  ];

  return { firm, agents, listings, inquiries, deals, drafts, activity };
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
    trec_iabs_url: "https://www.trec.texas.gov/forms/information-about-brokerage-services",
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
      action_text: `Initialized ${org.name} brokerage workspace on FactLot PostgreSQL 17 RLS`,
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
  };
}

export function createBrokerRoutes(opts: {
  appPool: DbPool | null;
  sitePool?: DbPool | null;
  firebaseProjectId?: string;
  getAuth: (c: { req: { raw: Request } }) => Promise<AuthContext | null>;
}) {
  const r = new Hono();

  async function loadBrokerWs(c: { req: { raw: Request } }) {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const ws = await loadWorkspaceState(opts.appPool, ctx.orgId, "broker", () =>
      createInitialBrokerWorkspaceForOrg(ctx),
    );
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
    const reqSlug = (c.req.query("slug") ?? "").trim().toLowerCase();
    const reqDomain = (
      c.req.query("domain") ??
      c.req.header("x-forwarded-host") ??
      c.req.header("host") ??
      ""
    )
      .split(",")[0]!
      .trim()
      .toLowerCase();
    const baseUrl = new URL(c.req.url).origin;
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
        let ws = site.workspace_state as ReturnType<typeof createInitialBrokerWorkspace> | null;
        if (!ws || !ws.firm) {
          ws =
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
                    trec_iabs_url: "https://www.trec.texas.gov/forms/information-about-brokerage-services",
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
                };
          if (opts.appPool && orgId === DEMO_BROKER_ORG_ID) {
            await saveWorkspaceState(opts.appPool, orgId, "broker", ws).catch(() => {});
          }
        }
        return { orgId, slug, domainStatus, ws, baseUrl };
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

  /** W-4 isolated public projection consumed by ANY brokerage's custom-domain visitor website. */
  r.get("/public-site", async (c) => {
    const { orgId, slug, domainStatus, ws, baseUrl } = await resolvePublicSiteState(c);
    const jsonLd = buildBrokerJsonLd(ws.firm, slug, ws.listings || [], ws.agents || [], baseUrl);
    return c.json({
      ok: true,
      org_id: orgId,
      slug,
      domain_status: domainStatus,
      firm: {
        name: ws.firm.name,
        domain: ws.firm.domain,
        theme: ws.firm.theme,
        trec_broker_license: ws.firm.trec_broker_license,
        trec_iabs_url: ws.firm.trec_iabs_url,
        trec_cpn_url: ws.firm.trec_cpn_url,
        office_address: ws.firm.office_address,
        phone: ws.firm.phone,
        seo_title: ws.firm.seo_title || `${ws.firm.name} — Greater Houston Commercial Real Estate`,
        seo_description:
          ws.firm.seo_description ||
          `${ws.firm.name} institutional commercial listings backed by verified HCAD public records.`,
        seo_keywords: ws.firm.seo_keywords || "",
        concierge_enabled: ws.firm.concierge_enabled !== false,
        ai_crawlers_allowed: ws.firm.ai_crawlers_allowed !== false,
      },
      seo: {
        json_ld: jsonLd,
        llms_txt_url: `/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`,
        facts_json_url: `/api/v1/broker/public-site/facts.json?slug=${encodeURIComponent(slug)}`,
        agent_card_url: `/api/v1/broker/public-site/agent.json?slug=${encodeURIComponent(slug)}`,
        sitemap_url: `/api/v1/broker/public-site/sitemap.xml?slug=${encodeURIComponent(slug)}`,
      },
      listings: (ws.listings || []).filter((l) => l.status === "published"),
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
    await recordAnalyticsEvent(c, { orgId, eventType: "ai_llms_txt", path: "/llms.txt", hintKind: "ai_agent" });
    const txt = buildBrokerLlmsTxt(ws.firm, slug, ws.listings || [], ws.agents || [], baseUrl);
    return new Response(txt, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=120" },
    });
  });

  /** Per-brokerage canonical FactLot facts.json feed (auto-tracks AI agent reads). */
  r.get("/public-site/facts.json", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    await recordAnalyticsEvent(c, { orgId, eventType: "ai_facts_json", path: "/facts.json", hintKind: "ai_agent" });
    return c.json(buildBrokerFactsJson(ws.firm, slug, ws.listings || [], ws.agents || [], baseUrl));
  });

  /** Per-brokerage Google A2A Agent Card (agent.json). */
  r.get("/public-site/agent.json", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    await recordAnalyticsEvent(c, { orgId, eventType: "ai_agent_card", path: "/.well-known/agent.json", hintKind: "ai_agent" });
    return c.json(buildBrokerAgentCard(ws.firm, slug, ws.listings || [], baseUrl));
  });

  /** Per-brokerage dynamic XML Sitemap. */
  r.get("/public-site/sitemap.xml", async (c) => {
    const { orgId, slug, ws, baseUrl } = await resolvePublicSiteState(c);
    await recordAnalyticsEvent(c, { orgId, eventType: "seo_sitemap", path: "/sitemap.xml" });
    const xml = buildBrokerSitemapXml(ws.firm, slug, ws.listings || [], baseUrl);
    return new Response(xml, {
      status: 200,
      headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" },
    });
  });

  /** Per-brokerage AI-friendly robots.txt. */
  r.get("/public-site/robots.txt", async (c) => {
    const { slug, ws, baseUrl } = await resolvePublicSiteState(c);
    const txt = buildBrokerRobotsTxt(ws.firm, slug, baseUrl);
    return new Response(txt, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
    });
  });

  /** Live Vertex AI Gemini 3 Flash Deal Concierge embedded on the brokerage's public website. */
  r.post("/public-site/concierge", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { question?: string; slug?: string; domain?: string };
    const question = String(b.question ?? "").trim();
    if (question.length < 3) return c.json({ ok: false, error: "Please enter a question (min 3 characters)." }, 400);
    const { orgId, ws } = await resolvePublicSiteState(c);
    await recordAnalyticsEvent(c, { orgId, eventType: "concierge_ask", path: "/concierge" });
    const result = await runBrokerConcierge({
      question,
      firm: ws.firm,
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
    const days = Math.min(90, Math.max(7, Number(c.req.query("days") ?? 30)));
    const slug = ctx.org?.slug ?? "bayou-commercial";
    const domainStatus = ctx.org?.domain_status ?? "active";
    const baseUrl = new URL(c.req.url).origin;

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

    // Agent performance attribution
    const agentPerf = (ws.agents || []).map((a) => {
      const assignedListings = (ws.listings || []).filter((l) => l.agent_id === a.id);
      const assignedSlugs = new Set(assignedListings.map((l) => l.slug));
      const views = rows.filter(
        (ev) => ev.event_type === "listing_view" && (ev.agent_id === a.id || (ev.listing_slug && assignedSlugs.has(ev.listing_slug))),
      ).length;
      const leads = (ws.inquiries || []).filter(
        (ld) => ld.agent_id === a.id || (ld.listing_slug && assignedSlugs.has(ld.listing_slug)),
      ).length;
      return {
        agent_id: a.id,
        name: a.name,
        title: a.title,
        listings_count: assignedListings.length,
        views,
        leads,
        cap_progress_pct: a.annual_cap_dollars > 0 ? Math.min(100, Math.round((a.ytd_house_dollars / a.annual_cap_dollars) * 100)) : 100,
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

  /** Full Broker Back-End Admin Workspace (firm settings, published + draft listings, agents, leads, deals, drafts, activity, incoming owner mandates & investor LOIs). */
  r.get("/workspace", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    let incomingMandates: unknown[] = [];
    let investorLois: unknown[] = [];
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const [mRes, lRes] = await Promise.all([
          db.query("SELECT * FROM app.list_incoming_mandates($1)", [ctx.orgId]),
          db.query("SELECT * FROM app.investor_lois ORDER BY created_at DESC LIMIT 30"),
        ]);
        incomingMandates = mRes.rows;
        investorLois = lRes.rows;
      }).catch(() => {});
    }
    return c.json({
      ok: true,
      org_id: ctx.orgId,
      slug: ctx.org?.slug ?? "bayou-commercial",
      is_demo: ctx.isDemo,
      domain_status: ctx.org?.domain_status ?? "active",
      persisted: Boolean(opts.appPool),
      firm: ws.firm,
      listings: ws.listings,
      agents: ws.agents,
      inquiries: ws.inquiries,
      deals: ws.deals,
      drafts: ws.drafts,
      activity: ws.activity,
      incoming_mandates: incomingMandates,
      investor_lois: investorLois,
      stats: {
        published_listings: ws.listings.filter((l) => l.status === "published").length,
        draft_listings: ws.listings.filter((l) => l.status === "draft").length,
        active_agents: ws.agents.filter((a) => a.active).length,
        public_agents: ws.agents.filter((a) => a.active && a.show_on_website).length,
        inbound_leads: ws.inquiries.length,
        pending_drafts: ws.drafts.filter((d) => d.status === "pending").length,
        incoming_mandates: incomingMandates.filter((m) => (m as { status?: string }).status === "active").length,
        open_lois: investorLois.filter((l) => (l as { status?: string }).status === "submitted").length,
      },
    });
  });

  /** Accept an incoming Owner Mandate from app.owner_mandates -> creates a REAL persisted Deal in Broker Kanban. */
  r.post("/workspace/mandates/:id/accept", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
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
    const title = String(mandateRow?.title ?? mandateRow?.property_name ?? b.title ?? "Owner Mandate").trim();
    const mandateType = String(mandateRow?.mandate_type ?? b.mandate_type ?? "Investment Disposition");
    const rowVol = mandateRow?.volume_cents ? Math.round(Number(mandateRow.volume_cents) / 100) : null;
    const rowFee = mandateRow?.fee_cents ? Math.round(Number(mandateRow.fee_cents) / 100) : null;
    const volume = Math.max(0, Number(rowVol ?? b.volume ?? 16800000));
    const fee = Math.max(0, Number(rowFee ?? b.fee ?? Math.round(volume * 0.025)));
    const deal: BrokerDealItem = {
      id: `d_mnd_${Date.now().toString(36)}`,
      title: title.includes("—") ? title : `${title} — ${mandateType}`,
      submarket: String(mandateRow?.submarket ?? b.submarket ?? "Greater Houston"),
      asset_class: String(mandateRow?.asset_class ?? b.asset_class ?? "Industrial"),
      volume,
      fee,
      stage: "prospecting",
      record_id: String(mandateRow?.record_id ?? b.record_id ?? "par_GKAQ9YCGEMN95"),
      trec: "Owner-Shared Exclusive Mandate",
      created_at: new Date().toISOString(),
    };
    ws.deals.unshift(deal);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Accepted Owner OS mandate into Deal Pipeline: ${deal.title}`,
      badge: "Mandate Accepted",
      badge_class: "green",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal, mandate_id: id }, 201);
  });

  /** Convert an Inbound Website Lead into a REAL persisted Deal in Broker Kanban. */
  r.post("/workspace/leads/:id/convert", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const lead = ws.inquiries.find((x) => x.id === id);
    if (!lead) return c.json({ ok: false, error: "Lead not found" }, 404);
    const deal: BrokerDealItem = {
      id: `d_ld_${Date.now().toString(36)}`,
      title: `${lead.company || lead.name} — ${lead.interest}`,
      submarket: "Greater Houston",
      asset_class: lead.interest.toLowerCase().includes("sale") ? "Investment Sale" : "Leasing",
      volume: 6500000,
      fee: 195000,
      stage: "prospecting",
      record_id: "par_GKAQ9YCGEMN95",
      trec: "Website Inquiry Lead",
      created_at: new Date().toISOString(),
    };
    ws.deals.unshift(deal);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Converted website lead (${lead.name} · ${lead.company}) into active Deal`,
      badge: "Lead -> Deal",
      badge_class: "green",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal, lead_id: id }, 201);
  });

  /** Live Custom-Domain DNS Verification Check (CNAME or TXT). */
  r.post("/workspace/domain/verify", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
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

  /** Create a new deal in the live Broker Pipeline Kanban. */
  r.post("/workspace/deals", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(b.title ?? "").trim();
    if (!title) return c.json({ ok: false, error: "title is required" }, 400);
    const stage = (["prospecting", "touring", "contract", "closed"].includes(String(b.stage))
      ? String(b.stage)
      : "prospecting") as BrokerDealItem["stage"];
    const deal: BrokerDealItem = {
      id: `d_${Date.now().toString(36)}`,
      title,
      submarket: String(b.submarket ?? "Greater Houston").trim() || "Greater Houston",
      asset_class: String(b.asset_class ?? "Industrial").trim() || "Industrial",
      volume: Math.max(0, Number(b.volume ?? 0)),
      fee: Math.max(0, Number(b.fee ?? 0)),
      stage,
      record_id: String(b.record_id ?? "par_GKAQ9YCGEMN95").trim() || "par_GKAQ9YCGEMN95",
      trec: String(b.trec ?? "Exclusive Mandate").trim(),
      created_at: new Date().toISOString(),
    };
    ws.deals.unshift(deal);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `Created mandate: ${deal.title} (${deal.record_id})`,
      badge: "New Deal",
      badge_class: "green",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal }, 201);
  });

  /** Advance or update a deal stage in the Broker Pipeline Kanban. */
  r.patch("/workspace/deals/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const deal = ws.deals.find((d) => d.id === id);
    if (!deal) return c.json({ ok: false, error: "Deal not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (["prospecting", "touring", "contract", "closed"].includes(String(b.stage))) {
      deal.stage = String(b.stage) as BrokerDealItem["stage"];
      ws.activity.unshift({
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `Moved "${deal.title}" to ${deal.stage}`,
        badge: "Pipeline",
        badge_class: "gold",
      });
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, deal });
  });

  /** Delete a deal from the Broker Pipeline. */
  r.delete("/workspace/deals/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const idx = ws.deals.findIndex((d) => d.id === id);
    if (idx === -1) return c.json({ ok: false, error: "Deal not found" }, 404);
    const [removed] = ws.deals.splice(idx, 1);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, removed });
  });

  /** Submit a Draft-First AI Agent Proposal into the Approval Queue (with untruncated guardrail risk scanning). */
  r.post("/workspace/drafts", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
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
      record_id: String(b.record_id ?? "par_GKAQ9YCGEMN95"),
      summary: summary || "Prepared by FactLot autonomous AI agent for 1-click managing broker approval.",
      flags,
      status: "pending",
    };
    ws.drafts.unshift(draft);
    ws.activity.unshift({
      id: `act_${Date.now().toString(36)}`,
      time: new Date().toISOString().slice(11, 16) + " UTC",
      action_text: `AI Agent queued draft for approval: ${draft.title} (${flags.length} flags)`,
      badge: "AI Draft",
      badge_class: flags.length ? "warn" : "gold",
    });
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, draft }, 201);
  });

  /** Approve or dismiss an AI Agent Draft (Draft-First Autonomy — executes real side effects on approve!). */
  r.post("/workspace/drafts/:id/decide", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const draft = ws.drafts.find((d) => d.id === id);
    if (!draft) return c.json({ ok: false, error: "Draft not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { action?: "approve" | "reject" | "reset" };
    let executedEffect: string | null = null;
    if (b.action === "reset") {
      draft.status = "pending";
    } else {
      draft.status = b.action === "reject" ? "rejected" : "approved";
      if (draft.status === "approved" && draft.kind === "new_deal") {
        const createdDeal: BrokerDealItem = {
          id: `d_ai_${Date.now().toString(36)}`,
          title: draft.title.replace(/^Create Deal:\s*/i, ""),
          submarket: "Greater Houston",
          asset_class: "Industrial",
          volume: 12000000,
          fee: 360000,
          stage: "prospecting",
          record_id: draft.record_id || "par_GKAQ9YCGEMN95",
          trec: "AI Draft Approved",
          created_at: new Date().toISOString(),
        };
        ws.deals.unshift(createdDeal);
        executedEffect = `created_deal:${createdDeal.id}`;
      }
      ws.activity.unshift({
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `${draft.status === "approved" ? "Approved & executed" : "Dismissed"} AI draft: ${draft.title}`,
        badge: draft.status === "approved" ? "AI Executed" : "Dismissed",
        badge_class: draft.status === "approved" ? "green" : "warn",
      });
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, draft, executed_effect: executedEffect });
  });

  /** Archive/delete an inbound website lead. */
  r.delete("/workspace/inquiries/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const idx = ws.inquiries.findIndex((x) => x.id === id);
    if (idx === -1) return c.json({ ok: false, error: "Lead not found" }, 404);
    const [removed] = ws.inquiries.splice(idx, 1);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, removed });
  });

  /** Update Brokerage Firm Profile, Custom Domain, Theme & TREC Compliance Settings. */
  r.patch("/workspace/firm", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as Partial<BrokerFirmProfile>;
    if (typeof b.name === "string" && b.name.trim()) ws.firm.name = b.name.trim();
    if (typeof b.domain === "string" && b.domain.trim()) {
      ws.firm.domain = b.domain.trim().toLowerCase().replace(/^https?:\/\/|\/.*$/g, "");
    }
    if (b.theme && ["portfolio", "principal", "gallery", "index"].includes(b.theme)) ws.firm.theme = b.theme;
    if (typeof b.trec_broker_license === "string") ws.firm.trec_broker_license = b.trec_broker_license.trim();
    if (typeof b.trec_iabs_url === "string" && /^https:\/\//i.test(b.trec_iabs_url.trim())) ws.firm.trec_iabs_url = b.trec_iabs_url.trim();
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

  /** Add a new commercial property listing (enforces FactLot copy compliance guardrails) & optionally publish live immediately. */
  r.post("/workspace/listings", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    const address = String(b.address ?? "").trim();
    if (!name || !address) return c.json({ ok: false, error: "name and address are required" }, 400);

    const description = String(b.description ?? "").trim();
    const copyCheck = evaluateCopyGuard(`${name}\n${description}`, {
      role: "broker",
      surface: "public_listing",
    });
    if (!copyCheck.allowed) {
      return c.json(
        { ok: false, error: "Listing copy blocked by Texas brokerage compliance guard", issues: copyCheck.issues },
        422,
      );
    }

    const assetClass = (["industrial", "office", "retail"].includes(String(b.asset_class))
      ? String(b.asset_class)
      : "industrial") as "industrial" | "office" | "retail";
    const listingType = (String(b.listing_type) === "for_sale" ? "for_sale" : "for_lease") as "for_lease" | "for_sale";
    const status = (String(b.status) === "draft" ? "draft" : "published") as "published" | "draft";
    const assignedAgent = ws.agents.find((a) => a.id === String(b.agent_id)) ?? ws.agents[0];
    const classLabel = assetClass === "office" ? "Class-A Office" : assetClass === "retail" ? "Luxury Retail" : "Class-A Industrial";
    const typeLabel = listingType === "for_sale" ? "Investment Sale" : "For Lease";
    const rawImage = String(b.image ?? "").trim();
    const safeImage =
      rawImage.startsWith("/images/") || rawImage.startsWith("/api/v1/media/") || rawImage.startsWith("https://")
        ? rawImage
        : defaultListingImage(assetClass, listingType);
    const rawOm = String(b.om_pdf_url ?? "").trim();
    const safeOm =
      rawOm.startsWith("/api/v1/media/") || rawOm.startsWith("https://") ? rawOm : null;

    const created: BrokerWebsiteListing = {
      id: `lst_${Date.now().toString(36)}`,
      slug: `${slugify(name)}-${Date.now().toString(36).slice(-3)}`,
      name,
      submarket: String(b.submarket ?? "Greater Houston").trim() || "Greater Houston",
      address,
      asset_class: assetClass,
      listing_type: listingType,
      badge: `${typeLabel} · ${classLabel}`,
      price_main: String(b.price_main ?? "Contact for Pricing").trim() || "Contact for Pricing",
      price_sub: String(b.price_sub ?? "Verified FactLot Public-Record Provenance").trim(),
      sf: String(b.sf ?? "50,000 SF").trim() || "50,000 SF",
      spec2_val: String(b.spec2_val ?? (assetClass === "industrial" ? "32' Clear" : "Class A")).trim(),
      spec2_lbl: String(b.spec2_lbl ?? (assetClass === "industrial" ? "Clear Height" : "Grade")).trim(),
      spec3_val: String(b.spec3_val ?? (assetClass === "industrial" ? "Dock High" : "4.0 / 1,000")).trim(),
      spec3_lbl: String(b.spec3_lbl ?? (assetClass === "industrial" ? "Loading" : "Parking")).trim(),
      record_id: String(b.record_id ?? "par_GKAQ9YCGEMN95").trim() || "par_GKAQ9YCGEMN95",
      image: safeImage,
      om_pdf_url: safeOm,
      seo_title: typeof b.seo_title === "string" && b.seo_title.trim() ? b.seo_title.trim() : null,
      seo_description: typeof b.seo_description === "string" && b.seo_description.trim() ? b.seo_description.trim() : null,
      target_keywords: typeof b.target_keywords === "string" && b.target_keywords.trim() ? b.target_keywords.trim() : null,
      description:
        description ||
        "Institutional Houston commercial offering backed by verified Harris County public-record provenance and FactLot underwriting.",
      agent_id: assignedAgent?.id ?? "ag_principal",
      agent_name: assignedAgent?.name ?? ws.firm.name,
      agent_license: assignedAgent?.license_number ?? ws.firm.trec_broker_license,
      status,
      published_at: status === "published" ? new Date().toISOString() : null,
      created_at: new Date().toISOString(),
    };
    ws.listings.unshift(created);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, listing: created }, 201);
  });

  /** Publish, unpublish, or edit an existing property listing. */
  r.patch("/workspace/listings/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const item = ws.listings.find((l) => l.id === id);
    if (!item) return c.json({ ok: false, error: "Listing not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (b.status === "published" || b.status === "draft") {
      item.status = b.status;
      if (b.status === "published" && !item.published_at) item.published_at = new Date().toISOString();
    }
    if (typeof b.price_main === "string" && b.price_main.trim()) item.price_main = b.price_main.trim();
    if (typeof b.sf === "string" && b.sf.trim()) item.sf = b.sf.trim();
    if (typeof b.image === "string" && (b.image.startsWith("/images/") || b.image.startsWith("/api/v1/media/") || b.image.startsWith("https://"))) {
      item.image = b.image.trim();
    }
    if (typeof b.om_pdf_url === "string" && (b.om_pdf_url.startsWith("/api/v1/media/") || b.om_pdf_url.startsWith("https://"))) {
      item.om_pdf_url = b.om_pdf_url.trim();
    }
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

  /** Delete a property listing from the brokerage CMS. */
  r.delete("/workspace/listings/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const idx = ws.listings.findIndex((l) => l.id === id);
    if (idx === -1) return c.json({ ok: false, error: "Listing not found" }, 404);
    const [removed] = ws.listings.splice(idx, 1);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, removed });
  });

  /** Add a new licensed Real Estate Agent / Team Member to the Brokerage Admin roster. */
  r.post("/workspace/agents", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    if (!name) return c.json({ ok: false, error: "name is required" }, 400);
    const role = (["managing_broker", "senior_director", "sales_agent", "analyst", "coordinator"].includes(String(b.role))
      ? String(b.role)
      : "sales_agent") as BrokerAgent["role"];
    const rawPhoto = String(b.photo_url ?? "").trim();
    const safePhoto =
      rawPhoto.startsWith("/api/v1/media/") || rawPhoto.startsWith("/images/") || rawPhoto.startsWith("https://")
        ? rawPhoto
        : null;

    const agent: BrokerAgent = {
      id: `ag_${Date.now().toString(36)}`,
      name,
      title: String(b.title ?? "Senior Associate").trim() || "Senior Associate",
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
        "Licensed Greater Houston commercial real estate advisor focused on institutional agency and tenant representation.",
      show_on_website: b.show_on_website !== false,
      active: true,
      created_at: new Date().toISOString(),
    };
    ws.agents.push(agent);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, agent }, 201);
  });

  /** Full Edit for a team member (profile, photo, TREC license, split/cap, public website visibility). */
  r.patch("/workspace/agents/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const ag = ws.agents.find((a) => a.id === id);
    if (!ag) return c.json({ ok: false, error: "Agent not found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as Partial<BrokerAgent>;
    if (typeof b.name === "string" && b.name.trim()) ag.name = b.name.trim();
    if (typeof b.title === "string" && b.title.trim()) ag.title = b.title.trim();
    if (b.role && ["managing_broker", "senior_director", "sales_agent", "analyst", "coordinator"].includes(b.role)) {
      ag.role = b.role;
    }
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

  /** Remove an agent from the active brokerage roster. */
  r.delete("/workspace/agents/:id", async (c) => {
    const { ctx, ws } = await loadBrokerWs(c);
    const id = c.req.param("id");
    const idx = ws.agents.findIndex((a) => a.id === id);
    if (idx === -1) return c.json({ ok: false, error: "Agent not found" }, 404);
    const [removed] = ws.agents.splice(idx, 1);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", ws);
    return c.json({ ok: true, removed });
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

  // ---- Commission Split Preview (pure deterministic, works even without DB) ----
  r.post("/commissions/calculate", async (c) => {
    const b = (await c.req.json()) as {
      firm_side_fee_cents: number;
      agent_pct_bps: number;
      cap_cents?: number | null;
      after_cap_pct_bps?: number | null;
      house_kept_ytd_cents?: number;
    };
    const out = computeCommissionSplit({
      firmSideFeeCents: Number(b.firm_side_fee_cents ?? 0),
      agentPctBps: Number(b.agent_pct_bps ?? 7000),
      capCents: b.cap_cents ?? null,
      afterCapPctBps: b.after_cap_pct_bps ?? null,
      houseKeptYtdCents: Number(b.house_kept_ytd_cents ?? 0),
    });
    return c.json({ ok: true, split: out });
  });

  // ---- AI Agent Draft Approval Queue (Draft-First Autonomy) ----
  r.get("/agent/drafts", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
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
