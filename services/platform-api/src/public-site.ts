/**
 * Custom-Domain Multi-Tenant Brokerage Website SSR Engine.
 *
 * Security invariant (fixes W-4 permanently):
 * Queries ONLY via `sitePool` (PostgreSQL role `platform_site_ro`), which can ONLY read
 * `public_site.{active_domains, published_listings, published_team}` and call
 * `public_site.submit_lead(...)`. Physically unable to read CRM deals, leases, or docs.
 */
import { Hono } from "hono";
import type { DbPool } from "@factlot-platform/db";
import { withPublicSite } from "@factlot-platform/db";
import { STATUTORY_NOTICES } from "@factlot-platform/guardrails";
import { isDemoOrgId } from "./workspace-store.ts";

export interface PublicOrg {
  org_id: string;
  org_slug: string;
  org_name: string;
  hostname: string;
  site_theme: string;
  primary_market: string;
  state_code: string;
  trec_broker_license: string | null;
  trec_iabs_url: string | null;
  trec_cpn_url: string | null;
  brand_config: Record<string, unknown>;
}

export interface PublicListing {
  id: string;
  org_id: string;
  slug: string;
  listing_type: string;
  headline: string;
  summary: string | null;
  asking_price_cents: string | number | null;
  asking_rent_psf_cents: string | number | null;
  nnn_psf_cents: string | number | null;
  available_sf: number | null;
  parcel_record_id: string | null;
  property_name: string;
  address_line: string;
  city: string;
  state_code: string;
  postal_code: string | null;
  submarket: string | null;
  asset_class: string;
  building_sf: number | null;
  year_built: number | null;
  lat: number | null;
  lng: number | null;
  broker_name: string;
  broker_title: string | null;
  broker_license: string | null;
  facts_proof_json: unknown[];
}

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtUsd(cents: string | number | null): string {
  if (cents === null || cents === undefined) return "Contact for Pricing";
  const n = Number(cents) / 100;
  if (!Number.isFinite(n)) return "Contact for Pricing";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

function fmtPsf(cents: string | number | null): string | null {
  if (cents === null || cents === undefined) return null;
  const n = Number(cents) / 100;
  return Number.isFinite(n) ? `$${n.toFixed(2)} / SF / Yr` : null;
}

function assetPhotoUrl(assetClass: string): string {
  const c = (assetClass || "").toLowerCase();
  if (c.includes("office")) return "/images/prop-office.jpg";
  if (c.includes("retail")) return "/images/prop-retail.jpg";
  if (c.includes("invest") || c.includes("port")) return "/images/prop-bayport.jpg";
  return "/images/prop-industrial.jpg";
}

function orgInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "FL"
  );
}

const THEME_PALETTES: Record<
  string,
  { canvas: string; surface: string; ink: string; inkSoft: string; hairline: string; darkBg: string; accent: string; accentDark: string }
> = {
  portfolio: {
    canvas: "#faf9f6",
    surface: "#ffffff",
    ink: "#0f1419",
    inkSoft: "#4b5563",
    hairline: "#e4dfd6",
    darkBg: "#0b0f17",
    accent: "#b08a49",
    accentDark: "#8c6a2f",
  },
  principal: {
    canvas: "#f7f8fb",
    surface: "#ffffff",
    ink: "#0c192c",
    inkSoft: "#475569",
    hairline: "#dce2ec",
    darkBg: "#081326",
    accent: "#c49a45",
    accentDark: "#9c772c",
  },
  gallery: {
    canvas: "#ffffff",
    surface: "#ffffff",
    ink: "#111111",
    inkSoft: "#52525b",
    hairline: "#e7e5e4",
    darkBg: "#111111",
    accent: "#111111",
    accentDark: "#333333",
  },
  index: {
    canvas: "#0b0f17",
    surface: "#111827",
    ink: "#f3f6fb",
    inkSoft: "#b3c0d4",
    hairline: "rgba(255,255,255,0.1)",
    darkBg: "#070a10",
    accent: "#d4aa5a",
    accentDark: "#b3893b",
  },
};

