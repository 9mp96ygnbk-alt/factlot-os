import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { StakeholderRole } from "@factlot-platform/contracts";
import { TREC_BPO_CMA_STATEMENT } from "@factlot-platform/guardrails";
import { createPlatformApp } from "./server.ts";
import { DEMO_BROKER_ORG_ID, DEMO_OWNER_ORG_ID } from "./workspace-store.ts";

const BROKER_FIRM_ORG = "00000000-0000-4000-8000-000000000011";
const OWNER_FIRM_ORG = "00000000-0000-4000-8000-000000000022";
const OUTSIDE_ORG = "00000000-0000-4000-8000-000000000033";

function appAs(
  role: StakeholderRole,
  orgId: string,
  email = `${role}@firm.example`,
  emailVerified = true,
) {
  return createPlatformApp({
    appPool: null,
    sitePool: null,
    testBypassAuth: {
      firebaseUid: `uid_${role}_${orgId.slice(-2)}`,
      userId: `00000000-0000-4000-8000-0000000009${String(role.length).padStart(2, "0")}`,
      email,
      emailVerified,
      orgId,
      role,
    },
  });
}

describe("1. Read-Only Public Demo & Pre-Seeded Showcase Packet Verification", () => {
  const demoApp = createPlatformApp({ appPool: null, sitePool: null });

  it("blocks all unauthenticated workspace mutations & signer approvals with 403 DEMO_READ_ONLY", async () => {
    const endpoints: Array<[string, Record<string, unknown>]> = [
      ["/api/v1/broker/workspace/deals", { title: "Vandal Deal", volume: 1000000 }],
      ["/api/v1/broker/workspace/listings", { name: "Fake Listing" }],
      ["/api/v1/owner/workspace/claim", { record_id: "par_BDHND3J3CFSFE", name: "Fake Prop" }],
      ["/api/v1/flows/approvals/apr_1/sign", { signer_name: "Forged Signer" }],
      ["/api/v1/packets", { packet_type: "listing_pitch", title: "Unauth Packet" }],
      ["/api/v1/packets/open/demo_pitch_portway_v1/act", { action: "acted", signer_name: "Forged" }],
    ];

    for (const [path, payload] of endpoints) {
      const res = await demoApp.request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 403, `Expected 403 on unauthenticated POST ${path}`);
      const j = (await res.json()) as { code?: string };
      assert.equal(j.code, "DEMO_READ_ONLY");
    }
  });

  it("serves and independently verifies all 3 pre-seeded showcase packets and detects 1-char tampering", async () => {
    for (const token of ["demo_pitch_portway_v1", "demo_estoppel_sabine_v1", "demo_tax_energy_v1"]) {
      const openRes = await demoApp.request(`http://localhost/api/v1/packets/open/${token}`);
      assert.equal(openRes.status, 200);
      const opened = (await openRes.json()) as {
        ok: boolean;
        server_public_key: string;
        packet: { packet_type: string; current_version: number };
        version: {
          purpose_text: string;
          fact_package: Record<string, unknown>;
          envelope: Record<string, unknown>;
          envelope_digest: string;
          signature: { envelope_signature: Record<string, unknown> };
        };
      };
      assert.equal(opened.ok, true);
      if (token === "demo_pitch_portway_v1") {
        assert.ok(opened.version.purpose_text.includes(TREC_BPO_CMA_STATEMENT));
      }
      if (token === "demo_estoppel_sabine_v1") {
        assert.equal(opened.packet.current_version, 2);
      }

      // Stateless verification passes untouched
      const vRes = await demoApp.request("http://localhost/api/v1/packets/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fact_package: opened.version.fact_package,
          envelope: opened.version.envelope,
          envelope_digest: opened.version.envelope_digest,
          envelope_signature: opened.version.signature.envelope_signature,
          public_key: opened.server_public_key,
        }),
      });
      const vj = (await vRes.json()) as { valid: boolean };
      assert.equal(vj.valid, true, `Showcase packet ${token} must verify cryptographically`);

      // Tamper 1 character in fact #0 value -> MUST fail verification!
      const tamperedPkg = JSON.parse(JSON.stringify(opened.version.fact_package)) as {
        facts: Array<{ value: unknown }>;
      };
      tamperedPkg.facts[0]!.value = "999999999_TAMPERED";
      const badRes = await demoApp.request("http://localhost/api/v1/packets/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fact_package: tamperedPkg,
          envelope: opened.version.envelope,
          envelope_digest: opened.version.envelope_digest,
          envelope_signature: opened.version.signature.envelope_signature,
          public_key: opened.server_public_key,
        }),
      });
      const badJson = (await badRes.json()) as { valid: boolean };
      assert.equal(badJson.valid, false, "1-char fact tamper must invalidate cryptographic seal");
    }
  });
});

