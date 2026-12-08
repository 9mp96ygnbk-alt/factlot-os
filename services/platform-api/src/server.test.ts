import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPlatformApp } from "./server.ts";
import { computeCommissionSplit } from "./routes-broker.ts";
import { DEMO_BROKER_ORG_ID, DEMO_OWNER_ORG_ID } from "./workspace-store.ts";

describe("Commission Split Arithmetic (0058)", () => {
  it("respects annual house cap accurately when crossing cap mid-deal", () => {
    // $100,000 fee, 70/30 split (30% house = $30k), $25k annual cap, $20k already kept YTD -> $5k left to cap
    // Post-cap split 95/5 -> remaining fee beyond pre-cap ($16,667) is $83,333 -> house takes 5% ($4,167)
    const res = computeCommissionSplit({
      firmSideFeeCents: 10_000_000,
      agentPctBps: 7000,
      capCents: 2_500_000,
      afterCapPctBps: 9500,
      houseKeptYtdCents: 2_000_000,
    });
    assert.equal(res.hitCap, true);
    assert.equal(res.capRemainingCents, 0);
    assert.equal(res.agentShareCents + res.houseShareCents, 10_000_000);
    assert.ok(res.houseShareCents < 1_000_000, "House share must stay well below uncapped 30%");
  });
});

describe("Custom-Domain Multi-Tenant Public Website SSR", () => {
  const app = createPlatformApp({
    appPool: null,
    sitePool: null,
    mockSiteOrg: {
      org_id: "11111111-1111-1111-1111-111111111111",
      org_slug: "bayou-cre",
      org_name: "Bayou Industrial Partners",
      hostname: "bayouindustrial.example",
      site_theme: "portfolio",
      primary_market: "houston-tx",
      state_code: "TX",
      trec_broker_license: "TREC Demo #900000-DEMO",
      trec_iabs_url: "https://bayouindustrial.example/iabs.pdf",
      trec_cpn_url: null,
      brand_config: {},
    },
    mockSiteListings: [
      {
        id: "22222222-2222-2222-2222-222222222222",
        org_id: "11111111-1111-1111-1111-111111111111",
        slug: "port-houston-logistics-100k",
        listing_type: "for_lease",
        headline: "93,888 SF Cross-Dock Near North Beltway 8",
        summary: "32-foot clear height, ESFR sprinklers, heavy power.",
        asking_price_cents: null,
        asking_rent_psf_cents: 1075,
        nnn_psf_cents: 280,
        available_sf: 93888,
        parcel_record_id: "par_BDHND3J3CFSFE",
        property_name: "Portway Logistics Center",
        address_line: "500 N Sam Houston Pkwy W",
        city: "Houston",
        state_code: "TX",
        postal_code: "77067",
        submarket: "North Beltway 8 / Port Feeder",
        asset_class: "industrial",
        building_sf: 162288,
        year_built: 2023,
        lat: 29.94,
        lng: -95.42,
        broker_name: "Lead Broker",
        broker_title: "Managing Principal",
        broker_license: "TREC Demo #654321-DEMO",
        facts_proof_json: [],
      },
    ],
  });

  it("renders custom-domain homepage with TREC notices and FactLot Record ID", async () => {
    const res = await app.request("https://bayouindustrial.example/");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("Bayou Industrial Partners"));
    assert.ok(html.includes("par_BDHND3J3CFSFE"));
    assert.ok(html.includes("Information About Brokerage Services"));
    assert.ok(res.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  });

  it("serves machine-readable facts.json and llms.txt for AI agents", async () => {
    const fRes = await app.request("https://bayouindustrial.example/properties/port-houston-logistics-100k/facts.json");
    assert.equal(fRes.status, 200);
    const fJson = (await fRes.json()) as { parcel_record_id: string; schema: string };
    assert.equal(fJson.schema, "factlot.listing_facts.v1");
    assert.equal(fJson.parcel_record_id, "par_BDHND3J3CFSFE");

    const llms = await app.request("https://bayouindustrial.example/llms.txt");
    assert.equal(llms.status, 200);
    assert.ok((await llms.text()).includes("port-houston-logistics-100k/facts.json"));
  });

  it("silently traps honeypot bot submissions on /inquire", async () => {
    const res = await app.request("https://bayouindustrial.example/inquire", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bot", website_hp: "http://spam.example" }),
    });
    assert.equal(res.status, 202);
  });
});