function renderPage(org: PublicOrg, title: string, body: string, jsonLd?: unknown, heroHtml?: string): string {
  const p = THEME_PALETTES[org.site_theme] ?? THEME_PALETTES.portfolio!;
  const safeJsonLd = jsonLd
    ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>`
    : "";
  const safeHttps = (u?: string | null) => (u && /^https:\/\//i.test(u.trim()) ? u.trim() : null);
  const rawIabs = safeHttps(org.trec_iabs_url);
  const safeIabs =
    rawIabs && !/trec\.texas\.gov\/forms\/information-about-brokerage-services\/?$/i.test(rawIabs)
      ? rawIabs
      : `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(org.org_slug || "bayou-commercial")}`;
  const safeCpn = safeHttps(org.trec_cpn_url);
  const trecBlock =
    org.state_code === "TX"
      ? `<div class="trec" style="font-size:10.5pt">
          <strong>Texas Real Estate Commission Notices:</strong>
          <a href="${esc(safeIabs)}" rel="noopener noreferrer" style="font-size:10.5pt">Texas Real Estate Commission Information About Brokerage Services</a>
          &middot;
          ${safeCpn ? `<a href="${esc(safeCpn)}" rel="noopener noreferrer" style="font-size:10.5pt">Texas Real Estate Commission Consumer Protection Notice</a>` : `<a href="https://www.trec.texas.gov/forms/consumer-protection-notice" rel="noopener noreferrer" style="font-size:10.5pt">Texas Real Estate Commission Consumer Protection Notice</a>`}
          ${org.trec_broker_license ? `&middot; TX Broker License #${esc(org.trec_broker_license)}` : ""}
        </div>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(title)} | ${esc(org.org_name)}</title>
  ${safeJsonLd}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --canvas:${p.canvas}; --surface:${p.surface}; --ink:${p.ink}; --ink-soft:${p.inkSoft};
      --hairline:${p.hairline}; --dark-bg:${p.darkBg}; --accent:${p.accent}; --accent-dark:${p.accentDark};
      --serif:"Cormorant Garamond",Georgia,serif; --sans:"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,sans-serif; --mono:"JetBrains Mono",ui-monospace,monospace;
    }
    * { box-sizing:border-box; }
    body { margin:0; font-family:var(--sans); background:var(--canvas); color:var(--ink); line-height:1.55; -webkit-font-smoothing:antialiased; }
    a { color:inherit; text-decoration:none; }
    header.nav { background:var(--dark-bg); color:#fff; border-bottom:1px solid rgba(255,255,255,0.1); }
    .nav-inner { max-width:1280px; margin:0 auto; padding:1rem 2rem; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:1rem; }
    .wordmark { display:flex; align-items:center; gap:0.75rem; }
    .monogram { width:34px; height:34px; border:1px solid rgba(200,162,83,0.75); display:grid; place-items:center; font-family:var(--serif); font-size:1.15rem; font-weight:600; color:#e7c986; }
    .firm-title { font-family:var(--serif); font-size:1.3rem; font-weight:600; line-height:1.1; }
    .firm-sub { font-size:0.66rem; letter-spacing:0.2em; text-transform:uppercase; color:rgba(255,255,255,0.65); margin-top:2px; }
    nav { display:flex; gap:1.5rem; align-items:center; font-size:0.86rem; font-weight:500; color:rgba(255,255,255,0.85); }
    nav a:hover { color:#e7c986; }
    .hero { position:relative; min-height:540px; display:flex; align-items:flex-end; background:var(--dark-bg); color:#fff; overflow:hidden; }
    .hero-bg { position:absolute; inset:0; background-image:url("/images/hero-houston.jpg"); background-size:cover; background-position:center 42%; }
    .hero-scrim { position:absolute; inset:0; background:linear-gradient(180deg,rgba(8,12,20,0.45) 0%,rgba(8,12,20,0.78) 72%,rgba(8,12,20,0.95) 100%); }
    .hero-inner { position:relative; z-index:2; max-width:1280px; width:100%; margin:0 auto; padding:4.5rem 2rem 3.25rem; }
    .eyebrow { font-size:0.72rem; font-weight:700; letter-spacing:0.22em; text-transform:uppercase; color:#e7c986; margin-bottom:0.85rem; }
    .hero h1 { font-family:var(--serif); font-size:clamp(2.5rem,5vw,4.3rem); font-weight:500; line-height:1.05; margin:0 0 1rem; max-width:820px; }
    .hero p { font-size:1.02rem; color:rgba(255,255,255,0.82); max-width:620px; margin:0 0 1.75rem; }
    main { max-width:1280px; margin:0 auto; padding:3.5rem 2rem; }
    .sec-kicker { font-size:0.72rem; font-weight:700; letter-spacing:0.2em; text-transform:uppercase; color:var(--accent); margin-bottom:0.4rem; }
    h1.page-h1, h2.sec-title { font-family:var(--serif); font-size:clamp(1.9rem,3vw,2.75rem); font-weight:500; margin:0 0 1rem; line-height:1.12; }
    .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(360px,1fr)); gap:1.85rem; }
    .card { background:var(--surface); border:1px solid var(--hairline); border-radius:6px; overflow:hidden; display:flex; flex-direction:column; }
    .card-media { position:relative; aspect-ratio:16/10; background:#141a26; overflow:hidden; }
    .card-media img { width:100%; height:100%; object-fit:cover; display:block; }
    .card-body { padding:1.5rem; flex:1; display:flex; flex-direction:column; }
    .badge { display:inline-block; font-size:0.68rem; font-weight:700; letter-spacing:0.14em; text-transform:uppercase; padding:0.26rem 0.62rem; border-radius:3px; background:rgba(11,15,23,0.84); color:#fff; }
    .badge-ver { background:rgba(15,118,110,0.92); color:#ecfdf5; font-family:var(--mono); font-size:0.68rem; padding:0.26rem 0.62rem; border-radius:3px; }
    .card-badges { position:absolute; top:0.85rem; left:0.85rem; right:0.85rem; display:flex; justify-content:space-between; gap:0.5rem; }
    .card h2 { font-family:var(--serif); font-size:1.65rem; font-weight:600; margin:0.35rem 0 0.3rem; line-height:1.16; }
    .meta { color:var(--ink-soft); font-size:0.9rem; margin:0.35rem 0; }
    .specs { display:grid; grid-template-columns:repeat(2,1fr); gap:0.75rem; padding:0.85rem 0; margin:0.85rem 0; border-top:1px solid var(--hairline); border-bottom:1px solid var(--hairline); font-size:0.86rem; }
    .btn { display:inline-block; background:var(--accent); color:#fff; padding:0.62rem 1.2rem; border-radius:4px; font-size:0.8rem; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; border:0; cursor:pointer; }
    .btn:hover { background:var(--accent-dark); }
    .detail-card { background:var(--surface); border:1px solid var(--hairline); border-radius:6px; padding:1.75rem; margin-bottom:2rem; }
    form.lead { display:grid; gap:0.8rem; max-width:560px; background:var(--surface); padding:1.75rem; border-radius:6px; border:1px solid var(--hairline); }
    form.lead input, form.lead textarea { width:100%; padding:0.72rem 0.9rem; border:1px solid var(--hairline); border-radius:4px; font:inherit; background:var(--canvas); color:var(--ink); }
    footer { margin-top:4rem; padding:3rem 2rem; background:var(--dark-bg); color:rgba(255,255,255,0.72); font-size:0.82rem; }
    .foot-inner { max-width:1280px; margin:0 auto; }
    footer a { color:#e7c986; text-decoration:underline; }
    .trec { margin-bottom:0.85rem; padding-bottom:0.85rem; border-bottom:1px solid rgba(255,255,255,0.12); }
  </style>
</head>
<body>
  <header class="nav">
    <div class="nav-inner">
      <a href="/" class="wordmark">
        <span class="monogram">${esc(orgInitials(org.org_name))}</span>
        <span>
          <div class="firm-title">${esc(org.org_name)}</div>
          <div class="firm-sub">${esc(org.hostname.toUpperCase())} &middot; ${esc(org.primary_market.toUpperCase())}</div>
        </span>
      </a>
      <nav>
        <a href="/properties">Exclusive Offerings</a>
        <a href="/welcome">QR Sign-In</a>
        <a href="/llms.txt">For AI Agents</a>
      </nav>
    </div>
  </header>
  ${heroHtml ?? ""}
  <main>${body}</main>
  <footer>
    <div class="foot-inner">
      ${trecBlock}
      <div>${esc(STATUTORY_NOTICES.brokerageCopy)} &middot; Verified property backbone powered by <a href="https://factlot.com">FactLot</a>.</div>
    </div>
  </footer>
</body>
</html>`;
}

export function createPublicSiteRoutes(opts: {
  sitePool: DbPool | null;
  mockOrg?: PublicOrg;
  mockListings?: PublicListing[];
  allowDemoWrites?: boolean;
}) {
  const site = new Hono();

  async function resolveOrg(hostHeader: string, slugOverride?: string): Promise<PublicOrg | null> {
    if (opts.mockOrg) return opts.mockOrg;
    if (!opts.sitePool) return null;
    const host = hostHeader.split(":")[0]!.toLowerCase();
    return withPublicSite(opts.sitePool, async (c) => {
      if (slugOverride) {
        const r = await c.query<PublicOrg>(
          "SELECT * FROM public_site.active_domains WHERE org_slug = $1 ORDER BY is_primary DESC LIMIT 1",
          [slugOverride.toLowerCase()],
        );
        return r.rows[0] ?? null;
      }
      const r = await c.query<PublicOrg>(
        "SELECT * FROM public_site.active_domains WHERE hostname = $1 LIMIT 1",
        [host],
      );
      return r.rows[0] ?? null;
    });
  }

  async function loadListings(orgId: string, slug?: string): Promise<PublicListing[]> {
    if (opts.mockListings) {
      return slug ? opts.mockListings.filter((l) => l.slug === slug) : opts.mockListings;
    }
    if (!opts.sitePool) return [];
    return withPublicSite(opts.sitePool, async (c) => {
      if (slug) {
        const r = await c.query<PublicListing>(
          "SELECT * FROM public_site.published_listings WHERE org_id = $1 AND slug = $2 LIMIT 1",
          [orgId, slug],
        );
        return r.rows;
      }
      const r = await c.query<PublicListing>(
        "SELECT * FROM public_site.published_listings WHERE org_id = $1 ORDER BY published_at DESC NULLS LAST LIMIT 50",
        [orgId],
      );
      return r.rows;
    });
  }

  site.get("/", async (c) => {
    const org = await resolveOrg(c.req.header("host") ?? "", c.req.query("org"));
    if (!org) return c.text("Custom brokerage domain not configured.", 404);
    const listings = await loadListings(org.org_id);
    const hero = `
      <section class="hero">
        <div class="hero-bg"></div>
        <div class="hero-scrim"></div>
        <div class="hero-inner">
          <div class="eyebrow">Institutional Commercial Real Estate &middot; ${esc(org.primary_market)}</div>
          <h1>${esc(org.org_name)}</h1>
          <p>Landlord representation, tenant advisory, and capital markets — pairing county appraisal public-record provenance with clearly labeled broker-reported offering terms.</p>
          <a class="btn" href="#offerings">Explore Exclusive Offerings</a>
        </div>
      </section>`;

    const cards = listings.length
      ? `<div class="sec-kicker">Curated Exclusive Inventory</div>
         <h2 class="sec-title" id="offerings">Featured Offerings</h2>
         <div class="grid">${listings
           .map(
             (l) => `<article class="card">
               <div class="card-media">
                 <img src="${assetPhotoUrl(l.asset_class)}" alt="${esc(l.headline)}" />
                 <div class="card-badges">
                   <span class="badge">${esc(l.asset_class)} &middot; ${esc(l.listing_type.replace(/_/g, " "))}</span>
                   ${l.parcel_record_id ? `<span class="badge-ver">&#10003; ${esc(l.parcel_record_id)}</span>` : ""}
                 </div>
               </div>
               <div class="card-body">
                 <div class="sec-kicker" style="margin-bottom:0.15rem">${esc(l.submarket ?? l.city)}</div>
                 <h2><a href="/properties/${esc(l.slug)}">${esc(l.headline)}</a></h2>
                 <p class="meta">${esc(l.address_line)}, ${esc(l.city)}, ${esc(l.state_code)} ${esc(l.postal_code ?? "")}</p>
                 <div class="specs">
                   <div><strong>${esc(fmtPsf(l.asking_rent_psf_cents) ?? fmtUsd(l.asking_price_cents))}</strong><div class="meta" style="margin:0;font-size:0.75rem">Offering Terms</div></div>
                   <div><strong>${l.available_sf ? `${l.available_sf.toLocaleString()} SF` : "Inquire"}</strong><div class="meta" style="margin:0;font-size:0.75rem">Available Area</div></div>
                 </div>
                 <div style="margin-top:auto"><a class="btn" href="/properties/${esc(l.slug)}">View Verified Dossier</a></div>
               </div>
             </article>`,
           )
           .join("")}</div>`
      : `<p class="meta">No active published listings yet.</p>`;

    return c.html(
      renderPage(
        org,
        "Commercial Listings",
        cards,
        {
          "@context": "https://schema.org",
          "@type": "RealEstateAgent",
          name: org.org_name,
          url: `https://${org.hostname}`,
        },
        hero,
      ),
      200,
      {
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https:; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
      },
    );
  });

  site.get("/properties", (c) => c.redirect("/", 302));

  site.get("/properties/:slug", async (c) => {
    const org = await resolveOrg(c.req.header("host") ?? "", c.req.query("org"));
    if (!org) return c.text("Not found", 404);
    const [listing] = await loadListings(org.org_id, c.req.param("slug"));
    if (!listing) return c.text("Listing not found", 404);

    const body = `
      <div class="sec-kicker">${esc(listing.asset_class)} &middot; ${esc(listing.listing_type.replace(/_/g, " "))}</div>
      <h1 class="page-h1">${esc(listing.headline)}</h1>
      <p class="meta">${esc(listing.address_line)}, ${esc(listing.city)}, ${esc(listing.state_code)} ${esc(listing.postal_code ?? "")}</p>
      <div class="detail-card">
        <p><strong>Pricing:</strong> ${esc(fmtPsf(listing.asking_rent_psf_cents) ?? fmtUsd(listing.asking_price_cents))}</p>
        ${listing.available_sf ? `<p><strong>Available Area:</strong> ${listing.available_sf.toLocaleString()} SF</p>` : ""}
        ${listing.building_sf ? `<p><strong>Building Area:</strong> ${listing.building_sf.toLocaleString()} SF${listing.year_built ? ` (Built ${listing.year_built})` : ""}</p>` : ""}
        ${listing.parcel_record_id ? `<p><strong>FactLot Parcel Record ID:</strong> <code>${esc(listing.parcel_record_id)}</code> &middot; <a href="/properties/${esc(listing.slug)}/facts.json" style="text-decoration:underline">facts.json</a></p>` : ""}
        <p><strong>Listing Broker:</strong> ${esc(listing.broker_name)}${listing.broker_license ? ` (License #${esc(listing.broker_license)})` : ""}</p>
        ${listing.summary ? `<p>${esc(listing.summary)}</p>` : ""}
      </div>
      <h2 class="sec-title">Inquire About This Property</h2>
      <form class="lead" method="POST" action="/inquire">
        <input type="hidden" name="listing_id" value="${esc(listing.id)}" />
        <input type="hidden" name="source" value="website" />
        <input type="text" name="website_hp" style="display:none" tabindex="-1" autocomplete="off" />
        <input name="name" placeholder="Full Name" required />
        <input name="email" type="email" placeholder="Work Email" required />
        <input name="phone" placeholder="Phone" />
        <input name="company" placeholder="Company" />
        <textarea name="message" rows="3" placeholder="Space requirements, timeline, or questions"></textarea>
        <button class="btn" type="submit">Request Property Dossier</button>
      </form>`;

    return c.html(renderPage(org, listing.headline, body));
  });

  site.get("/properties/:slug/facts.json", async (c) => {
    const org = await resolveOrg(c.req.header("host") ?? "", c.req.query("org"));
    if (!org) return c.json({ error: "Domain not configured" }, 404);
    const [listing] = await loadListings(org.org_id, c.req.param("slug"));
    if (!listing) return c.json({ error: "Listing not found" }, 404);
    return c.json({
      schema: "factlot.listing_facts.v1",
      stated_by: org.org_name,
      parcel_record_id: listing.parcel_record_id,
      property: {
        name: listing.property_name,
        address: listing.address_line,
        city: listing.city,
        state: listing.state_code,
        postal_code: listing.postal_code,
        asset_class: listing.asset_class,
        building_sf: listing.building_sf,
        year_built: listing.year_built,
      },
      offering: {
        listing_type: listing.listing_type,
        available_sf: listing.available_sf,
        asking_price_cents: listing.asking_price_cents,
        asking_rent_psf_cents: listing.asking_rent_psf_cents,
        nnn_psf_cents: listing.nnn_psf_cents,
      },
      facts_proof: listing.facts_proof_json ?? [],
      notice: STATUTORY_NOTICES.brokerageCopy,
    });
  });

  site.get("/welcome", async (c) => {
    const org = await resolveOrg(c.req.header("host") ?? "", c.req.query("org"));
    if (!org) return c.text("Not found", 404);
    const body = `
      <div class="sec-kicker">Mobile Sign-In &middot; Instant Dossier Delivery</div>
      <h1 class="page-h1">Instant Property Info &mdash; ${esc(org.org_name)}</h1>
      <p class="meta">Scanned a yard sign or flyer? Leave your info for immediate brochure, floor plan, and verified FactLot parcel dossier delivery.</p>
      <form class="lead" method="POST" action="/inquire">
        <input type="hidden" name="source" value="qr_sign" />
        <input type="text" name="website_hp" style="display:none" tabindex="-1" autocomplete="off" />
        <input name="name" placeholder="Your Name" required />
        <input name="email" type="email" placeholder="Email" required />
        <input name="phone" placeholder="Mobile Phone" />
        <textarea name="message" rows="2" placeholder="Property address or suite you are standing in front of"></textarea>
        <button class="btn" type="submit">Send Me the Dossier</button>
      </form>`;
    return c.html(renderPage(org, "Welcome", body));
  });

  site.get("/llms.txt", async (c) => {
    const org = await resolveOrg(c.req.header("host") ?? "", c.req.query("org"));
    if (!org) return c.text("Not found", 404);
    const listings = await loadListings(org.org_id);
    const lines = [
      `# ${org.org_name}`,
      `> Commercial real estate listings pairing county public-record parcel provenance with broker-reported offering terms.`,
      "",
      ...listings.map(
        (l) =>
          `- ${l.headline} (${l.asset_class}, ${l.city}, ${l.state_code}): https://${org.hostname}/properties/${l.slug}/facts.json`,
      ),
    ];
    return c.text(lines.join("\n"));
  });

  site.post("/inquire", async (c) => {
    const org = await resolveOrg(c.req.header("host") ?? "", c.req.query("org"));
    if (!org) return c.json({ ok: false, error: "Domain not configured" }, 404);
    if (isDemoOrgId(org.org_id) && !opts.allowDemoWrites) {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error: "Live demo is read-only. Create your brokerage workspace to capture live custom-domain inquiries.",
        },
        403,
      );
    }
    const ct = c.req.header("content-type") ?? "";
    const rawData: Record<string, unknown> = ct.includes("application/json")
      ? ((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
      : ((await c.req.parseBody()) as Record<string, unknown>);
    const data: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawData)) data[k] = String(v ?? "");

    // Honeypot anti-bot trap
    if (data.website_hp && data.website_hp.trim() !== "") {
      return c.json({ ok: true, received: true }, 202);
    }
    const inquirerName = (data.name ?? "").trim();
    if (!inquirerName) return c.json({ ok: false, error: "name is required" }, 400);

    if (!opts.sitePool) {
      return c.json({ ok: true, lead_id: "00000000-0000-0000-0000-000000000001", mode: "mock" }, 201);
    }

    const leadId = await withPublicSite(opts.sitePool, async (client) => {
      const r = await client.query<{ id: string }>(
        "SELECT public_site.submit_lead($1, $2, $3, $4, $5, $6, $7, $8) AS id",
        [
          org.org_id,
          data.listing_id || null,
          data.source || "website",
          inquirerName,
          data.email || null,
          data.phone || null,
          data.company || null,
          data.message || null,
        ],
      );
      return r.rows[0]!.id;
    });
    return c.json({ ok: true, lead_id: leadId }, 201);
  });

  return site;
}