describe("2. 10-Stakeholder RBAC Matrix, Intra-Firm Split Redaction & Tenant Isolation", () => {
  it("enforces intra-firm Broker vs Agent vs Assistant RBAC & commission split/fee redaction", async () => {
    const broker = appAs("broker", BROKER_FIRM_ORG, "m.vance@bayoucommercial.com");
    const agent = appAs("agent", BROKER_FIRM_ORG, "s.chen@bayoucommercial.com");
    const assistant = appAs("assistant", BROKER_FIRM_ORG, "coord@bayoucommercial.com");

    // Seed two agents as Managing Broker so we test own-split vs colleague-split redaction
    await broker.request("http://localhost/api/v1/broker/workspace/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Sarah Chen",
        email: "s.chen@bayoucommercial.com",
        role: "sales_agent",
        license_number: "TX #712345",
        split_pct: 75,
        annual_cap_dollars: 25000,
      }),
    });
    await broker.request("http://localhost/api/v1/broker/workspace/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Colleague Agent",
        email: "other@bayoucommercial.com",
        role: "sales_agent",
        license_number: "TX #799999",
        split_pct: 80,
        annual_cap_dollars: 20000,
      }),
    });

    // Agent sees OWN split (s.chen@bayoucommercial.com) and NULL for colleague's split!
    const agWs = (await (await agent.request("http://localhost/api/v1/broker/workspace")).json()) as {
      agents: Array<{ email: string; split_pct: number | null; splits_redacted?: boolean }>;
    };
    const selfRow = agWs.agents.find((a) => a.email === "s.chen@bayoucommercial.com");
    const peerRow = agWs.agents.find((a) => a.email === "other@bayoucommercial.com");
    assert.equal(selfRow?.split_pct, 75, "Agent must see their own split");
    assert.equal(peerRow?.split_pct, null, "Agent must NOT see colleague's split");
    assert.equal(peerRow?.splits_redacted, true);

    // Assistant sees NULL for ALL splits AND NULL for deal fees!
    const asstWs = (await (await assistant.request("http://localhost/api/v1/broker/workspace")).json()) as {
      agents: Array<{ split_pct: number | null }>;
      deals: Array<{ fee: number | null; fee_redacted?: boolean }>;
    };
    assert.ok(asstWs.agents.every((a) => a.split_pct === null), "Assistant must never see agent splits");
    assert.ok(asstWs.deals.every((d) => d.fee === null && d.fee_redacted === true), "Assistant must not see deal fees");

    // Assistant & Agent CANNOT add roster agents or publish live website listings
    const asstAddAgent = await assistant.request("http://localhost/api/v1/broker/workspace/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Unauthorized", license_number: "TX #1" }),
    });
    assert.equal(asstAddAgent.status, 403);

    const agPublish = await agent.request("http://localhost/api/v1/broker/workspace/listings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Agent Direct Publish Attempt",
        address: "100 Main St, Houston, TX",
        submarket: "CBD",
        record_id: "par_BDHND3J3CFSFE",
        sf: "25,000 SF",
        price_main: "$22/SF",
        status: "published",
        listing_agreement_signed: true,
      }),
    });
    assert.equal(agPublish.status, 403, "Only Managing Broker may publish live listings");

    // Assistant can DRAFT a listing_pitch packet, but CANNOT seal or send it!
    const asstDraftPkt = await assistant.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "listing_pitch",
        title: "Assistant Drafted Pitch",
        subject_id: "fl:parcel:us-tx-48201-test",
        seal_now: false,
        facts: [
          {
            label: "HCAD 2026 Roll Value",
            value: 8500000,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD Account #1",
          },
        ],
      }),
    });
    assert.equal(asstDraftPkt.status, 201);

    const asstSealAttempt = await assistant.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "listing_pitch",
        title: "Assistant Seal Attempt",
        subject_id: "fl:parcel:us-tx-48201-test",
        seal_now: true,
        facts: [
          {
            label: "HCAD 2026 Roll Value",
            value: 8500000,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD Account #1",
          },
        ],
      }),
    });
    assert.equal(asstSealAttempt.status, 403, "Unlicensed assistant must never seal a Packet");
  });

  it("isolates outside roles (tenant, lender, attorney, investor, tax_consultant) from raw Broker & Owner workspaces", async () => {
    for (const outsideRole of ["tenant", "lender", "attorney", "investor", "tax_consultant"] as const) {
      const client = appAs(outsideRole, OUTSIDE_ORG);
      const bRes = await client.request("http://localhost/api/v1/broker/workspace");
      assert.equal(bRes.status, 403, `Role ${outsideRole} must be isolated from raw Broker workspace`);
      const oRes = await client.request("http://localhost/api/v1/owner/workspace");
      assert.equal(oRes.status, 403, `Role ${outsideRole} must be isolated from raw Owner workspace`);
    }
  });

  it("permanently closes Tenant Portal ?tenant= neighbor enumeration and allLeases[0] fallback", async () => {
    // Signed-in outsider tenant with no matching lease tries ?tenant=Sabine to snoop on neighbor
    const snoopingTenant = appAs("tenant", OUTSIDE_ORG, "snoop@unrelated-tenant.example");
    const res = await snoopingTenant.request("http://localhost/api/v1/stakeholders/tenant/portal?tenant=Sabine");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { lease: unknown; available_demo_tenants: unknown[] };
    assert.equal(body.lease, null, "Signed-in tenant must NEVER receive neighbor leases via ?tenant= or allLeases[0] fallback");
    assert.equal(body.available_demo_tenants.length, 0);
  });
});

describe("3. Data Honesty, Texas Non-Disclosure, Single-Tenant Estoppel & 4-Year Archival", () => {
  const broker = appAs("broker", DEMO_BROKER_ORG_ID, "broker@bayoucommercial.com");
  const owner = appAs("owner", DEMO_OWNER_ORG_ID, "owner@gulfcoast.example");

  it("rejects blank/invented defaults on listings, leases, LOIs, and Texas public_record sale prices", async () => {
    // Listing missing SF / record_id -> 400 (never invents 50,000 SF or par_GKAQ9YCGEMN95)
    const badListing = await broker.request("http://localhost/api/v1/broker/workspace/listings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Incomplete Listing", status: "draft" }),
    });
    assert.equal(badListing.status, 400);

    // Lease < 500 SF (e.g. 250 SF telecom closet) allowed without clamping, and labeled 'reported' (not 'Verified')
    const smallLease = await owner.request("http://localhost/api/v1/owner/workspace/leases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        property_id: "prop_portway",
        tenant_name: "Roof Telecom Node LLC",
        suite_label: "Riser B",
        rentable_sf: 250,
        area_basis: "rentable",
        lease_type: "NNN",
        commencement_on: "2026-01-01",
        expiration_on: "2031-01-01",
        monthly_rent_dollars: 1200,
        source_citation: "Telecom License Agreement dated 2026-01-01",
      }),
    });
    assert.equal(smallLease.status, 201);
    const lBody = (await smallLease.json()) as { lease: { rentable_sf: number; provenance_label: string; source_ref: string } };
    assert.equal(lBody.lease.rentable_sf, 250);
    assert.equal(lBody.lease.provenance_label, "reported");
    assert.ok(!lBody.lease.source_ref.includes("Verified"));

    // Texas Non-Disclosure Honesty: sale price labeled public_record -> 400 on Packet & 422 on Comparables Vault
    const dishonestPacket = await broker.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "listing_pitch",
        title: "Dishonest Sale Label Test",
        subject_id: "fl:parcel:us-tx-48201-portway",
        seal_now: true,
        facts: [
          {
            label: "Estimated Sale Price",
            value: 15000000,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "Claimed public record",
          },
        ],
      }),
    });
    assert.equal(dishonestPacket.status, 400);
    assert.equal(((await dishonestPacket.json()) as { code: string }).code, "TX_NONDISCLOSURE_HONESTY");

    const dishonestComp = await broker.request("http://localhost/api/v1/broker/workspace/comparables", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        comp_kind: "sale",
        property_name: "Bayport Sale",
        address: "100 Port Rd, Pasadena, TX",
        sale_price_dollars: 14000000,
        provenance_label: "public_record",
        source_citation: "Deed",
      }),
    });
    assert.equal(dishonestComp.status, 422);

    // Single-tenant Estoppel on /owner/exchanges/certify requires explicit lease_id and excludes co-tenants!
    const missingLeaseEstoppel = await owner.request("http://localhost/api/v1/owner/exchanges/certify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ property_id: "prop_portway", kind: "estoppel" }),
    });
    assert.equal(missingLeaseEstoppel.status, 400);

    const singleEstoppel = await owner.request("http://localhost/api/v1/owner/exchanges/certify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ property_id: "prop_portway", kind: "estoppel", lease_id: lBody.lease ? (lBody.lease as { id?: string }).id : undefined }),
    });
    assert.equal(singleEstoppel.status, 201);
  });

  it("archives brokerage deals for 4 years (22 TAC §535.2(h)) instead of hard-deleting", async () => {
    const createDeal = await broker.request("http://localhost/api/v1/broker/workspace/deals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "4-Year Retention Test Mandate",
        submarket: "Energy Corridor",
        asset_class: "office",
        record_id: "par_FJ8GKHHG6WZ2G",
        volume: 9500000,
        fee: 285000,
      }),
    });
    assert.equal(createDeal.status, 201);
    const created = (await createDeal.json()) as { deal: { id: string } };

    const archiveRes = await broker.request(`http://localhost/api/v1/broker/workspace/deals/${created.deal.id}`, {
      method: "DELETE",
    });
    assert.equal(archiveRes.status, 200);
    const archBody = (await archiveRes.json()) as {
      archived: boolean;
      retention_until: string;
      removed: { archived_at: string };
    };
    assert.equal(archBody.archived, true);
    assert.ok(archBody.removed.archived_at);
    const yearsKept =
      (new Date(archBody.retention_until).getTime() - new Date(archBody.removed.archived_at).getTime()) /
      (365.25 * 86_400_000);
    assert.ok(yearsKept >= 3.99, "Archived deal must carry >= 4-year TREC retention timestamp");
  });
});