describe("Owner Asset OS Live CRE Backend Bridge", () => {
  const demoApp = createPlatformApp({ appPool: null, sitePool: null });
  const ownerApp = createPlatformApp({
    appPool: null,
    sitePool: null,
    testBypassAuth: {
      firebaseUid: "uid_owner_1",
      userId: "00000000-0000-4000-8000-000000000101",
      email: "elena@gulfcoastindustrial.example",
      orgId: DEMO_OWNER_ORG_ID,
      role: "owner",
    },
  });

  it("returns portfolio workspace with deterministic WALT, integer-cent rent roll, and rollover ladder", async () => {
    const res = await demoApp.request("http://localhost/api/v1/owner/workspace");
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      summary: { property_count: number; walt_area_years: number; walt_formula: string; collection_rate_pct: number };
      leases: unknown[];
      rollover: unknown[];
    };
    assert.equal(body.ok, true);
    assert.ok(body.summary.property_count >= 3);
    assert.ok(body.summary.walt_area_years > 0);
    assert.equal(body.summary.walt_formula, "calc.walt@1");
    assert.ok(body.leases.length >= 5);
    assert.ok(body.rollover.length >= 3);
  });

  it("runs deterministic CAM reconciliation via @factlot/calc", async () => {
    const res = await demoApp.request("http://localhost/api/v1/owner/cam/reconcile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ year: 2026, pro_rata_share: 0.34, actual_occupancy: 0.88, cap_rate: 0.05, estimates_paid: 92000 }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; formula: string; result: { tenant_charge: number; balance_due: number } };
    assert.equal(body.ok, true);
    assert.equal(body.formula, "calc.cam_reconciliation@2");
    assert.ok(typeof body.result.tenant_charge === "number");
  });

  it("blocks unauthenticated demo writes and allows authenticated Owner to certify rent roll & publish mandate", async () => {
    const demoBlocked = await demoApp.request("http://localhost/api/v1/owner/exchanges/certify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ property_id: "prop_portway", kind: "rent_roll", counterparty: "Senior Lender" }),
    });
    assert.equal(demoBlocked.status, 403);

    const cRes = await ownerApp.request("http://localhost/api/v1/owner/exchanges/certify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ property_id: "prop_portway", kind: "rent_roll", counterparty: "Senior Lender" }),
    });
    assert.equal(cRes.status, 201);
    const cBody = (await cRes.json()) as { ok: boolean; custody_package: { merkle_root: string; package_digest: string } };
    assert.equal(cBody.ok, true);
    assert.ok(cBody.custody_package.merkle_root.length > 20);

    const mRes = await ownerApp.request("http://localhost/api/v1/owner/mandates/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ property_id: "prop_energy", mandate_type: "Investment Disposition" }),
    });
    assert.equal(mRes.status, 201);
    const mBody = (await mRes.json()) as { ok: boolean; mandate: { parcel_record_id: string; noi_annual: number } };
    assert.equal(mBody.ok, true);
    assert.equal(mBody.mandate.parcel_record_id, "par_FJ8GKHHG6WZ2G");
    assert.ok(mBody.mandate.noi_annual > 0);
  });
});

describe("Broker Website CMS & Brokerage Admin Engine", () => {
  const brokerApp = createPlatformApp({
    appPool: null,
    sitePool: null,
    testBypassAuth: {
      firebaseUid: "uid_broker_1",
      userId: "00000000-0000-4000-8000-000000000102",
      email: "marcus@bayoucommercial.example",
      orgId: DEMO_BROKER_ORG_ID,
      role: "broker",
    },
  });

  it("adds a real estate agent, enforces written listing agreement gate on publish, and exposes only published items on public-site", async () => {
    // 1. Add licensed agent in Brokerage Admin
    const agRes = await brokerApp.request("http://localhost/api/v1/broker/workspace/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Devon Brooks",
        title: "Vice President",
        role: "sales_agent",
        specialty: "Katy Industrial",
        license_number: "TX #884411",
        split_pct: 75,
        annual_cap_dollars: 25000,
        show_on_website: true,
      }),
    });
    assert.equal(agRes.status, 201);
    const agBody = (await agRes.json()) as { ok: boolean; agent: { id: string; name: string } };
    assert.equal(agBody.ok, true);

    // 2. Add a draft property first (explicit sf + record_id required; zero invented defaults) -> should NOT appear on public-site yet
    const draftRes = await brokerApp.request("http://localhost/api/v1/broker/workspace/listings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Katy Cross-Dock Center",
        submarket: "Katy / West Houston",
        address: "24500 Kingsland Blvd · Katy, TX 77494",
        record_id: "par_JHSGX8E61WVTS",
        asset_class: "industrial",
        listing_type: "for_lease",
        price_main: "$11.25 / SF NNN",
        sf: "165,738 SF",
        agent_id: agBody.agent.id,
        status: "draft",
      }),
    });
    assert.equal(draftRes.status, 201);
    const draftBody = (await draftRes.json()) as { ok: boolean; listing: { id: string; status: string } };
    assert.equal(draftBody.listing.status, "draft");

    const pubBefore = (await (await brokerApp.request("http://localhost/api/v1/broker/public-site")).json()) as {
      listings: Array<{ id: string }>;
      agents: Array<{ name: string }>;
    };
    assert.ok(!pubBefore.listings.some((l) => l.id === draftBody.listing.id), "Draft listing must NOT leak to public site");
    assert.ok(pubBefore.agents.some((a) => a.name === "Devon Brooks"), "Public agent must appear on public site");

    // 3. Attempting to publish without signed listing agreement is gated (422), then succeeds with listing_agreement_signed: true
    const blockedPub = await brokerApp.request(`http://localhost/api/v1/broker/workspace/listings/${draftBody.listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "published" }),
    });
    assert.equal(blockedPub.status, 422);

    const pubToggle = await brokerApp.request(`http://localhost/api/v1/broker/workspace/listings/${draftBody.listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "published", listing_agreement_signed: true }),
    });
    assert.equal(pubToggle.status, 200);

    const pubAfter = (await (await brokerApp.request("http://localhost/api/v1/broker/public-site")).json()) as {
      listings: Array<{ id: string; agent_name: string }>;
    };
    const liveItem = pubAfter.listings.find((l) => l.id === draftBody.listing.id);
    assert.ok(liveItem, "Published listing must appear live on public site");
    assert.equal(liveItem.agent_name, "Devon Brooks");
  });
});
