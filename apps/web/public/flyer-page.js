/**
 * 4-Page CRECO-Style Printable / Save-as-PDF Commercial Property Brochure Renderer.
 * Strict CSP (`script-src 'self'`) compliant — zero inline scripts or event attributes.
 */
(() => {
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const fmtUsd = (n) => {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(n));
  };

  function resolveSlug() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("slug")) return params.get("slug").trim();
    const parts = window.location.pathname.split("/").filter(Boolean);
    if (parts[0] === "listings" && parts[1]) return decodeURIComponent(parts[1]);
    return "town-country-retail-pavilion";
  }

  document.getElementById("btn-print-flyer")?.addEventListener("click", () => {
    window.print();
  });

  function renderHeader(listing, sectionLabel, pageNo) {
    return `
      <header class="sheet-head">
        <div>
          <div class="tracked-title">${esc(listing.name)}</div>
          <div class="tracked-sub">${esc(listing.address)} &middot; ${esc(listing.submarket)}</div>
        </div>
        <div>
          <div class="tracked-section">${esc(sectionLabel)}</div>
          <div class="page-num">PAGE ${pageNo} OF 4</div>
        </div>
      </header>`;
  }

  function renderFooter(firm, primary, secondary, isDemo) {
    const secLine =
      secondary && secondary.name !== primary.name
        ? `<div class="foot-adv-secondary">${esc(secondary.name.toUpperCase())} (${esc(secondary.license_number)}) &nbsp;|&nbsp; ${esc(secondary.phone || firm.phone)} &nbsp;|&nbsp; ${esc(secondary.email)}</div>`
        : `<div class="foot-adv-secondary">${esc(firm.name)} (${esc(firm.trec_broker_license)}) &nbsp;|&nbsp; ${esc(firm.office_address)}</div>`;
    return `
      <footer class="sheet-foot">
        <div class="foot-contacts">
          <div class="foot-adv-primary">${esc(primary.name.toUpperCase())} (${esc(primary.license_number)}) &nbsp;|&nbsp; ${esc(primary.phone || firm.phone)} &nbsp;|&nbsp; ${esc(primary.email)}</div>
          ${secLine}
          <div class="foot-firm-line">${esc(firm.name)} &nbsp;|&nbsp; ${esc(firm.domain)}${isDemo ? " &nbsp;|&nbsp; FACTLOT DEMO SANDBOX SAMPLE BROCHURE" : ""}</div>
        </div>
        <div class="firm-cutout">
          <div class="firm-cutout-name">${esc(firm.name)}</div>
          <div class="firm-cutout-lic">${esc(firm.trec_broker_license)}</div>
        </div>
      </footer>`;
  }

  function buildTradeAreaSvg(listing) {
    const cx = 620;
    const cy = 265;
    const anchors = (listing.nearby_anchors || []).slice(0, 5);
    const pinsSvg = anchors
      .map((a) => {
        const ax = Math.round(cx + (typeof a.dx === "number" ? a.dx : 0.3) * 260);
        const ay = Math.round(cy - (typeof a.dy === "number" ? a.dy : 0.2) * 210);
        return `
          <g>
            <line x1="${cx}" y1="${cy}" x2="${ax}" y2="${ay}" stroke="#c5a55a" stroke-width="1" stroke-dasharray="3 3" opacity="0.55" />
            <circle cx="${ax}" cy="${ay}" r="13" fill="#1a1917" stroke="#c5a55a" stroke-width="1.8" />
            <text x="${ax}" y="${ay + 4}" text-anchor="middle" fill="#c5a55a" font-family="Inter, sans-serif" font-size="11" font-weight="700">${esc(a.rank)}</text>
          </g>`;
      })
      .join("");

    return `
      <svg class="p3-svg" viewBox="0 0 1000 530" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Trade area corridor map with 1, 3, and 5 mile rings">
        <rect width="1000" height="530" fill="#f3efe8" />
        <!-- Subtle urban grid -->
        <g stroke="#e6e0d4" stroke-width="1">
          <line x1="0" y1="90" x2="1000" y2="90" /><line x1="0" y1="180" x2="1000" y2="180" />
          <line x1="0" y1="350" x2="1000" y2="350" /><line x1="0" y1="440" x2="1000" y2="440" />
          <line x1="360" y1="0" x2="360" y2="530" /><line x1="500" y1="0" x2="500" y2="530" />
          <line x1="760" y1="0" x2="760" y2="530" /><line x1="890" y1="0" x2="890" y2="530" />
        </g>
        <!-- Bayou / Ship Channel water ribbon -->
        <path d="M 0 390 Q 320 355, 580 395 T 1000 365" fill="none" stroke="#cadbe7" stroke-width="14" stroke-linecap="round" />
        <!-- Primary Greater Houston Highway Arteries -->
        <path d="M 0 265 L 1000 265" fill="none" stroke="#d8ccb8" stroke-width="9" />
        <path d="M 620 0 L 620 530" fill="none" stroke="#d8ccb8" stroke-width="8" />
        <path d="M 280 0 L 890 530" fill="none" stroke="#e2d8c7" stroke-width="5" />
        <!-- Concentric 1 / 3 / 5 Mile Dashed Gold Rings -->
        <circle cx="${cx}" cy="${cy}" r="66" fill="rgba(197,165,90,0.06)" stroke="#937432" stroke-width="1.6" stroke-dasharray="6 5" />
        <circle cx="${cx}" cy="${cy}" r="145" fill="rgba(197,165,90,0.03)" stroke="#937432" stroke-width="1.6" stroke-dasharray="7 6" />
        <circle cx="${cx}" cy="${cy}" r="228" fill="none" stroke="#937432" stroke-width="1.6" stroke-dasharray="8 6" />
        <text x="${cx + 48}" y="${cy - 48}" fill="#937432" font-family="Inter, sans-serif" font-size="11" font-weight="700" letter-spacing="1.5">1 MI</text>
        <text x="${cx + 106}" y="${cy - 106}" fill="#937432" font-family="Inter, sans-serif" font-size="11" font-weight="700" letter-spacing="1.5">3 MI</text>
        <text x="${cx + 165}" y="${cy - 165}" fill="#937432" font-family="Inter, sans-serif" font-size="11" font-weight="700" letter-spacing="1.5">5 MI</text>
        ${pinsSvg}
        <!-- Subject Property Gold Pin & Callout -->
        <circle cx="${cx}" cy="${cy}" r="13" fill="#c5a55a" stroke="#1a1917" stroke-width="2.5" />
        <circle cx="${cx}" cy="${cy}" r="4.5" fill="#1a1917" />
        <rect x="${cx - 33}" y="${cy + 16}" width="66" height="17" rx="3" fill="#1a1917" stroke="#c5a55a" stroke-width="1.2" />
        <text x="${cx}" y="${cy + 28}" text-anchor="middle" fill="#c5a55a" font-family="Inter, sans-serif" font-size="8.5" font-weight="700" letter-spacing="1.2">SUBJECT</text>
        <rect x="658" y="18" width="324" height="30" rx="3" fill="#1a1917" stroke="#c5a55a" stroke-width="1.4" />
        <text x="820" y="37" text-anchor="middle" fill="#c5a55a" font-family="Inter, sans-serif" font-size="9.5" font-weight="700" letter-spacing="1.2">&#9733; ${esc(String(listing.name || "SUBJECT").split(" — ")[0].toUpperCase().slice(0, 34))}</text>
      </svg>`;
  }

  async function init() {
    const slug = resolveSlug();
    const params = new URLSearchParams(window.location.search);
    const reqOrg = params.get("org") || "";
    const orgQ = reqOrg ? `?org=${encodeURIComponent(reqOrg)}` : "";
    const root = document.getElementById("flyer-root");

    try {
      const res = await fetch(`/api/v1/broker/public-site/listings/${encodeURIComponent(slug)}${orgQ}`);
      const j = await res.json();
      if (!res.ok || !j.ok) {
        root.innerHTML = `<div style="background:#fff;padding:2.5rem;border-radius:8px;text-align:center"><h2>Brochure Not Found</h2><p>${esc(j.error || "Property slug not found.")}</p><a class="btn btn-gold" href="/listings${orgQ}">Browse All Properties</a></div>`;
        return;
      }

      const l = j.listing;
      const firm = j.firm;
      const primary = j.primary_advisor;
      const secondary = j.secondary_advisor;
      const parcel = j.parcel_snapshot;
      const dm = l.demographics || {};
      const modeBadge =
        l.page_mode === "flagship"
          ? "FLAGSHIP SHOWCASE"
          : l.listing_type === "for_sale"
            ? "INVESTMENT SALE"
            : "FOR LEASE";

      document.title = `${l.name} — 4-Page Property Brochure (${firm.name})`;
      document.getElementById("tb-prop-title").textContent = `${l.name} — 4-Page Brochure`;
      const backOrgQ = j.org_slug && !j.is_demo ? `?org=${encodeURIComponent(j.org_slug)}` : "";
      document.getElementById("btn-back-prop").href = `/listings/${encodeURIComponent(l.slug)}${backOrgQ}`;
      document.getElementById("btn-raw-pdf").href = j.links?.flyer_pdf_url || `/api/v1/broker/public-site/listings/${encodeURIComponent(l.slug)}/flyer.pdf`;

      const gallery = Array.isArray(l.gallery) && l.gallery.length ? l.gallery : [{ url: l.image, caption: l.name }];
      const ph1 = gallery[0] || { url: l.image, caption: "Building Frontage" };
      const ph2 = gallery[1] || ph1;
      const ph3 = gallery[2] || ph1;

      const specs = [
        ["Available / Offering", l.sf || "Contact Advisor"],
        ["Building Area (HCAD)", l.building_sf_num ? `${Number(l.building_sf_num).toLocaleString("en-US")} SF` : l.sf || "—"],
        ["Land / Lot Size", l.lot_acres ? `${l.lot_acres} Acres` : "Urban Parcel"],
        ["Construction Vintage", l.year_built_num ? String(l.year_built_num) : l.spec2_val || "—"],
        ["Clear Height / Parking", l.clear_height || l.parking_ratio || l.spec3_val || "—"],
        ["2026 HCAD Certified Roll", parcel?.latest_total_value ? fmtUsd(parcel.latest_total_value) : "Verified Parcel"],
        ["FactLot Record ID", `${l.record_id || "—"}${l.parcel_apn ? ` (APN ${l.parcel_apn})` : ""}`],
      ];

      const rawParcelVals = Array.isArray(parcel?.values) ? parcel.values : [];
      const marketParcelVals = rawParcelVals.filter((v) => String(v.value_type || "").toLowerCase() === "market");
      const seenFlyerYrs = new Set();
      const rollVals = (marketParcelVals.length ? marketParcelVals : rawParcelVals)
        .filter((v) => {
          if (!v.tax_year || seenFlyerYrs.has(v.tax_year)) return false;
          seenFlyerYrs.add(v.tax_year);
          return true;
        })
        .slice(0, 4);

      root.innerHTML = `
        <!-- ==================== PAGE 1: COVER, SPECS & DEMOGRAPHICS ==================== -->
        <article class="sheet" id="flyer-page-1">
          ${renderHeader(l, modeBadge, 1)}
          <div class="sheet-body">
            <div class="p1-hero">
              <img src="${esc(l.image)}" alt="${esc(l.name)}" />
              <div class="p1-hero-scrim"></div>
              <div class="p1-badge">${esc(modeBadge)} &middot; ${esc(l.asset_class)}</div>
              <div class="p1-headline-bar">
                <div>
                  <h1 class="p1-headline">${esc(l.name)}</h1>
                  <div style="font-size:0.78rem;color:rgba(255,255,255,0.82);margin-top:2px">${esc(l.banner_strip || l.tagline || "")}</div>
                </div>
                <div style="text-align:right">
                  <div class="p1-price-tag">${esc(l.price_main)}</div>
                  <div style="font-size:0.71rem;color:rgba(255,255,255,0.75)">${esc(l.price_sub)}</div>
                </div>
              </div>
            </div>

            <div class="p1-grid">
              <div class="flyer-box">
                <div class="box-heading">Property Highlights</div>
                <ul class="gold-list">
                  ${(l.highlights || []).slice(0, 5).map((h) => `<li>${esc(h)}</li>`).join("")}
                </ul>
              </div>

              <div class="flyer-box white">
                <div class="box-heading">The Property &amp; HCAD Specs</div>
                <table class="kv-table">
                  <tbody>
                    ${specs.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}
                  </tbody>
                </table>
              </div>

              <div class="flyer-box">
                <div class="box-heading">Demographics (1 / 3 / 5 Mi)</div>
                <table class="ring-table">
                  <thead><tr><th>Metric</th><th>1 MI</th><th>3 MI</th><th>5 MI</th></tr></thead>
                  <tbody>
                    <tr>
                      <td>Population</td>
                      <td>${Number(dm.pop_1mi || 0).toLocaleString("en-US")}</td>
                      <td>${Number(dm.pop_3mi || 0).toLocaleString("en-US")}</td>
                      <td>${Number(dm.pop_5mi || 0).toLocaleString("en-US")}</td>
                    </tr>
                    <tr>
                      <td>Households</td>
                      <td>${Number(dm.hh_1mi || 0).toLocaleString("en-US")}</td>
                      <td>${Number(dm.hh_3mi || 0).toLocaleString("en-US")}</td>
                      <td>${Number(dm.hh_5mi || 0).toLocaleString("en-US")}</td>
                    </tr>
                    <tr>
                      <td>Avg. Income</td>
                      <td>$${Math.round(Number(dm.income_1mi || 0) / 1000)}K</td>
                      <td>$${Math.round(Number(dm.income_3mi || 0) / 1000)}K</td>
                      <td>$${Math.round(Number(dm.income_5mi || 0) / 1000)}K</td>
                    </tr>
                  </tbody>
                </table>
                <div style="margin-top:0.6rem;font-size:0.75rem;font-weight:600;color:var(--charcoal)">
                  3-Mi Daytime Employment: ${Number(dm.daytime_emp_3mi || 0).toLocaleString("en-US")}
                </div>
                <div style="margin-top:0.3rem;font-size:0.71rem;color:var(--muted)">
                  ${esc(l.traffic_vpd || "")}
                </div>
                <div style="margin-top:auto;padding-top:0.5rem;font-size:0.66rem;color:var(--muted)">
                  Source: ${esc(dm.source_citation || "U.S. Census ACS 5-Yr Estimates")}
                </div>
              </div>
            </div>
          </div>
          ${renderFooter(firm, primary, secondary, j.is_demo)}
        </article>

        <!-- ==================== PAGE 2: PHOTOGRAPHY & SUITE / ROLL SCHEDULE ==================== -->
        <article class="sheet" id="flyer-page-2">
          ${renderHeader(l, "THE PROPERTY & SCHEDULE", 2)}
          <div class="sheet-body">
            <div class="p2-photos">
              <div class="captioned-photo">
                <img src="${esc(ph1.url)}" alt="${esc(ph1.caption)}" />
                <div class="photo-cap">${esc(ph1.caption)}</div>
              </div>
              <div class="p2-photo-stack">
                <div class="captioned-photo">
                  <img src="${esc(ph2.url)}" alt="${esc(ph2.caption)}" />
                  <div class="photo-cap">${esc(ph2.caption)}</div>
                </div>
                <div class="captioned-photo">
                  <img src="${esc(ph3.url)}" alt="${esc(ph3.caption)}" />
                  <div class="photo-cap">${esc(ph3.caption)}</div>
                </div>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1.35fr 1fr;gap:1rem;flex:1">
              <div class="flyer-box white">
                <div class="box-heading">${l.listing_type === "for_sale" ? "Investment Tenancy & Offering Schedule (Reported)" : "Available Suites & Space Schedule (Reported)"}</div>
                <table class="schedule-table">
                  <thead><tr><th>Suite / Component</th><th>Area (SF)</th><th>Asking Terms</th><th>Use &amp; Availability</th></tr></thead>
                  <tbody>
                    ${(l.suites || [])
                      .slice(0, 5)
                      .map(
                        (s) => `<tr>
                          <td><strong>${esc(s.suite)}</strong></td>
                          <td>${Number(s.sf || 0).toLocaleString("en-US")} SF</td>
                          <td>${esc(s.rate_label)}</td>
                          <td>${esc(s.space_type)} &middot; ${esc(s.availability)}</td>
                        </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>

              <div class="flyer-box">
                <div class="box-heading">Harris County (HCAD) Certified Roll</div>
                <div style="font-size:0.74rem;margin-bottom:0.45rem;color:var(--charcoal)">
                  <strong>Record:</strong> <span style="font-family:var(--mono)">${esc(l.record_id || "—")}</span>
                  ${parcel?.apn ? ` &middot; <strong>APN:</strong> <span style="font-family:var(--mono)">${esc(parcel.apn)}</span>` : ""}
                </div>
                ${
                  rollVals.length
                    ? `<table class="schedule-table">
                        <thead><tr><th>Year</th><th>Land</th><th>Impr.</th><th>Total Roll</th></tr></thead>
                        <tbody>
                          ${rollVals
                            .map(
                              (rv) => `<tr>
                                <td><strong>${esc(rv.tax_year)}</strong></td>
                                <td>${rv.land === null && rv.improvement === null && rv.total !== null ? '<span style="color:var(--muted);font-size:0.7rem">Combined</span>' : fmtUsd(rv.land)}</td>
                                <td>${rv.land === null && rv.improvement === null && rv.total !== null ? '<span style="color:var(--muted);font-size:0.7rem">Roll</span>' : fmtUsd(rv.improvement)}</td>
                                <td><strong>${fmtUsd(rv.total)}</strong></td>
                              </tr>`,
                            )
                            .join("")}
                        </tbody>
                      </table>`
                    : `<div style="font-size:0.76rem;color:var(--muted)">Public appraisal roll matched via FactLot Registry.</div>`
                }
                <div style="margin-top:auto;padding-top:0.45rem;font-size:0.67rem;color:var(--muted)">
                  Public-record county figures are separated from broker-reported asking rates and NOI.
                </div>
              </div>
            </div>
          </div>
          ${renderFooter(firm, primary, secondary, j.is_demo)}
        </article>

        <!-- ==================== PAGE 3: TRADE AREA MAP & NEARBY ANCHORS ==================== -->
        <article class="sheet" id="flyer-page-3">
          ${renderHeader(l, "TRADE AREA & CORRIDORS", 3)}
          <div class="sheet-body">
            <div class="p3-map-wrap">
              ${buildTradeAreaSvg(l)}
              <div class="map-overlay-card map-overlay-top">
                <div class="overlay-title">Nearby Anchors &amp; Corridors</div>
                ${(l.nearby_anchors || [])
                  .slice(0, 5)
                  .map(
                    (a) => `<div class="anchor-row">
                      <div class="anchor-num">${esc(a.rank)}</div>
                      <div>
                        <div style="font-weight:600;color:#fff">${esc(a.name)} <span style="color:var(--gold)">(${esc(a.distance_mi)} mi)</span></div>
                        <div style="font-size:0.68rem;color:rgba(255,255,255,0.68)">${esc(a.category)} &middot; ${esc(a.corridor)}</div>
                      </div>
                    </div>`,
                  )
                  .join("")}
              </div>

              <div class="map-overlay-card map-overlay-bottom">
                <div class="overlay-title">Trade-Area Ring Summary</div>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0.45rem;font-size:0.74rem;text-align:center">
                  <div style="padding:0.35rem;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1)">
                    <div style="color:var(--gold);font-weight:700">1 MILE</div>
                    <div style="margin-top:2px">${Number(dm.pop_1mi || 0).toLocaleString("en-US")} pop</div>
                    <div style="font-size:0.68rem;color:rgba(255,255,255,0.75)">$${Math.round(Number(dm.income_1mi || 0) / 1000)}K HH Inc</div>
                  </div>
                  <div style="padding:0.35rem;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1)">
                    <div style="color:var(--gold);font-weight:700">3 MILES</div>
                    <div style="margin-top:2px">${Number(dm.pop_3mi || 0).toLocaleString("en-US")} pop</div>
                    <div style="font-size:0.68rem;color:rgba(255,255,255,0.75)">$${Math.round(Number(dm.income_3mi || 0) / 1000)}K HH Inc</div>
                  </div>
                  <div style="padding:0.35rem;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1)">
                    <div style="color:var(--gold);font-weight:700">5 MILES</div>
                    <div style="margin-top:2px">${Number(dm.pop_5mi || 0).toLocaleString("en-US")} pop</div>
                    <div style="font-size:0.68rem;color:rgba(255,255,255,0.75)">$${Math.round(Number(dm.income_5mi || 0) / 1000)}K HH Inc</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          ${renderFooter(firm, primary, secondary, j.is_demo)}
        </article>

        <!-- ==================== PAGE 4: COMPLETED 2026 TREC FORM IABS 1-2 ==================== -->
        <article class="sheet sheet-portrait" id="flyer-page-4">
          ${renderHeader(l, "TREC FORM IABS 1-2", 4)}
          <div class="iabs-body">
            <div style="display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #0f172a;padding-bottom:0.5rem;margin-bottom:0.75rem">
              <div>
                <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;color:#475569">Texas Real Estate Commission &middot; Effective Jan 1, 2026 (SB 1968)</div>
                <h1 style="font-family:var(--serif);font-size:1.55rem;margin:2px 0 0">Information About Brokerage Services</h1>
              </div>
              <div style="font-family:var(--mono);font-size:0.75rem;font-weight:600">IABS 1-2</div>
            </div>
            <p style="font-weight:600;background:#f8fafc;border-left:3px solid #0f172a;padding:0.5rem 0.75rem">
              Texas law requires all license holders to give the following information about brokerage services to prospective buyers, tenants, sellers, and landlords.
            </p>
            <h2>Types of Real Estate License Holders</h2>
            <ul>
              <li><strong>A BROKER</strong> is responsible for all brokerage activities, including acts performed by sales agents sponsored by the broker.</li>
              <li><strong>A SALES AGENT</strong> must be sponsored by a broker and works with clients on behalf of the broker.</li>
            </ul>
            <h2>A Broker’s Minimum Duties Required by Law</h2>
            <ul>
              <li>Put the interests of the client above all others, including the broker’s own interests;</li>
              <li>Inform the client of any material information about the property or transaction received by the broker;</li>
              <li>Answer the client’s questions and present any offer to or counter-offer from the client; and</li>
              <li>Treat all parties to a real estate transaction honestly and fairly.</li>
            </ul>
            <h2>Representation &amp; Showing Property Without Representation (SB 1968)</h2>
            <p><strong>AS AGENT FOR OWNER (SELLER/LANDLORD):</strong> The broker becomes the property owner’s agent through a written listing or management agreement and owes fiduciary duties to the owner. Broker fees are not set by law and are fully negotiable.</p>
            <p><strong>AS AGENT FOR BUYER/TENANT:</strong> The broker becomes the buyer/tenant’s agent through a written representation agreement. Broker fees are not set by law and are fully negotiable.</p>
            <p><strong>SHOWING PROPERTY WITHOUT REPRESENTATION (SB 1968):</strong> A license holder may show real property to an unrepresented prospective buyer or tenant without representing that party provided the license holder discloses any owner representation, provides no opinions or advice to the unrepresented party, and delivers this notice.</p>
            <p><strong>AS AGENT FOR BOTH — INTERMEDIARY:</strong> Requires signed written consent of both parties under Tex. Occ. Code §§1101.559–1101.560.</p>

            <table class="iabs-grid">
              <thead>
                <tr><th>Role</th><th>Licensed Name</th><th>TREC License #</th><th>Email</th><th>Phone</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td>Licensed Broker / Firm</td>
                  <td><strong>${esc(firm.name)}</strong></td>
                  <td>${esc(firm.trec_broker_license)}</td>
                  <td>${esc(primary.email)}</td>
                  <td>${esc(firm.phone)}</td>
                </tr>
                <tr>
                  <td>Designated Broker of Firm</td>
                  <td><strong>Jordan Vance</strong></td>
                  <td>${esc(firm.trec_broker_license)}</td>
                  <td>jvance@${esc(firm.domain)}</td>
                  <td>${esc(firm.phone)}</td>
                </tr>
                <tr>
                  <td>Licensed Supervisor</td>
                  <td><strong>Jordan Vance</strong></td>
                  <td>${esc(firm.trec_broker_license)}</td>
                  <td>jvance@${esc(firm.domain)}</td>
                  <td>${esc(firm.phone)}</td>
                </tr>
                <tr>
                  <td>Sales Agent / Listing Associate</td>
                  <td><strong>${esc(primary.name)}</strong></td>
                  <td>${esc(primary.license_number)}</td>
                  <td>${esc(primary.email)}</td>
                  <td>${esc(primary.phone || firm.phone)}</td>
                </tr>
              </tbody>
            </table>
            <div style="margin-top:0.85rem;font-size:0.72rem;color:#475569;display:flex;justify-content:space-between;flex-wrap:wrap;gap:0.5rem">
              <span>Regulated by the Texas Real Estate Commission (www.trec.texas.gov)</span>
              <a href="${esc(j.links?.iabs_url || firm.trec_iabs_url)}" target="_blank" rel="noopener" style="color:#0f172a;font-weight:600">Open Standalone Full-Text TREC IABS 1-2 &rarr;</a>
            </div>
          </div>
          ${renderFooter(firm, primary, secondary, j.is_demo)}
        </article>
      `;
    } catch (e) {
      root.innerHTML = `<div style="background:#fff;padding:2.5rem;border-radius:8px;text-align:center"><h2>Error Loading Brochure</h2><p>${esc(e.message)}</p></div>`;
    }
  }

  init();
})();