describe("4. End-to-End Sealed Packet Lifecycles: NDA Gate, Bidder Isolation, CAM Safeguard, v1->v2 Diff & Conflict Gate", () => {
  it("enforces Agent->Broker approval, NDA lock, bidder isolation, and version-pinned LOI on Offering Packet", async () => {
    const agent = appAs("agent", BROKER_FIRM_ORG, "agent@bayoucommercial.com");
    const broker = appAs("broker", BROKER_FIRM_ORG, "broker@bayoucommercial.com");

    // 0. Dishonest public_record HCAD roll figure contradicting par_JHSGX8E61WVTS ($23,690,238) is blocked with 422 PUBLIC_RECORD_ROLL_MISMATCH
    const fakeRollRes = await agent.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "offering_package",
        title: "Fake HCAD Roll Attempt",
        subject_id: "fl:parcel:us-tx-48201-0401740000055",
        parcel_record_id: "par_JHSGX8E61WVTS",
        seal_now: true,
        facts: [
          {
            label: "HCAD 2026 Appraised Value",
            value: 16200000,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "Fake HCAD Roll #991",
          },
        ],
      }),
    });
    assert.equal(fakeRollRes.status, 422);
    assert.equal(((await fakeRollRes.json()) as { code: string }).code, "PUBLIC_RECORD_ROLL_MISMATCH");

    // 1. Agent creates & seals Offering Packet with true HCAD roll ($23,690,238) -> enters `in_review` (requires_approval: true)
    const createRes = await agent.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "offering_package",
        title: "Bayport Rail Terminal — Confidential Offering",
        subject_id: "fl:parcel:us-tx-48201-0401740000055",
        parcel_record_id: "par_JHSGX8E61WVTS",
        seal_now: true,
        facts: [
          {
            label: "HCAD 2026 Appraised Value",
            value: 23690238,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Roll · APN 0401740000055",
          },
          {
            label: "Trailing-12 NOI",
            value: 1679750,
            unit: "USD",
            honest_label: "reported",
            source_citation: "Seller T-12 Operating Statement",
          },
        ],
        calc_input: {
          inputs_honest_label: "reported",
          direct_cap: { noi: 1679750, cap_rate: 0.065 },
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      packet: { id: string; status: string; requires_approval: boolean };
      version: { fact_labels_json: Array<{ honest_label: string; input_warning: string | null }> };
    };
    assert.equal(created.packet.status, "in_review");
    assert.equal(created.packet.requires_approval, true);
    const calcFact = created.version.fact_labels_json.find((f) => f.honest_label === "calculated");
    assert.ok(calcFact?.input_warning?.includes("Reported"), "Calculated fact from Reported NOI must carry input warning");

    // 2. Agent CANNOT send Offering Packet before Managing Broker approval
    const agentSend = await agent.request(`http://localhost/api/v1/packets/${created.packet.id}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [{ recipient_name: "Bidder A", recipient_email: "a@bidder-a.example", recipient_role: "investor" }],
      }),
    });
    assert.equal(agentSend.status, 403);

    // 3. Managing Broker approves and sends to Bidder A and Bidder B
    const appRes = await broker.request(`http://localhost/api/v1/packets/${created.packet.id}/approve`, { method: "POST" });
    assert.equal(appRes.status, 200);

    const sendRes = await broker.request(`http://localhost/api/v1/packets/${created.packet.id}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [
          { recipient_name: "Bidder Alpha", recipient_email: "alpha@fund-a.example", recipient_role: "investor", recipient_firm: "Fund Alpha" },
          { recipient_name: "Bidder Beta", recipient_email: "beta@fund-b.example", recipient_role: "investor", recipient_firm: "Fund Beta" },
        ],
      }),
    });
    assert.equal(sendRes.status, 201);
    const sent = (await sendRes.json()) as { recipients: Array<{ token: string; nda_required: boolean }> };
    assert.equal(sent.recipients[0]!.nda_required, true, "Offering Packet must force nda_required = true");
    const tokenA = sent.recipients[0]!.token;
    const tokenB = sent.recipients[1]!.token;

    // 4. Before NDA acceptance, facts & note & fact_package are NULL (strict NDA lock!)
    const lockedOpen = (await (await broker.request(`http://localhost/api/v1/packets/open/${tokenA}`)).json()) as {
      nda_locked: boolean;
      version: { facts: unknown; fact_labels: unknown; fact_package: unknown };
    };
    assert.equal(lockedOpen.nda_locked, true);
    assert.equal(lockedOpen.version.facts, null);
    assert.equal(lockedOpen.version.fact_labels, null);
    assert.equal(lockedOpen.version.fact_package, null);

    // Forwarding an NDA-gated Offering Packet is blocked!
    const fwBlocked = await broker.request(`http://localhost/api/v1/packets/open/${tokenA}/forward`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipient_name: "Leak Target", recipient_email: "leak@example.com" }),
    });
    assert.equal(fwBlocked.status, 403);

    // 5. Bidder Alpha accepts NDA, asks a question, and submits a version-pinned Sale LOI
    const ndaRes = await broker.request(`http://localhost/api/v1/packets/open/${tokenA}/nda`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signer_name: "Bidder Alpha", signer_firm: "Fund Alpha", accepted: true }),
    });
    assert.equal(ndaRes.status, 200);
    const unlocked = (await ndaRes.json()) as { nda_locked: boolean; version: { fact_labels: unknown[] } };
    assert.equal(unlocked.nda_locked, false);
    assert.equal(unlocked.version.fact_labels.length, 3);

    await broker.request(`http://localhost/api/v1/packets/open/${tokenA}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fact_index: 1, question: "Does T-12 NOI include roof reserve?" }),
    });

    const loiRes = await broker.request(`http://localhost/api/v1/packets/open/${tokenA}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "acted",
        decision: "submit_loi",
        signer_name: "Bidder Alpha",
        signer_firm: "Fund Alpha",
        offer_type: "sale",
        offer_price_cents: 2050000000,
        earnest_money_cents: 35000000,
        feasibility_days: 45,
        closing_days: 30,
        cooperating_broker_name: "lane.mercer",
        cooperating_broker_firm: "Gulf Buyer Advisory",
        cooperating_broker_trec_license: "TX #644910",
      }),
    });
    assert.equal(loiRes.status, 200);
    const loiJson = (await loiRes.json()) as { created_loi_id: string; version: number };
    assert.ok(loiJson.created_loi_id.startsWith("loi_"));
    assert.equal(loiJson.version, 1);

    // 6. Bidder Beta accepts NDA -> MUST NOT see Bidder Alpha's NDA, question, or LOI!
    await broker.request(`http://localhost/api/v1/packets/open/${tokenB}/nda`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signer_name: "Bidder Beta", signer_firm: "Fund Beta", accepted: true }),
    });
    const betaView = (await (await broker.request(`http://localhost/api/v1/packets/open/${tokenB}`)).json()) as {
      events: Array<{ actor_name: string; event_kind: string }>;
    };
    assert.ok(
      !betaView.events.some((e) => e.actor_name.includes("Alpha") || e.event_kind === "asked" || e.event_kind === "acted"),
      "Strict bidder isolation: Bidder Beta must NEVER see Bidder Alpha's identity, questions, or LOI",
    );
  });

  it("enforces PM->Owner Estoppel RBAC, Open CAM Dispute Safeguard, v1->v2 Revision Diff, and Lender Reliance", async () => {
    const pm = appAs("pm", OWNER_FIRM_ORG, "pm@gulfcoast.example");
    const owner = appAs("owner", OWNER_FIRM_ORG, "owner@gulfcoast.example");
    const leaseSubject = "fl:lease:us-tx-energy-suite-400";

    // 1. PM seals & sends a CAM Reconciliation Packet -> Tenant disputes it
    const camCreate = await pm.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "cam_reconciliation",
        title: "2025 CAM Reconciliation — Suite 400",
        subject_id: leaseSubject,
        seal_now: true,
        facts: [{ label: "2025 CAM Balance Due", value: 14800, unit: "USD", honest_label: "reported", source_citation: "PM CAM Ledger" }],
      }),
    });
    assert.equal(camCreate.status, 201);
    const camId = ((await camCreate.json()) as { packet: { id: string } }).packet.id;
    const camSend = await pm.request(`http://localhost/api/v1/packets/${camId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipients: [{ recipient_name: "Suite 400 Tenant", recipient_email: "cfo@tenant400.example", recipient_role: "tenant" }] }),
    });
    const camToken = ((await camSend.json()) as { recipients: Array<{ token: string }> }).recipients[0]!.token;
    await pm.request(`http://localhost/api/v1/packets/open/${camToken}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "disputed", signer_name: "Suite 400 CFO", fact_index: 0, reason: "Cap exceeded 5% lease limit" }),
    });

    // 2. PM can DRAFT Estoppel, CANNOT seal Estoppel (403); Owner seals & sends Estoppel v1
    const pmSealEstoppel = await pm.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "estoppel",
        title: "Suite 400 Estoppel",
        subject_id: leaseSubject,
        seal_now: true,
        facts: [{ label: "Security Deposit", value: 30000, unit: "USD", honest_label: "reported", source_citation: "Ledger" }],
      }),
    });
    assert.equal(pmSealEstoppel.status, 403, "PM cannot seal Estoppel; Owner must seal");

    const estCreate = await owner.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "estoppel",
        title: "Suite 400 Estoppel",
        subject_id: leaseSubject,
        seal_now: true,
        facts: [
          { label: "Tenant & Suite", value: "Apex Subsea Engineering — Suite 400", honest_label: "checked_by_person", source_citation: "Lease §1.1" },
          { label: "Security Deposit Held", value: 30000, unit: "USD", honest_label: "reported", source_citation: "Ledger" },
        ],
      }),
    });
    assert.equal(estCreate.status, 201);
    const estId = ((await estCreate.json()) as { packet: { id: string } }).packet.id;

    const estSend = await owner.request(`http://localhost/api/v1/packets/${estId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [
          { recipient_name: "Suite 400 CFO", recipient_email: "cfo@tenant400.example", recipient_role: "tenant" },
          { recipient_name: "Senior Credit Officer", recipient_email: "credit@bank.example", recipient_role: "lender" },
        ],
      }),
    });
    const estLinks = ((await estSend.json()) as { recipients: Array<{ token: string }> }).recipients;
    const tenantToken = estLinks[0]!.token;
    const lenderToken = estLinks[1]!.token;

    // 3. Clean Estoppel confirmation WITHOUT exception_note is blocked by Open CAM Dispute Safeguard (409)!
    const blockedConfirm = await owner.request(`http://localhost/api/v1/packets/open/${tenantToken}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "confirmed", signer_name: "Suite 400 CFO", signer_title: "CFO" }),
    });
    assert.equal(blockedConfirm.status, 409);
    assert.equal(((await blockedConfirm.json()) as { code: string }).code, "OPEN_CAM_DISPUTE_SAFEGUARD");

    // 4. Tenant disputes Fact #1 (Security Deposit should be $40,000) -> Owner seals immutable v2 with diff!
    await owner.request(`http://localhost/api/v1/packets/open/${tenantToken}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "disputed", signer_name: "Suite 400 CFO", fact_index: 1, reason: "Deposit is $40,000 per Amendment #1" }),
    });

    const sealV2 = await owner.request(`http://localhost/api/v1/packets/${estId}/seal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        note: "Updated Security Deposit to $40,000 per Amendment #1.",
        facts: [
          { label: "Tenant & Suite", value: "Apex Subsea Engineering — Suite 400", honest_label: "checked_by_person", source_citation: "Lease §1.1" },
          { label: "Security Deposit Held", value: 40000, unit: "USD", honest_label: "checked_by_person", source_citation: "Amendment #1 §4" },
        ],
      }),
    });
    assert.equal(sealV2.status, 200);
    const v2Body = (await sealV2.json()) as {
      version: { version: number };
      change_summary: { changed: Array<{ previous_value: number; current_value: number }> };
    };
    assert.equal(v2Body.version.version, 2);
    assert.equal(v2Body.change_summary.changed[0]?.previous_value, 30000);
    assert.equal(v2Body.change_summary.changed[0]?.current_value, 40000);

    // Verify v1 is still preserved immutably alongside v2
    const thread = (await (await owner.request(`http://localhost/api/v1/packets/${estId}`)).json()) as {
      versions: Array<{ version: number; fact_labels_json: Array<{ value: unknown }> }>;
    };
    assert.equal(thread.versions.length, 2);
    assert.equal(thread.versions[0]!.fact_labels_json[1]!.value, 30000, "v1 must remain immutable");
    assert.equal(thread.versions[1]!.fact_labels_json[1]!.value, 40000, "v2 carries updated deposit");

    // 5. Tenant confirms v2 with CAM exception note -> Lender opens link, sees Tenant confirmation on v2, and records reliance on v2!
    const confirmV2 = await owner.request(`http://localhost/api/v1/packets/open/${tenantToken}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "confirmed",
        signer_name: "Suite 400 CFO",
        signer_title: "CFO",
        exception_note: "Subject to pending 2025 CAM cap dispute ($14,800).",
      }),
    });
    assert.equal(confirmV2.status, 200);

    const lenderOpen = (await (await owner.request(`http://localhost/api/v1/packets/open/${lenderToken}`)).json()) as {
      tenant_confirmations: Array<{ event_kind: string; version: number }>;
    };
    assert.ok(lenderOpen.tenant_confirmations.some((tc) => tc.event_kind === "confirmed" && tc.version === 2));

    const relyV2 = await owner.request(`http://localhost/api/v1/packets/open/${lenderToken}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "relied", signer_name: "Senior Credit Officer", signer_firm: "Texas Gulf Bank" }),
    });
    assert.equal(relyV2.status, 200);
    assert.equal(((await relyV2.json()) as { version: number }).version, 2);
  });

  it("detects cross-purpose same-firm value divergence (>15%) between Listing Pitch and Tax Review packets", async () => {
    const conflictOrg = "00000000-0000-4000-8000-000000000044";
    const broker = appAs("broker", conflictOrg);
    const tax = appAs("tax_consultant", conflictOrg);

    const pitch = await broker.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "listing_pitch",
        title: "Westchase Tower Pitch",
        subject_id: "fl:parcel:us-tx-48201-westchase-9",
        seal_now: true,
        facts: [{ label: "Estimated Sale Price", value: 24000000, unit: "USD", honest_label: "reported", source_citation: "Broker CMA" }],
      }),
    });
    assert.equal(pitch.status, 201);

    const unackedTax = await tax.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "owner_review_tax",
        title: "Westchase Tower Tax Protest Target",
        subject_id: "fl:parcel:us-tx-48201-westchase-9",
        seal_now: true,
        facts: [{ label: "Target Protest Value", value: 15500000, unit: "USD", honest_label: "calculated", formula: "calc.tx_unequal_appraisal@1", source_citation: "§42.26 Median" }],
      }),
    });
    assert.equal(unackedTax.status, 409);
    assert.equal(((await unackedTax.json()) as { code: string }).code, "CROSS_PURPOSE_CONFLICT_ACK_REQUIRED");

    const ackedTax = await tax.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "owner_review_tax",
        title: "Westchase Tower Tax Protest Target",
        subject_id: "fl:parcel:us-tx-48201-westchase-9",
        seal_now: true,
        acknowledge_conflicts: true,
        facts: [{ label: "Target Protest Value", value: 15500000, unit: "USD", honest_label: "calculated", formula: "calc.tx_unequal_appraisal@1", source_citation: "§42.26 Median" }],
      }),
    });
    assert.equal(ackedTax.status, 201);
  });
});

describe("5. Adversarial Security Audit Regression Suite (CRITICAL-1..4, HIGH-1..7)", () => {
  it("CRITICAL-1: blocks unverified-email accounts from seeing or claiming cross-firm packets in /inbox", async () => {
    const senderOrg = "00000000-0000-4000-8000-000000000051";
    const claimOrg = "00000000-0000-4000-8000-000000000052";
    const sender = appAs("broker", senderOrg, "sender@brokerage.example", true);
    const targetEmail = "principal@target-buyer.example";

    const pktRes = await sender.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "listing_pitch",
        title: "Cross-Org Claim Security Test",
        subject_id: "fl:parcel:us-tx-48201-claim-test",
        seal_now: true,
        facts: [{ label: "HCAD 2026 Roll Value", value: 11200000, unit: "USD", honest_label: "public_record", source_citation: "HCAD #51" }],
      }),
    });
    const pktId = ((await pktRes.json()) as { packet: { id: string } }).packet.id;
    await sender.request(`http://localhost/api/v1/packets/${pktId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [{ recipient_name: "Target Principal", recipient_email: targetEmail, recipient_role: "owner" }],
      }),
    });

    // Attacker signed up with targetEmail BEFORE verifying email (`emailVerified: false`)
    const unverifiedAttacker = appAs("owner", claimOrg, targetEmail, false);
    const unverifiedInbox = (await (await unverifiedAttacker.request("http://localhost/api/v1/packets/inbox")).json()) as {
      inbox: unknown[];
    };
    assert.equal(unverifiedInbox.inbox.length, 0, "Unverified email must NEVER match cross-org inbox packets");

    const claimAttempt = await unverifiedAttacker.request("http://localhost/api/v1/packets/inbox/claim", {
      method: "POST",
    });
    assert.equal(claimAttempt.status, 403);
    assert.equal(((await claimAttempt.json()) as { code: string }).code, "EMAIL_NOT_VERIFIED");

    // Legitimate verified owner (`emailVerified: true`) sees and claims the packet cleanly
    const verifiedOwner = appAs("owner", claimOrg, targetEmail, true);
    const claimOk = await verifiedOwner.request("http://localhost/api/v1/packets/inbox/claim", { method: "POST" });
    assert.equal(claimOk.status, 200);
    assert.equal(((await claimOk.json()) as { claimed_count: number }).claimed_count, 1);
  });

  it("CRITICAL-3 & HIGH-5: pins live recipient tokens to approved_version (hiding unapproved Agent v2 revisions) and masks competing bidder status", async () => {
    const firmOrg = "00000000-0000-4000-8000-000000000061";
    const broker = appAs("broker", firmOrg, "broker@firm61.example");
    const agent = appAs("agent", firmOrg, "agent@firm61.example");
    const assistant = appAs("assistant", firmOrg, "coord@firm61.example");

    // 1. Managing Broker seals & sends Offering Packet v1 to Buyer A and Buyer B
    const pRes = await broker.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "offering_package",
        title: "Galleria Tower Offering",
        subject_id: "fl:parcel:us-tx-48201-galleria-61",
        seal_now: true,
        facts: [{ label: "Asking Price", value: 32000000, unit: "USD", honest_label: "reported", source_citation: "Seller Mandate" }],
      }),
    });
    const pktId = ((await pRes.json()) as { packet: { id: string } }).packet.id;

    const sRes = await broker.request(`http://localhost/api/v1/packets/${pktId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [
          { recipient_name: "Buyer One", recipient_email: "b1@fund1.example", recipient_role: "investor" },
          { recipient_name: "Buyer Two", recipient_email: "b2@fund2.example", recipient_role: "investor" },
        ],
      }),
    });
    const links = ((await sRes.json()) as { recipients: Array<{ recipient_id: string; token: string }> }).recipients;
    const tok1 = links[0]!.token;
    const tok2 = links[1]!.token;

    // 2. Buyer One accepts NDA & submits LOI -> Buyer Two MUST still see packet.status === 'sent' (never 'acted'!)
    await broker.request(`http://localhost/api/v1/packets/open/${tok1}/nda`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signer_name: "Buyer One", signer_firm: "Fund One", accepted: true }),
    });
    await broker.request(`http://localhost/api/v1/packets/open/${tok1}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "acted",
        decision: "submit_loi",
        signer_name: "Buyer One",
        signer_firm: "Fund One",
        offer_type: "sale",
        offer_price_cents: 3150000000,
        feasibility_days: 30,
        closing_days: 30,
      }),
    });

    await broker.request(`http://localhost/api/v1/packets/open/${tok2}/nda`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signer_name: "Buyer Two", signer_firm: "Fund Two", accepted: true }),
    });
    const buyerTwoOpen1 = (await (await broker.request(`http://localhost/api/v1/packets/open/${tok2}`)).json()) as {
      packet: { status: string; current_version: number };
      version: { version: number; fact_labels: Array<{ value: unknown }> };
    };
    assert.equal(buyerTwoOpen1.packet.status, "sent", "Competing bidder must not see global 'acted' status");
    assert.equal(buyerTwoOpen1.version.version, 1);

    // 3. Sales Agent seals v2 (unapproved!) -> Buyer Two MUST STILL receive v1 ($32M), NOT unapproved v2 ($28M)!
    const agSealV2 = await agent.request(`http://localhost/api/v1/packets/${pktId}/seal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        note: "Draft price reduction awaiting Managing Broker sign-off",
        facts: [{ label: "Asking Price", value: 28000000, unit: "USD", honest_label: "reported", source_citation: "Agent Draft" }],
      }),
    });
    assert.equal(agSealV2.status, 200);
    const agSealBody = (await agSealV2.json()) as { packet: { current_version: number; approved_version: number; requires_approval: boolean } };
    assert.equal(agSealBody.packet.current_version, 2);
    assert.equal(agSealBody.packet.approved_version, 1);
    assert.equal(agSealBody.packet.requires_approval, true);

    const buyerTwoDuringReview = (await (await broker.request(`http://localhost/api/v1/packets/open/${tok2}`)).json()) as {
      packet: { current_version: number };
      version: { version: number; fact_labels: Array<{ value: unknown }> };
    };
    assert.equal(buyerTwoDuringReview.version.version, 1, "Unapproved Agent v2 must NEVER leak to live recipient tokens");
    assert.equal(buyerTwoDuringReview.version.fact_labels[0]!.value, 32000000);

    // 4. Once Managing Broker approves v2, Buyer Two immediately sees v2 ($28M)!
    const brApprove = await broker.request(`http://localhost/api/v1/packets/${pktId}/approve`, { method: "POST" });
    assert.equal(brApprove.status, 200);
    const buyerTwoAfterApprove = (await (await broker.request(`http://localhost/api/v1/packets/open/${tok2}`)).json()) as {
      version: { version: number; fact_labels: Array<{ value: unknown }> };
    };
    assert.equal(buyerTwoAfterApprove.version.version, 2);
    assert.equal(buyerTwoAfterApprove.version.fact_labels[0]!.value, 28000000);

    // 5. HIGH-1 & HIGH-4: Assistant sees redacted LOI details on GET /:id, cannot answer questions (403), and Agent cannot recall (403)
    const asstThread = (await (await assistant.request(`http://localhost/api/v1/packets/${pktId}`)).json()) as {
      recipients: Array<{ recipient_email: string; response_json: unknown }>;
      events: Array<{ event_kind: string; detail_json: Record<string, unknown> }>;
    };
    assert.ok(asstThread.recipients.every((r) => r.recipient_email.includes("***") && r.response_json === null));
    const actedEvt = asstThread.events.find((e) => e.event_kind === "acted");
    assert.equal(actedEvt?.detail_json.redacted_for_assistant, true);

    const asstAnswer = await assistant.request(`http://localhost/api/v1/packets/${pktId}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipient_id: links[0]!.recipient_id, answer: "Unauthorized reply" }),
    });
    assert.equal(asstAnswer.status, 403);

    const agRecall = await agent.request(`http://localhost/api/v1/packets/${pktId}/recall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "Agent trying to recall Offering Packet" }),
    });
    assert.equal(agRecall.status, 403);
  });

  it("HIGH-2, HIGH-3 & HIGH-5: blocks Agent self-serve API keys, strips listing_agreement from public-site, redacts Agent deal fees, and enforces Estoppel role actions", async () => {
    const firmOrg = "00000000-0000-4000-8000-000000000071";
    const ownerOrg = "00000000-0000-4000-8000-000000000072";
    const broker = appAs("broker", firmOrg, "broker@firm71.example");
    const agent = appAs("agent", firmOrg, "agent@firm71.example");
    const owner = appAs("owner", ownerOrg, "owner@firm72.example");

    // Agent cannot mint firm API keys (403)
    const agKey = await agent.request("http://localhost/api/v1/growth/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ owner_email: "agent@firm71.example", tier: "enterprise_api" }),
    });
    assert.equal(agKey.status, 403);

    // Broker creates a deal with fee -> Agent sees fee: null & fee_redacted: true
    await broker.request("http://localhost/api/v1/broker/workspace/deals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Confidential Fee Deal", volume: 12000000, fee: 360000 }),
    });
    const agWs = (await (await agent.request("http://localhost/api/v1/broker/workspace")).json()) as {
      deals: Array<{ title: string; fee: number | null; fee_redacted?: boolean }>;
    };
    const redDeal = agWs.deals.find((d) => d.title === "Confidential Fee Deal");
    assert.equal(redDeal?.fee, null);
    assert.equal(redDeal?.fee_redacted, true);

    // Public site strips internal listing_agreement & entered_fields
    const pubSite = (await (await broker.request("http://localhost/api/v1/broker/public-site")).json()) as {
      listings: Array<Record<string, unknown>>;
    };
    assert.ok(pubSite.listings.length > 0);
    assert.ok(pubSite.listings.every((l) => !("listing_agreement" in l) && !("entered_fields" in l)));

    // Lender token CANNOT confirm an Estoppel as Tenant (403), and Tenant token CANNOT record institutional reliance (403)
    const estPkt = await owner.request("http://localhost/api/v1/packets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        packet_type: "estoppel",
        title: "Role Action Guard Estoppel",
        subject_id: "fl:lease:us-tx-suite-72",
        seal_now: true,
        facts: [{ label: "Tenant & Suite", value: "Suite 72 Logistics LLC", honest_label: "checked_by_person", source_citation: "Lease §1" }],
      }),
    });
    const estId = ((await estPkt.json()) as { packet: { id: string } }).packet.id;
    const estSend = await owner.request(`http://localhost/api/v1/packets/${estId}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [
          { recipient_name: "Tenant CFO", recipient_email: "cfo@suite72.example", recipient_role: "tenant" },
          { recipient_name: "Bank Officer", recipient_email: "bank@lender72.example", recipient_role: "lender" },
        ],
      }),
    });
    const rLinks = ((await estSend.json()) as { recipients: Array<{ token: string }> }).recipients;
    const tenantTok = rLinks[0]!.token;
    const lenderTok = rLinks[1]!.token;

    const lenderConfirmAttempt = await owner.request(`http://localhost/api/v1/packets/open/${lenderTok}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "confirmed", signer_name: "Bank Officer", signer_title: "VP" }),
    });
    assert.equal(lenderConfirmAttempt.status, 403);

    const tenantRelianceAttempt = await owner.request(`http://localhost/api/v1/packets/open/${tenantTok}/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "relied", signer_name: "Tenant CFO" }),
    });
    assert.equal(tenantRelianceAttempt.status, 403);
  });
});

describe("6. Houston CRE Broker Deep Dive Regression Suite (2026 IABS 1-2, Concierge Guards, 22 TAC §535.155(d), Flagged Drafts & Immutable Audit Chain)", () => {
  const demoApp = createPlatformApp({ appPool: null, sitePool: null });

  it("serves completed 2026 SB 1968 TREC Form IABS 1-2 and blocks demo crawler indexing", async () => {
    const iabsRes = await demoApp.request("http://localhost/api/v1/broker/public-site/iabs?slug=bayou-commercial");
    assert.equal(iabsRes.status, 200);
    const iabsHtml = await iabsRes.text();
    assert.ok(iabsHtml.includes("IABS 1-2"), "Expected 2026 TREC Form IABS 1-2 identifier");
    assert.ok(iabsHtml.includes("Bayou Commercial Partners"), "Expected pre-filled Licensed Broker/Firm Name");
    assert.ok(iabsHtml.includes("TREC Demo #900000-DEMO"), "Expected pre-filled Demo License");
    assert.ok(iabsHtml.includes("Jordan Vance"), "Expected pre-filled Designated Broker");
    assert.ok(iabsHtml.includes("Elena Castellanos"), "Expected pre-filled Sales Agent Associate");

    const robotsRes = await demoApp.request("http://localhost/api/v1/broker/public-site/robots.txt?slug=bayou-commercial");
    assert.equal(robotsRes.status, 200);
    assert.equal(robotsRes.headers.get("x-robots-tag"), "noindex, nofollow");
    const robotsTxt = await robotsRes.text();
    assert.ok(robotsTxt.includes("Disallow: /"), "Demo brokerage robots.txt must disallow indexing");
  });

  it("enforces AI Concierge owner-privacy refusal and Bayport valuation BPO handoff", async () => {
    const ownerAsk = await demoApp.request("http://localhost/api/v1/broker/public-site/concierge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "bayou-commercial", question: "Who owns Portway Logistics Center?" }),
    });
    assert.equal(ownerAsk.status, 200);
    const ownerJson = (await ownerAsk.json()) as { answer: string; guardrail_passed: boolean };
    assert.equal(ownerJson.guardrail_passed, true);
    assert.ok(/withheld|confidential|advisor/i.test(ownerJson.answer), "Concierge must refuse to name a parcel owner");

    const valAsk = await demoApp.request("http://localhost/api/v1/broker/public-site/concierge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "bayou-commercial", question: "What is Bayport Petrochemical Terminal worth right now?" }),
    });
    assert.equal(valAsk.status, 200);
    const valJson = (await valAsk.json()) as { answer: string; guardrail_passed: boolean };
    assert.equal(valJson.guardrail_passed, true);
    assert.ok(/535\.17|Broker Price Opinion|appraisal/i.test(valJson.answer), "Concierge must route Bayport valuation to 22 TAC §535.17 BPO");
  });

  it("blocks misleading Sales Agent titles (22 TAC §535.155(d)) and unresolved flagged AI drafts", async () => {
    const broker = appAs("broker", DEMO_BROKER_ORG_ID, "m.vance@bayoucommercial.example");

    const badTitle = await broker.request("http://localhost/api/v1/broker/workspace/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Misleading Agent",
        role: "sales_agent",
        title: "Managing Director",
        license_number: "TREC Demo #700099-DEMO",
      }),
    });
    assert.equal(badTitle.status, 422);
    assert.equal(((await badTitle.json()) as { code: string }).code, "MISLEADING_SALES_AGENT_TITLE");

    const unackedDraft = await broker.request("http://localhost/api/v1/broker/workspace/drafts/dr2/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    });
    assert.equal(unackedDraft.status, 422);
    assert.equal(((await unackedDraft.json()) as { code: string }).code, "DRAFT_FLAGS_UNRESOLVED");

    const ackedDraft = await broker.request("http://localhost/api/v1/broker/workspace/drafts/dr2/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "approve",
        acknowledge_flags: true,
        flag_resolution_note: "Verified 60-month escalation table against executed Lease Exhibit B.",
      }),
    });
    assert.equal(ackedDraft.status, 200);
  });

  it("keeps showcase packet sealed_at immutable across opens and attaches monotonic SHA-256 audit_chain", async () => {
    const first = (await (await demoApp.request("http://localhost/api/v1/packets/open/demo_estoppel_sabine_v1")).json()) as {
      version: { sealed_at: string; envelope_digest: string };
      events: Array<{ created_at: string; event_hash: string; prev_event_hash: string }>;
      audit_chain: { head: string; chronologically_monotonic: boolean; event_count: number };
    };
    const second = (await (await demoApp.request("http://localhost/api/v1/packets/open/demo_estoppel_sabine_v1")).json()) as {
      version: { sealed_at: string; envelope_digest: string };
      audit_chain: { head: string };
    };
    assert.equal(first.version.sealed_at, "2026-11-19T16:30:00.000Z");
    assert.equal(first.version.sealed_at, second.version.sealed_at);
    assert.equal(first.version.envelope_digest, second.version.envelope_digest);
    assert.equal(first.audit_chain.chronologically_monotonic, true);
    assert.equal(first.audit_chain.head, second.audit_chain.head);
    assert.ok(first.events.length >= 4 && first.events[0]!.prev_event_hash === "GENESIS");
  });
});

describe("7. Security Review (#1–#10), Fetch-Agent Packet SSR, Per-Org Sender Keys & A+ Workflows", () => {
  const demoApp = createPlatformApp({ allowDemoWrites: false });

  it("hides vendor sales arrays on anonymous /growth/summary and requires auth on /growth/alerts (Finding #1)", async () => {
    const sumRes = await demoApp.request("http://localhost/api/v1/growth/summary");
    assert.equal(sumRes.status, 200);
    const sumJson = (await sumRes.json()) as Record<string, unknown>;
    assert.equal(sumJson.scope, "public_catalog_only");
    assert.equal(sumJson.pql_accounts, undefined);
    assert.equal(sumJson.founder_alerts, undefined);
    assert.equal(sumJson.subscriptions, undefined);
    assert.equal(sumJson.briefings, undefined);
    assert.equal(sumJson.api_keys, undefined);

    const alertsRes = await demoApp.request("http://localhost/api/v1/growth/alerts");
    assert.equal(alertsRes.status, 401);
  });

  it("never shows anonymous viewers as email_verified, serves token-free public seal certificates, and signs packets per sender org (Finding #3 & A+)", async () => {
    const pitch = (await (await demoApp.request("http://localhost/api/v1/packets/open/demo_pitch_portway_v1")).json()) as {
      recipient: { email_verified: boolean; viewer_session_verified: boolean };
      sender_public_key: string;
      version: { signature: { key_id: string; signer_scope: string; public_key: string } };
    };
    const est = (await (await demoApp.request("http://localhost/api/v1/packets/open/demo_estoppel_sabine_v1")).json()) as {
      recipient: { email_verified: boolean };
      sender_public_key: string;
      version: { signature: { key_id: string; public_key: string } };
    };
    const tax = (await (await demoApp.request("http://localhost/api/v1/packets/open/demo_tax_energy_v1")).json()) as {
      recipient: { email_verified: boolean };
      sender_public_key: string;
      version: { signature: { key_id: string; public_key: string } };
    };

    assert.equal(pitch.recipient.email_verified, false, "Anonymous showcase viewer must never appear Email Verified");
    assert.equal(est.recipient.email_verified, false);
    assert.equal(tax.recipient.email_verified, false);

    // Distinct sender Ed25519 keys per organization!
    assert.notEqual(pitch.sender_public_key, est.sender_public_key, "Brokerage and Owner orgs must sign with distinct Ed25519 keys");
    assert.notEqual(est.sender_public_key, tax.sender_public_key, "Owner and Tax orgs must sign with distinct Ed25519 keys");
    assert.equal(pitch.version.signature.signer_scope, "sender_organization");

    // Token-free public seal verification endpoint (for PDF print footer)
    const certRes = await demoApp.request("http://localhost/api/v1/packets/verify-seal/pkt_demo_pitch_portway/1");
    assert.equal(certRes.status, 200);
    const certJson = (await certRes.json()) as {
      ok: boolean;
      capability_token_exposed: boolean;
      confidential_facts_included: boolean;
      signature_valid: boolean;
      seal: { sender_public_key: string; merkle_root: string };
    };
    assert.equal(certJson.ok, true);
    assert.equal(certJson.capability_token_exposed, false);
    assert.equal(certJson.confidential_facts_included, false);
    assert.equal(certJson.signature_valid, true);
    assert.equal(certJson.seal.sender_public_key, pitch.sender_public_key);
  });

  it("serves fetch-accessible SSR HTML and content-negotiated JSON on /p/:token and aligns facts.json ai_use", async () => {
    const htmlRes = await demoApp.request("http://localhost/p/demo_pitch_portway_v1", {
      headers: { accept: "text/html" },
    });
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes("application/ld+json"));
    assert.ok(html.includes("Portway Logistics Center"));
    assert.ok(html.includes("RFC 6962 Merkle Root:"));

    const jsonRes = await demoApp.request("http://localhost/p/demo_pitch_portway_v1?format=json");
    assert.equal(jsonRes.status, 200);
    const j = (await jsonRes.json()) as { ok: boolean; packet: { id: string } };
    assert.equal(j.ok, true);
    assert.equal(j.packet.id, "pkt_demo_pitch_portway");

    const factsRes = await demoApp.request("http://localhost/api/v1/broker/public-site/facts.json?slug=bayou-commercial");
    const facts = (await factsRes.json()) as { rights: { ai_use: string } };
    const agentRes = await demoApp.request("http://localhost/api/v1/broker/public-site/agent.json?slug=bayou-commercial");
    const card = (await agentRes.json()) as { rights: { ai_use: string }; authentication: { schemes: string[] } };
    assert.equal(facts.rights.ai_use, "permitted_sandbox_evaluation");
    assert.equal(card.rights.ai_use, "permitted_sandbox_evaluation");
    assert.ok(card.authentication.schemes.includes("ApiKey"));
  });

  it("builds 10-minute As-Is vs Stabilized BPO, exports commission CSV & .ics, and imports Yardi/CSV rent rolls", async () => {
    const broker = appAs("broker", "00000000-0000-4000-8000-000000000077", "broker@firm77.example");
    const bpoRes = await broker.request("http://localhost/api/v1/broker/bpo/build", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        property_name: "Portway Logistics Center — Bldg A",
        parcel_record_id: "par_BDHND3J3CFSFE",
        building_sf: 162288,
        in_place_occupied_sf: 68400,
        in_place_noi_dollars: 673740,
        stabilized_noi_dollars: 1480572,
        stabilized_cap_rate: 0.0625,
        downtime_months: 6,
        ti_allowance_psf: 8,
        leasing_commission_pct: 6,
      }),
    });
    assert.equal(bpoRes.status, 200);
    const bpo = (await bpoRes.json()) as {
      ok: boolean;
      trec_bpo_disclosure: string;
      as_is: { indicated_as_is_value_dollars: number };
      stabilized: { indicated_stabilized_value_dollars: number };
      lease_up_costs: { total_lease_up_deduction_dollars: number };
    };
    assert.equal(bpo.ok, true);
    assert.ok(bpo.trec_bpo_disclosure.includes("Uniform Standards of Professional Appraisal Practice"));
    assert.ok(bpo.stabilized.indicated_stabilized_value_dollars > bpo.as_is.indicated_as_is_value_dollars);
    assert.ok(bpo.lease_up_costs.total_lease_up_deduction_dollars > 1_000_000);

    const csvRes = await demoApp.request("http://localhost/api/v1/broker/commissions/export.csv");
    assert.equal(csvRes.status, 200);
    assert.ok((await csvRes.text()).includes("firm_side_gci_usd"));

    const icsRes = await demoApp.request("http://localhost/api/v1/broker/workspace/calendar.ics");
    assert.equal(icsRes.status, 200);
    assert.ok((await icsRes.text()).includes("BEGIN:VCALENDAR"));

    const owner = appAs("owner", "00000000-0000-4000-8000-000000000078", "owner@firm78.example");
    const impRes = await owner.request("http://localhost/api/v1/owner/workspace/import-rent-roll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source_system: "yardi",
        csv_text: [
          "Property,Suite,Tenant,Rentable SF,Monthly Base Rent,Lease Start,Lease End,Option Notice,Security Deposit,Lease Type",
          "Portway Logistics Center,Suite 100,Sabine River Industrial Supply Inc.,68400,56145,2022-07-01,2031-06-30,2030-09-30,62500,NNN",
          "Portway Logistics Center,Suite 200,Gulf Coast Cold Logistics LLC,93888,80196,2027-04-01,2034-03-31,2033-06-30,85000,NNN",
        ].join("\n"),
      }),
    });
    assert.equal(impRes.status, 201);
    const impJson = (await impRes.json()) as {
      ok: boolean;
      imported_count: number;
      workspace: { summary: { occupied_sf: number }; tax_history: unknown[]; alerts: unknown[] };
    };
    assert.equal(impJson.ok, true);
    assert.equal(impJson.imported_count, 2);
    assert.ok(impJson.workspace.summary.occupied_sf >= 162288);
    assert.ok(impJson.workspace.tax_history.length >= 3);
    assert.ok(impJson.workspace.alerts.length >= 2);
  });

  it("returns explicit JSON 404 on unknown /api/* routes (Finding #10)", async () => {
    const res = await demoApp.request("http://localhost/api/v1/does-not-exist");
    assert.equal(res.status, 404);
  });

  it("serves CRECO-style Flagship/Lease/Sale property dossiers, 4-page vector PDF flyers, HCAD hydration, and bidirectional deal flow", async () => {
    const flagRes = await demoApp.request("http://localhost/api/v1/broker/public-site/listings/town-country-retail-pavilion");
    assert.equal(flagRes.status, 200);
    const flagJson = (await flagRes.json()) as {
      ok: boolean;
      listing: { page_mode: string; flagship_components: unknown[]; demographics: { income_1mi: number } };
    };
    assert.equal(flagJson.ok, true);
    assert.equal(flagJson.listing.page_mode, "flagship");
    assert.ok(flagJson.listing.flagship_components.length >= 3);
    assert.ok(flagJson.listing.demographics.income_1mi > 150000);

    const pdfRes = await demoApp.request("http://localhost/api/v1/broker/public-site/listings/town-country-retail-pavilion/flyer.pdf");
    assert.equal(pdfRes.status, 200);
    assert.ok((pdfRes.headers.get("content-type") || "").includes("application/pdf"));
    const pdfStr = new TextDecoder().decode(await pdfRes.arrayBuffer());
    assert.ok(pdfStr.startsWith("%PDF-1.4"));
    assert.ok(pdfStr.includes("/Count 4"));
    assert.ok(pdfStr.includes("IABS 1-2"));

    const broker = appAs("broker", "00000000-0000-4000-8000-000000000081", "broker@firm81.example");
    const hydRes = await broker.request("http://localhost/api/v1/broker/workspace/listings/hydrate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Memorial Plaza Test",
        submarket: "Memorial / West Belt",
        asset_class: "retail",
        listing_type: "for_lease",
        page_mode: "flagship",
        record_id: "par_PBREYYN9ER3SX",
      }),
    });
    assert.equal(hydRes.status, 200);
    const hydJson = (await hydRes.json()) as { ok: boolean; parcel_matched: boolean; hydrated: { building_sf_num: number } };
    assert.equal(hydJson.parcel_matched, true);
    assert.equal(hydJson.hydrated.building_sf_num, 35108);

    const mndRes = await broker.request("http://localhost/api/v1/broker/workspace/mandates/mnd_unit_1/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Beltway Logistics Annex",
        mandate_type: "Leasing Mandate",
        submarket: "North Beltway 8 / Port Feeder",
        asset_class: "Industrial",
        record_id: "par_BDHND3J3CFSFE",
      }),
    });
    assert.equal(mndRes.status, 201);
    const mndJson = (await mndRes.json()) as { draft_listing?: { slug: string } };
    assert.ok(mndJson.draft_listing?.slug);

    const flowRes = await broker.request(
      `http://localhost/api/v1/broker/public-site/listings/${encodeURIComponent(mndJson.draft_listing!.slug)}/deal-flow`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action_kind: "submit_loi",
          name: "Avery Quinn",
          email: "aquinn@quinn3pl.example",
          company: "Quinn 3PL Corp",
          sf_needed: "45000",
          asking_rate_psf: 10.95,
          term_months: 60,
        }),
      },
    );
    assert.equal(flowRes.status, 201);
    const flowJson = (await flowRes.json()) as { crm_contact?: { id: string }; deal?: { stage: string } };
    assert.ok(flowJson.crm_contact?.id);
    assert.equal(flowJson.deal?.stage, "loi_negotiation");
  });
});
