/**
 * Adaptive Commercial Property Page Controller (`flagship`, `for_lease`, `for_sale`)
 * Modeled on `crecotx.com/8000-fair-oaks-pkwy` & `/listings/<slug>` and wired into FactLot Deal OS.
 * Strict CSP (`script-src 'self'`) compliant.
 */
(() => {
  const COMPARE_STORAGE_KEY = "factlot_property_compare_v1";
  const UNLOCK_STORAGE_KEY = "factlot_unlocked_flyers_v1";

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

  function initials(name) {
    return (
      String(name || "FL")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || "")
        .join("") || "FL"
    );
  }

  function getCompareList() {
    try {
      return JSON.parse(sessionStorage.getItem(COMPARE_STORAGE_KEY) || "[]");
    } catch {
      return [];
    }
  }

  function toggleCompare(slug) {
    const cur = getCompareList();
    const next = cur.includes(slug) ? cur.filter((x) => x !== slug) : [...cur.slice(-2), slug];
    sessionStorage.setItem(COMPARE_STORAGE_KEY, JSON.stringify(next));
    return next.includes(slug);
  }

  function isFlyerUnlocked(slug) {
    try {
      const arr = JSON.parse(sessionStorage.getItem(UNLOCK_STORAGE_KEY) || "[]");
      return Array.isArray(arr) && arr.includes(slug);
    } catch {
      return false;
    }
  }

  function markFlyerUnlocked(slug) {
    try {
      const arr = JSON.parse(sessionStorage.getItem(UNLOCK_STORAGE_KEY) || "[]");
      if (!arr.includes(slug)) arr.push(slug);
      sessionStorage.setItem(UNLOCK_STORAGE_KEY, JSON.stringify(arr));
    } catch {
      // ignore
    }
  }

  let currentData = null;
  let propMap = null;
  let currentMapDark = false;

  function openOrGateFlyer(preferRawPdf = false) {
    if (!currentData) return;
    const l = currentData.listing;
    const targetUrl = preferRawPdf
      ? currentData.links?.flyer_pdf_url
      : currentData.links?.flyer_print_url;
    if (l.flyer_email_gated && !isFlyerUnlocked(l.slug)) {
      const modal = document.getElementById("flyer-gate-modal");
      modal.dataset.targetUrl = targetUrl;
      modal.classList.add("open");
      return;
    }
    window.open(targetUrl, "_blank", "noopener");
  }

  document.getElementById("hdr-flyer-btn")?.addEventListener("click", () => openOrGateFlyer(false));
  document.getElementById("btn-close-flyer-gate")?.addEventListener("click", () => {
    document.getElementById("flyer-gate-modal")?.classList.remove("open");
  });
  document.getElementById("btn-cancel-flyer-gate")?.addEventListener("click", () => {
    document.getElementById("flyer-gate-modal")?.classList.remove("open");
  });

  document.getElementById("flyer-gate-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentData) return;
    const fd = new FormData(e.currentTarget);
    const fb = document.getElementById("flyer-gate-feedback");
    fb.style.display = "block";
    fb.style.color = "var(--muted)";
    fb.textContent = "Registering with listing advisor & unlocking 4-page brochure…";

    const slug = currentData.listing.slug;
    const orgQ = currentData.org_slug && !currentData.is_demo ? `?org=${encodeURIComponent(currentData.org_slug)}` : "";
    const modal = document.getElementById("flyer-gate-modal");
    const targetUrl = modal.dataset.targetUrl || currentData.links?.flyer_print_url;

    try {
      const res = await fetch(`/api/v1/broker/public-site/listings/${encodeURIComponent(slug)}/deal-flow${orgQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action_kind: "flyer_unlock",
          name: fd.get("name"),
          email: fd.get("email"),
          company: fd.get("company"),
        }),
      });
      const j = await res.json().catch(() => ({}));
      markFlyerUnlocked(slug);
      if (res.status === 403 && j.code === "DEMO_READ_ONLY") {
        fb.style.color = "var(--gold-dark)";
        fb.textContent = "Demo Sandbox (Read-Only): Live workspace persists CRM lead — opening sample 4-page Offering Flyer preview.";
      } else if (!res.ok || !j.ok) {
        fb.style.color = "#dc2626";
        fb.textContent = j.error || "Unable to register unlock.";
        return;
      } else {
        fb.style.color = "var(--verified)";
        fb.textContent = "✓ Registered in Broker CRM & unlocked 4-page Offering Flyer!";
      }
      setTimeout(() => {
        modal.classList.remove("open");
        window.open(targetUrl, "_blank", "noopener");
      }, 450);
    } catch (err) {
      fb.style.color = "#dc2626";
      fb.textContent = err.message;
    }
  });

  function buildMapStyle(dark) {
    return {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "&copy; OpenStreetMap contributors",
        },
      },
      layers: [
        {
          id: "osm-base",
          type: "raster",
          source: "osm",
          paint: dark
            ? { "raster-saturation": -0.75, "raster-brightness-max": 0.48, "raster-contrast": 0.22 }
            : { "raster-saturation": -0.35, "raster-brightness-max": 0.98 },
        },
      ],
    };
  }

  function mountTradeAreaMap(listing) {
    const container = document.getElementById("prop-map-canvas");
    if (!container || !window.maplibregl) return;
    const lng = Number(listing.lng ?? -95.4568);
    const lat = Number(listing.lat ?? 29.7512);

    propMap = new window.maplibregl.Map({
      container,
      style: buildMapStyle(currentMapDark),
      center: [lng, lat],
      zoom: 12.4,
    });
    propMap.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), "top-right");

    const subjEl = document.createElement("div");
    subjEl.style.cssText =
      "width:22px;height:22px;border-radius:50%;background:#c5a55a;border:3px solid #1a1917;box-shadow:0 4px 12px rgba(0,0,0,0.4);cursor:pointer";
    new window.maplibregl.Marker({ element: subjEl })
      .setLngLat([lng, lat])
      .setPopup(new window.maplibregl.Popup({ offset: 14 }).setHTML(`<strong>${esc(listing.name)}</strong><br/>${esc(listing.address)}`))
      .addTo(propMap);

    (listing.nearby_anchors || []).slice(0, 5).forEach((anc) => {
      const alng = lng + (typeof anc.dx === "number" ? anc.dx : 0.2) * 0.045;
      const alat = lat + (typeof anc.dy === "number" ? anc.dy : 0.15) * 0.038;
      const pin = document.createElement("div");
      pin.style.cssText =
        "width:22px;height:22px;border-radius:50%;background:#1a1917;color:#c5a55a;border:1.5px solid #c5a55a;display:grid;place-items:center;font-size:11px;font-weight:700;cursor:pointer";
      pin.textContent = String(anc.rank);
      new window.maplibregl.Marker({ element: pin })
        .setLngLat([alng, alat])
        .setPopup(new window.maplibregl.Popup({ offset: 12 }).setHTML(`<strong>#${esc(anc.rank)} ${esc(anc.name)}</strong><br/>${esc(anc.distance_mi)} mi &middot; ${esc(anc.category)}`))
        .addTo(propMap);
    });
  }

  function renderAdvisorRow(adv, firmPhone) {
    if (!adv) return "";
    const avatar = adv.photo_url
      ? `<img class="adv-avatar" src="${esc(adv.photo_url)}" alt="${esc(adv.name)}" />`
      : `<div class="adv-avatar">${esc(initials(adv.name))}</div>`;
    return `
      <div class="advisor-row">
        ${avatar}
        <div style="min-width:0">
          <div style="font-weight:700;font-size:0.95rem;color:var(--charcoal)">${esc(adv.name)}</div>
          <div style="font-size:0.77rem;color:var(--muted)">${esc(adv.title)}</div>
          <div style="font-family:var(--mono);font-size:0.7rem;color:var(--gold-dark);margin-top:2px">${esc(adv.license_number)}</div>
          <div style="font-size:0.78rem;margin-top:4px;display:flex;gap:0.65rem;flex-wrap:wrap">
            <a href="tel:${esc((adv.phone || firmPhone).replace(/[^0-9+]/g, ""))}" style="font-weight:600;color:var(--charcoal)">${esc(adv.phone || firmPhone)}</a>
            <a href="mailto:${esc(adv.email)}" style="color:var(--gold-dark);text-decoration:underline">${esc(adv.email)}</a>
          </div>
        </div>
      </div>`;
  }

  function renderPage(data) {
    currentData = data;
    const l = data.listing;
    const firm = data.firm;
    const parcel = data.parcel_snapshot;
    const primary = data.primary_advisor;
    const secondary = data.secondary_advisor;
    const dm = l.demographics || {};
    const isFlagship = l.page_mode === "flagship";
    const isSale = l.listing_type === "for_sale" || l.page_mode === "for_sale";

    document.title = `${l.name} — ${firm.name} | Greater Houston CRE`;
    const ldEl = document.getElementById("prop-jsonld");
    if (ldEl && data.json_ld) ldEl.textContent = JSON.stringify(data.json_ld);

    if (data.is_demo) {
      document.getElementById("demo-banner").style.display = "block";
      document.getElementById("demo-firm-span").textContent = `${firm.name} · ${firm.trec_broker_license}`;
    }
    document.getElementById("hdr-monogram").textContent = initials(firm.name);
    document.getElementById("hdr-firm-name").textContent = firm.name;
    document.getElementById("hdr-firm-lic").textContent = `${firm.trec_broker_license} · Greater Houston`;
    document.getElementById("hdr-phone").textContent = firm.phone;
    document.getElementById("hdr-phone").href = `tel:${firm.phone.replace(/[^0-9+]/g, "")}`;
    document.getElementById("hdr-flyer-btn").textContent = l.flyer_email_gated ? "Unlock 4-Page Flyer" : "Download 4-Page Flyer";

    const dirUrl = data.links?.listings_directory_url || (data.org_slug && !data.is_demo ? `/listings?org=${encodeURIComponent(data.org_slug)}` : "/listings");
    const relOrgSuffix = data.org_slug && !data.is_demo ? `?org=${encodeURIComponent(data.org_slug)}` : "";
    if (document.getElementById("hdr-brand-link")) document.getElementById("hdr-brand-link").href = dirUrl;
    if (document.getElementById("hdr-all-props-link")) document.getElementById("hdr-all-props-link").href = dirUrl;
    if (document.getElementById("ft-all-props-link")) document.getElementById("ft-all-props-link").href = dirUrl;

    document.getElementById("ft-firm-name").textContent = firm.name;
    document.getElementById("ft-firm-addr").textContent = `${firm.office_address} · ${firm.phone}`;
    document.getElementById("ft-iabs").href = data.links?.iabs_url || firm.trec_iabs_url;
    document.getElementById("ft-cpn").href = firm.trec_cpn_url;

    const modeBadgeText = isFlagship ? "FLAGSHIP SHOWCASE" : isSale ? "INVESTMENT SALE" : "FOR LEASE";
    const inCompare = getCompareList().includes(l.slug);

    // Hero CTAs adapt to Flagship vs Sale vs Lease
    let heroCtasHtml = "";
    if (isFlagship && Array.isArray(l.flagship_components) && l.flagship_components.length >= 2) {
      heroCtasHtml = `
        <a class="btn-pill btn-gold" href="#components">${esc(l.flagship_components[0].space_category || "Retail Bays")}</a>
        <a class="btn-pill btn-white" href="#spotlights">${esc(l.flagship_components[l.flagship_components.length - 1].space_category || "Executive Suites")}</a>
        <button class="btn-pill btn-outline-glass" type="button" data-open-flyer="print">Download 4-Page Flyer</button>
        <button class="btn-pill btn-outline-glass" type="button" id="btn-hero-compare">${inCompare ? "✓ In Compare Tray" : "+ Add to Compare"}</button>`;
    } else if (isSale) {
      heroCtasHtml = `
        <a class="btn-pill btn-gold" href="#inquire" data-switch-deal-tab="submit_loi">Submit Purchase LOI &rarr;</a>
        <button class="btn-pill btn-white" type="button" data-open-flyer="print">${l.flyer_email_gated ? "Unlock 4-Page Offering Flyer" : "Download 4-Page Offering Flyer"}</button>
        ${data.links?.sealed_packet_url ? `<a class="btn-pill btn-outline-glass" href="${esc(data.links.sealed_packet_url)}">Open Sealed Offering Packet &#128274;</a>` : ""}
        <button class="btn-pill btn-outline-glass" type="button" id="btn-hero-compare">${inCompare ? "✓ In Compare Tray" : "+ Add to Compare"}</button>`;
    } else {
      heroCtasHtml = `
        <a class="btn-pill btn-gold" href="#inquire">Schedule Site Tour &rarr;</a>
        <a class="btn-pill btn-white" href="#spaces">View Available Suites</a>
        <button class="btn-pill btn-outline-glass" type="button" data-open-flyer="print">Download 4-Page Flyer</button>
        ${data.links?.sealed_packet_url ? `<a class="btn-pill btn-outline-glass" href="${esc(data.links.sealed_packet_url)}">Sealed FactLot Packet &#8599;</a>` : ""}
        <button class="btn-pill btn-outline-glass" type="button" id="btn-hero-compare">${inCompare ? "✓ In Compare Tray" : "+ Add to Compare"}</button>`;
    }

    // 6-Tile Specs / Investment KPI Bar
    const im = l.investment_metrics;
    const kpiTiles = isSale && im
      ? [
          ["Asking Price (Reported)", im.asking_price_dollars ? fmtUsd(im.asking_price_dollars) : l.price_main, "Seller's Exclusive Guidance"],
          ["Price / Gross SF", im.price_psf_dollars ? `$${im.price_psf_dollars.toFixed(2)} / SF` : "—", `${Number(l.building_sf_num || 0).toLocaleString("en-US")} Gross SF`],
          ["Reported Cap Rate", im.cap_rate_pct ? `${im.cap_rate_pct.toFixed(2)}%` : "Call", im.lease_structure || "NNN"],
          ["Year-1 In-Place NOI", im.in_place_noi_dollars ? fmtUsd(im.in_place_noi_dollars) : "—", im.annual_escalation_pct ? `+${im.annual_escalation_pct}% Annual Escalations` : "Reported Schedule"],
          ["Occupancy & WALT", `${im.occupancy_pct ?? 100}% Leased`, im.walt_years ? `${im.walt_years} Yrs Remaining WALT` : "Stabilized"],
          ["2026 HCAD Certified Roll", parcel?.latest_total_value ? fmtUsd(parcel.latest_total_value) : "Matched", `Public Record · ${l.record_id || ""}`],
        ]
      : [
          ["Available Space", l.sf || "Flexible", l.area_basis ? `${l.area_basis} basis` : "Immediate / Flexible"],
          ["Asking Lease Rate", l.price_main, "Broker Reported Terms"],
          ["Building Total SF", l.building_sf_num ? `${Number(l.building_sf_num).toLocaleString("en-US")} SF` : l.sf, "HCAD Public Record"],
          ["Land / Lot Area", l.lot_acres ? `${l.lot_acres} Acres` : "Urban Site", parcel?.apn ? `APN ${parcel.apn}` : "Harris County"],
          ["Year Built", l.year_built_num ? String(l.year_built_num) : l.spec2_val || "—", "HCAD Vintage"],
          ["Clear Height / Parking", l.clear_height || l.parking_ratio || l.spec3_val || "On-Site", l.dock_doors || "Full Corridor Access"],
        ];

    // Flagship Multi-Component Section ("The Property" + Spotlights, modeled directly on 8000 Fair Oaks Pkwy)
    const flagshipComponents = Array.isArray(l.flagship_components) ? l.flagship_components : [];
    const flagshipPropertySection =
      isFlagship && flagshipComponents.length
        ? `
        <section class="sec sec-cream" id="components">
          <div class="container">
            <div class="sec-header-center">
              <div class="overline">THE PROPERTY</div>
              <h2 class="sec-title">${flagshipComponents.length} distinct commercial spaces, one premier ${esc(l.submarket)} address.</h2>
              <p class="sec-lead">${esc(l.description)}</p>
            </div>
            <div class="comp-cards-3">
              ${flagshipComponents
                .map(
                  (fc) => `
                <article class="comp-card">
                  <img src="${esc(fc.image)}" alt="${esc(fc.title)}" />
                  <div class="comp-card-body">
                    <div class="comp-badge">${esc(fc.badge)}</div>
                    <h3>${esc(fc.title)}</h3>
                    <div class="comp-sub">${esc(fc.subtitle)}</div>
                    <p class="comp-desc">${esc(fc.description)}</p>
                    <button type="button" class="btn-pill btn-dark" data-select-space="${esc(fc.space_category)}">${esc(fc.cta_label)} &rarr;</button>
                  </div>
                </article>`,
                )
                .join("")}
            </div>
          </div>
        </section>`
        : "";

    const flagshipSpotlightsHtml =
      isFlagship && flagshipComponents.length >= 2
        ? `
        <section class="sec sec-cream" id="spotlights">
          <div class="container" style="display:grid;gap:3.25rem">
            <div class="spotlight-split">
              <div>
                <div class="overline">${esc(flagshipComponents[0].badge)}</div>
                <h2 class="sec-title">${esc(flagshipComponents[0].title)}</h2>
                <p style="color:var(--ink-soft);margin:0 0 0.85rem">${esc(flagshipComponents[0].description)}</p>
                <div style="font-size:0.76rem;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;color:var(--gold-dark)">Strong fits include:</div>
                <div class="fits-pills">
                  ${(l.strong_fits || []).map((f) => `<span class="fit-pill">${esc(f)}</span>`).join("")}
                </div>
                <button type="button" class="btn-pill btn-dark" data-select-space="${esc(flagshipComponents[0].space_category)}">${esc(flagshipComponents[0].cta_label)} &rarr;</button>
              </div>
              <div class="spotlight-box-dark">
                <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:var(--gold)">What We Offer Occupiers</div>
                <h3 style="font-family:var(--serif);font-size:1.75rem;margin:0.3rem 0 0.5rem">Architectural presence &amp; turnkey infrastructure</h3>
                <ul class="gold-bullets">
                  ${(flagshipComponents[0].bullets || []).map((b) => `<li>${esc(b)}</li>`).join("")}
                </ul>
              </div>
            </div>

            <div class="spotlight-split">
              <div class="spotlight-box-cream">
                <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:var(--gold-dark)">What’s Included</div>
                <h3 style="font-family:var(--serif);font-size:1.75rem;margin:0.3rem 0 0.5rem">${esc(flagshipComponents[flagshipComponents.length - 1].subtitle)}</h3>
                <ul class="gold-bullets">
                  ${(flagshipComponents[flagshipComponents.length - 1].bullets || []).map((b) => `<li>${esc(b)}</li>`).join("")}
                </ul>
              </div>
              <div>
                <div class="overline">${esc(flagshipComponents[flagshipComponents.length - 1].badge)}</div>
                <h2 class="sec-title">${esc(flagshipComponents[flagshipComponents.length - 1].title)}</h2>
                <p style="color:var(--ink-soft);margin:0 0 1.25rem">${esc(flagshipComponents[flagshipComponents.length - 1].description)}</p>
                <button type="button" class="btn-pill btn-dark" data-select-space="${esc(flagshipComponents[flagshipComponents.length - 1].space_category)}">${esc(flagshipComponents[flagshipComponents.length - 1].cta_label)} &rarr;</button>
              </div>
            </div>
          </div>
        </section>`
        : "";

    // Why Cards / Highlights Section
    const whySectionHtml = `
      <section class="sec sec-white" id="overview">
        <div class="container">
          <div style="margin-bottom:2.5rem">
            <div class="specs-bar">
              ${kpiTiles
                .map(
                  ([lbl, val, note]) => `
                <div class="spec-tile">
                  <div class="spec-lbl">${esc(lbl)}</div>
                  <div class="spec-val">${esc(val)}</div>
                  <div class="spec-note">${esc(note)}</div>
                </div>`,
                )
                .join("")}
            </div>
          </div>

          <div class="sec-header-center">
            <div class="overline">WHY ${esc(l.name.toUpperCase())}</div>
            <h2 class="sec-title">An institutional ${esc(l.submarket)} address backed by verifiable county &amp; trade-area facts.</h2>
            <p class="sec-lead">${esc(l.description)}</p>
          </div>

          <div class="why-grid">
            ${(l.why_cards || [])
              .slice(0, 4)
              .map(
                (w, idx) => `
              <div class="why-card">
                <div class="why-icon">0${idx + 1}</div>
                <div>
                  <h3>${esc(w.title)}</h3>
                  <p>${esc(w.body)}</p>
                </div>
              </div>`,
              )
              .join("")}
          </div>

          ${
            !isFlagship
              ? `<div style="margin-top:2rem;display:grid;grid-template-columns:1.2fr 0.8fr;gap:1.25rem" class="why-grid">
                  <div class="why-card" style="display:block">
                    <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:var(--gold-dark)">Key Offering Highlights</div>
                    <ul class="gold-bullets">
                      ${(l.highlights || []).map((h) => `<li>${esc(h)}</li>`).join("")}
                    </ul>
                  </div>
                  <div class="why-card" style="display:block">
                    <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:var(--gold-dark)">${isSale ? "Target Buyer Profiles" : "Strong Occupier Fits"}</div>
                    <div class="fits-pills" style="margin-bottom:0.75rem">
                      ${(l.strong_fits || []).map((f) => `<span class="fit-pill">${esc(f)}</span>`).join("")}
                    </div>
                    <div style="font-size:0.8rem;color:var(--muted)"><strong>Deed / Zoning:</strong> ${esc(l.zoning_or_restrictions || "Commercial Corridor")}</div>
                  </div>
                </div>`
              : ""
          }
        </div>
      </section>`;

    // Asymmetric Site-Shot Photo Gallery
    const galleryItems = Array.isArray(l.gallery) && l.gallery.length ? l.gallery : [{ url: l.image, caption: l.name, span_wide: true }];
    const galleryHtml = `
      <section class="sec sec-cream" id="gallery">
        <div class="container">
          <div class="sec-header-center">
            <div class="overline">A LOOK AROUND</div>
            <h2 class="sec-title">Site-shot tour &amp; architectural context.</h2>
            <p class="sec-lead">High-resolution property imagery paired with downloadable 4-page print sheets.</p>
          </div>
          <div class="gallery-grid">
            ${galleryItems
              .map(
                (g, idx) => `
              <figure class="gal-item ${g.span_wide || idx === 0 ? "wide" : ""}" style="margin:0">
                <img src="${esc(g.url)}" alt="${esc(g.caption)}" />
                <figcaption class="gal-cap">${esc(g.caption)}</figcaption>
              </figure>`,
              )
              .join("")}
          </div>
        </div>
      </section>`;

    // Suites / Tenancy & Live 5-Year HCAD Certified Roll Section
    const rawRollList = Array.isArray(parcel?.values) ? parcel.values : [];
    const marketRollList = rawRollList.filter((v) => String(v.value_type || "").toLowerCase() === "market");
    const seenRollYrs = new Set();
    const rollRows = (marketRollList.length ? marketRollList : rawRollList)
      .filter((v) => {
        if (!v.tax_year || seenRollYrs.has(v.tax_year)) return false;
        seenRollYrs.add(v.tax_year);
        return true;
      })
      .slice(0, 5);
    const spacesAndRollHtml = `
      <section class="sec sec-white" id="spaces">
        <div class="container" style="display:grid;gap:2rem">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:1rem;flex-wrap:wrap;margin-bottom:1rem">
              <div>
                <div class="overline">${isSale ? "TENANCY & INCOME SCHEDULE" : "AVAILABLE SUITES & SPACE SCHEDULE"}</div>
                <h2 class="sec-title" style="margin-bottom:0">${isSale ? "Single-Tenant / Rent-Roll Summary" : "Current Space Availability"}</h2>
              </div>
              <button type="button" class="btn-pill btn-outline-dark" data-open-flyer="pdf">Download Raw 4-Page PDF (.pdf) &#8599;</button>
            </div>
            <div class="table-card" style="overflow-x:auto">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Suite / Building</th>
                    <th>Area (SF)</th>
                    <th>Asking Rate / Terms (Reported)</th>
                    <th>Configuration &amp; Availability</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${(l.suites || [])
                    .map(
                      (s) => `
                    <tr>
                      <td>
                        <strong>${esc(s.suite)}</strong>
                        ${s.floor_or_building ? `<div style="font-size:0.75rem;color:var(--muted)">${esc(s.floor_or_building)}</div>` : ""}
                      </td>
                      <td style="font-family:var(--mono);font-weight:600">${Number(s.sf || 0).toLocaleString("en-US")} SF</td>
                      <td style="font-weight:600">${esc(s.rate_label)}</td>
                      <td>
                        <div>${esc(s.space_type)}</div>
                        <div style="font-size:0.75rem;color:var(--muted)">${esc(s.availability)}${s.notes ? ` · ${esc(s.notes)}` : ""}</div>
                      </td>
                      <td><span class="status-tag ${s.status === "available" ? "status-available" : "status-leased"}">${esc(s.status)}</span></td>
                      <td>
                        ${
                          s.status === "available"
                            ? `<button type="button" class="btn-pill btn-dark" style="padding:0.38rem 0.8rem;font-size:0.73rem" data-inquire-suite="${esc(s.suite)}" data-inquire-sf="${esc(s.sf)}">Tour / Proposal &rarr;</button>`
                            : `<span style="font-size:0.75rem;color:var(--muted)">In-Place</span>`
                        }
                      </td>
                    </tr>`,
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
          </div>

          <!-- Live 5-Year HCAD Public-Record Roll Table -->
          <div class="table-card" style="padding:1.35rem 1.5rem;background:var(--cream)">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:0.85rem">
              <div>
                <span class="badge-pill badge-verified">&#10003; Public Record · Harris Central Appraisal District (HCAD)</span>
                <h3 style="font-family:var(--serif);font-size:1.5rem;margin:0.4rem 0 0">Official Certified Tax Roll &amp; Parcel Provenance</h3>
              </div>
              <div style="font-family:var(--mono);font-size:0.78rem;color:var(--ink-soft)">
                Record: <strong>${esc(l.record_id || "Unlinked")}</strong>
                ${parcel?.apn ? ` &middot; HCAD APN: <strong>${esc(parcel.apn)}</strong>` : ""}
              </div>
            </div>
            ${
              rollRows.length
                ? `<div style="overflow-x:auto">
                    <table class="data-table" style="background:var(--white);border-radius:10px;overflow:hidden">
                      <thead><tr><th>Tax Year</th><th>Valuation Basis</th><th>Land Value</th><th>Improvement Value</th><th>Certified Total Roll</th><th>Source</th></tr></thead>
                      <tbody>
                        ${rollRows
                          .map(
                            (rv) => `<tr>
                              <td style="font-family:var(--mono);font-weight:700">${esc(rv.tax_year)}</td>
                              <td>${esc(rv.value_type || "Market")}</td>
                              <td style="font-family:var(--mono)">${fmtUsd(rv.land)}</td>
                              <td style="font-family:var(--mono)">${fmtUsd(rv.improvement)}</td>
                              <td style="font-family:var(--mono);font-weight:700">${fmtUsd(rv.total)}</td>
                              <td><span class="status-tag status-available">HCAD Certified Roll</span></td>
                            </tr>`,
                          )
                          .join("")}
                      </tbody>
                    </table>
                  </div>`
                : `<div style="font-size:0.86rem;color:var(--muted)">Matched to FactLot Public-Record Backbone (${esc(l.record_id || "Houston Commercial Registry")}).</div>`
            }
          </div>
        </div>
      </section>`;

    // Trade-Area MapLibre + 1/3/5-Mi Demographics Section
    const locationHtml = `
      <section class="sec sec-cream" id="location">
        <div class="container">
          <div class="sec-header-center">
            <div class="overline">TRADE AREA &amp; DEMOGRAPHICS</div>
            <h2 class="sec-title">1, 3 &amp; 5-mile demographics, TxDOT traffic &amp; corridor anchors.</h2>
            <p class="sec-lead">${esc(l.traffic_vpd || "")}</p>
          </div>
          <div class="location-split">
            <div class="map-frame">
              <div style="padding:0.75rem 1rem;border-bottom:1px solid var(--hairline);display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                <strong style="font-size:0.84rem">${esc(l.address)}</strong>
                <div style="display:flex;gap:0.4rem">
                  <button type="button" class="btn-pill btn-dark" id="btn-map-light" style="padding:0.3rem 0.7rem;font-size:0.72rem">Street Map</button>
                  <button type="button" class="btn-pill btn-outline-dark" id="btn-map-dark" style="padding:0.3rem 0.7rem;font-size:0.72rem">Dark Corridor</button>
                </div>
              </div>
              <div id="prop-map-canvas"></div>
            </div>

            <div style="display:grid;gap:1rem">
              <div class="table-card" style="padding:1.25rem">
                <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:var(--gold-dark);margin-bottom:0.6rem">Census 1 / 3 / 5-Mile Ring Underwriting</div>
                <table class="data-table">
                  <thead><tr><th>Metric</th><th>1 Mile</th><th>3 Miles</th><th>5 Miles</th></tr></thead>
                  <tbody>
                    <tr><td>Population</td><td>${Number(dm.pop_1mi || 0).toLocaleString("en-US")}</td><td>${Number(dm.pop_3mi || 0).toLocaleString("en-US")}</td><td>${Number(dm.pop_5mi || 0).toLocaleString("en-US")}</td></tr>
                    <tr><td>Households</td><td>${Number(dm.hh_1mi || 0).toLocaleString("en-US")}</td><td>${Number(dm.hh_3mi || 0).toLocaleString("en-US")}</td><td>${Number(dm.hh_5mi || 0).toLocaleString("en-US")}</td></tr>
                    <tr><td>Avg. HH Income</td><td><strong>$${Math.round(Number(dm.income_1mi || 0) / 1000)}K</strong></td><td><strong>$${Math.round(Number(dm.income_3mi || 0) / 1000)}K</strong></td><td><strong>$${Math.round(Number(dm.income_5mi || 0) / 1000)}K</strong></td></tr>
                  </tbody>
                </table>
                <div style="margin-top:0.65rem;font-size:0.8rem;font-weight:600">3-Mile Daytime Employment: ${Number(dm.daytime_emp_3mi || 0).toLocaleString("en-US")} jobs</div>
                <div style="margin-top:0.25rem;font-size:0.7rem;color:var(--muted)">Source: ${esc(dm.source_citation || "U.S. Census ACS 5-Yr")}</div>
              </div>

              <div class="table-card" style="padding:1.25rem">
                <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:var(--gold-dark);margin-bottom:0.6rem">Nearby Anchors &amp; Freight / Retail Nodes</div>
                <div style="display:grid;gap:0.55rem">
                  ${(l.nearby_anchors || [])
                    .slice(0, 5)
                    .map(
                      (a) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;font-size:0.82rem;padding-bottom:0.45rem;border-bottom:1px solid var(--hairline)">
                      <div><strong>#${esc(a.rank)} ${esc(a.name)}</strong><div style="font-size:0.73rem;color:var(--muted)">${esc(a.category)} &middot; ${esc(a.corridor)}</div></div>
                      <span style="font-family:var(--mono);font-size:0.76rem;font-weight:700;color:var(--gold-dark);white-space:nowrap">${esc(a.distance_mi)} mi</span>
                    </div>`,
                    )
                    .join("")}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>`;

    // Space Choice Options for Segmented Inquiry Form (modeled directly on 8000 Fair Oaks Pkwy)
    const spaceChoices =
      isFlagship && flagshipComponents.length
        ? [...flagshipComponents.map((fc) => fc.space_category), "Open to multiple options"].slice(0, 3)
        : isSale
          ? ["100% Fee-Simple Acquisition", "1031 Exchange Replacement", "Joint Venture / Co-GP"]
          : [(l.suites || [])[0]?.suite || "Primary Suite", "Partial / Demised Space", "Full Contiguous Block"];

    const useTypePills = isSale
      ? ["Core-Plus Fund", "1031 Exchange Buyer", "Private Family Office", "Owner-User", "REIT / Institutional"]
      : l.asset_class === "retail"
        ? ["Restaurant / fast-casual", "Coffee / quick-service", "Retail / boutique", "Fitness / studio", "Medical / dental", "Professional suite", "Other"]
        : l.asset_class === "office"
          ? ["Corporate HQ", "Legal / CPA Practice", "Energy / Engineering", "Wealth / Family Office", "Medical Admin", "Other"]
          : ["3PL / Distribution", "E-Commerce Fulfillment", "Air / Port Freight", "Light Manufacturing", "Industrial Supply", "Other"];

    // Inquiry & Bidirectional FactLot OS Deal-Flow Section
    const inquireHtml = `
      <section class="sec sec-white" id="inquire">
        <div class="container">
          <div class="inquire-split">
            <div class="form-card">
              <div class="overline">DIRECT FACTLOT OS DEAL FLOW</div>
              <h2 class="sec-title" style="margin-top:0.2rem">Tell us about your requirement — or submit a structured LOI.</h2>
              <p style="font-size:0.88rem;color:var(--muted);margin:0 0 1.15rem">
                Connected directly to ${esc(firm.name)}’s Broker Deal OS: tour requests, space inquiries, and structured LOIs automatically register your CRM profile, notify ${esc(primary.name)}, and stage into the live ${isSale ? "Sales" : "Leasing"} Kanban pipeline.
              </p>

              <div class="mode-tabs">
                <button type="button" class="mode-tab active" data-flow-mode="tour_request">${isSale ? "1. Request Tour & Diligence Call" : "1. Space Inquiry & Site Tour"}</button>
                <button type="button" class="mode-tab" data-flow-mode="submit_loi">${isSale ? "2. Submit Structured Purchase LOI" : "2. Submit Lease Proposal / LOI"}</button>
              </div>

              <form id="prop-dealflow-form">
                <input type="hidden" name="action_kind" id="df-action-kind" value="tour_request" />
                <input type="hidden" name="space_category" id="df-space-cat" value="${esc(spaceChoices[0] || "")}" />
                <input type="hidden" name="use_type" id="df-use-type" value="${esc(useTypePills[0] || "")}" />
                <input type="text" name="website_url" style="display:none" tabindex="-1" autocomplete="off" />

                <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);margin-bottom:0.4rem">What are you looking for?</div>
                <div class="choice-cards" id="df-choice-cards">
                  ${spaceChoices
                    .map(
                      (ch, i) => `<button type="button" class="choice-card ${i === 0 ? "selected" : ""}" data-choice="${esc(ch)}">${esc(ch)}</button>`,
                    )
                    .join("")}
                </div>

                <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);margin-bottom:0.4rem">${isSale ? "Buyer Profile" : "Type of Use"}</div>
                <div class="use-pills" id="df-use-pills">
                  ${useTypePills
                    .map(
                      (u, i) => `<button type="button" class="use-pill ${i === 0 ? "selected" : ""}" data-use="${esc(u)}">${esc(u)}</button>`,
                    )
                    .join("")}
                </div>

                <div class="input-grid-2">
                  <div class="field"><label>Your Name *</label><input name="name" required placeholder="Full name" /></div>
                  <div class="field"><label>Work Email *</label><input name="email" type="email" required placeholder="you@company.com" /></div>
                </div>
                <div class="input-grid-2">
                  <div class="field"><label>Company / Concept / Fund *</label><input name="company" required placeholder="Organization or concept name" /></div>
                  <div class="field"><label>Direct Phone</label><input name="phone" placeholder="(713) 555-0100" /></div>
                </div>

                <div id="df-tour-fields" class="input-grid-2">
                  <div class="field"><label>${isSale ? "Target Acquisition Size / Basis" : "Approximate SF Needed"}</label><input name="sf_needed" id="df-sf-input" placeholder="e.g. 12,400 SF" value="${esc(l.sf || "")}" /></div>
                  <div class="field">
                    <label>Occupancy / Closing Timeline</label>
                    <select name="timeline">
                      <option value="Immediate / Within 30 days">Immediate / Within 30 days</option>
                      <option value="Within 60–90 days">Within 60–90 days</option>
                      <option value="3–6 months">3–6 months</option>
                      <option value="6+ months">6+ months</option>
                    </select>
                  </div>
                </div>

                <div id="df-loi-fields" style="display:none">
                  ${
                    isSale
                      ? `<div class="input-grid-2">
                          <div class="field"><label>Proposed Purchase Price ($ USD)</label><input name="offer_price_dollars" type="number" step="50000" value="${esc(im?.asking_price_dollars || 25850000)}" /></div>
                          <div class="field"><label>Financing Structure</label><select name="financing_type"><option value="All-Cash / No Financing Contingency">All-Cash</option><option value="1031 Tax-Deferred Exchange">1031 Exchange</option><option value="Conventional Debt (60% LTV)">Conventional Commercial Debt</option></select></div>
                        </div>`
                      : `<div class="input-grid-2">
                          <div class="field"><label>Proposed Base Rate ($/SF/yr)</label><input name="asking_rate_psf" type="number" step="0.25" placeholder="e.g. 34.00" /></div>
                          <div class="field"><label>Proposed Lease Term (Months)</label><input name="term_months" type="number" value="60" min="12" step="12" /></div>
                        </div>`
                  }
                </div>

                <div class="field" style="margin-bottom:1rem">
                  <label>Notes, Tour Window, or Deal Terms</label>
                  <textarea name="message" rows="3" placeholder="Preferred tour day/time, build-out or TI requirements, co-broker representation details…"></textarea>
                </div>

                <div id="df-feedback" style="display:none;margin-bottom:0.85rem;padding:0.75rem 0.95rem;border-radius:10px;font-size:0.84rem"></div>

                <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap">
                  <span style="font-size:0.75rem;color:var(--muted)">Includes statutory <a href="${esc(data.links?.iabs_url || firm.trec_iabs_url)}" target="_blank" rel="noopener" style="color:var(--gold-dark);text-decoration:underline;font-weight:600">2026 TREC IABS 1-2</a> disclosure.</span>
                  <button type="submit" class="btn-pill btn-gold" id="df-submit-btn" style="padding:0.72rem 1.5rem;font-size:0.85rem">Send Inquiry to Listing Team &rarr;</button>
                </div>
              </form>
            </div>

            <!-- Right Rail Advisor & Brochure Cards -->
            <aside class="aside-stack">
              <div class="aside-card">
                <div style="font-size:0.68rem;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:var(--gold-dark);margin-bottom:0.75rem">Exclusive Listing Advisory Team</div>
                ${renderAdvisorRow(primary, firm.phone)}
                ${secondary ? renderAdvisorRow(secondary, firm.phone) : ""}
              </div>

              <div class="aside-card dark">
                <div style="font-size:0.68rem;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:var(--gold)">Prefer to Talk Directly?</div>
                <div style="font-family:var(--serif);font-size:1.55rem;margin:0.25rem 0">Call or text our Houston desk</div>
                <div style="font-size:0.82rem;color:rgba(255,255,255,0.75);margin-bottom:0.85rem">${esc(firm.phone)} &middot; Immediate tour confirmation</div>
                <a class="btn-pill btn-gold" href="tel:${esc(firm.phone.replace(/[^0-9+]/g, ""))}" style="width:100%">Call ${esc(firm.phone)}</a>
              </div>

              <div class="aside-card">
                <div style="font-size:0.68rem;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:var(--gold-dark)">4-Page Property Brochure</div>
                <div style="font-family:var(--serif);font-size:1.35rem;font-weight:700;margin:0.2rem 0 0.35rem">Print-ready marketing flyer + TREC IABS 1-2</div>
                <p style="font-size:0.8rem;color:var(--muted);margin:0 0 0.85rem">
                  Includes Page 1 Cover &amp; 1/3/5-Mi Demographics, Page 2 Photography &amp; Space/Roll Schedule, Page 3 Trade-Area Ring Map, and Page 4 Completed 2026 TREC IABS 1-2.
                </p>
                <div style="display:grid;gap:0.45rem">
                  <button type="button" class="btn-pill btn-dark" data-open-flyer="print" style="width:100%">${l.flyer_email_gated ? "Unlock 4-Page Brochure" : "Open 4-Page Print Brochure"} &#8599;</button>
                  <button type="button" class="btn-pill btn-outline-dark" data-open-flyer="pdf" style="width:100%">Download Raw Vector PDF (.pdf)</button>
                </div>
              </div>

              ${
                data.links?.sealed_packet_url
                  ? `<div class="aside-card" style="background:var(--cream)">
                      <div style="font-size:0.68rem;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:var(--verified)">&#10003; Cryptographically Sealed FactLot Packet</div>
                      <div style="font-size:0.84rem;margin:0.35rem 0 0.75rem;color:var(--ink-soft)">Inspect RFC 6962 Merkle leaf proofs &amp; per-organization Ed25519 signatures for this property.</div>
                      <a class="btn-pill btn-outline-dark" href="${esc(data.links.sealed_packet_url)}" style="width:100%">Verify Sealed Packet &rarr;</a>
                    </div>`
                  : ""
              }
            </aside>
          </div>
        </div>
      </section>`;

    // FAQ Section
    const faqHtml = `
      <section class="sec sec-cream" id="faq">
        <div class="container">
          <div class="sec-header-center">
            <div class="overline">FREQUENTLY ASKED QUESTIONS</div>
            <h2 class="sec-title">Key details on ${esc(l.name)}.</h2>
          </div>
          <div class="faq-list">
            ${(l.faqs || [])
              .map(
                (f, idx) => `
              <details class="faq-item" ${idx === 0 ? "open" : ""}>
                <summary><span>${esc(f.q)}</span><span class="faq-plus">+</span></summary>
                <div class="faq-ans">${esc(f.a)}</div>
              </details>`,
              )
              .join("")}
          </div>
        </div>
      </section>`;

    // Related Listings ("More Available Properties")
    const rels = Array.isArray(data.related_listings) ? data.related_listings : [];
    const relatedHtml = rels.length
      ? `
      <section class="sec sec-white">
        <div class="container">
          <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:1rem;flex-wrap:wrap;margin-bottom:1.5rem">
            <div>
              <div class="overline">MORE AVAILABLE PROPERTIES</div>
              <h2 class="sec-title" style="margin-bottom:0">Explore additional Greater Houston offerings.</h2>
            </div>
            <a class="btn-pill btn-outline-dark" href="${esc(dirUrl)}">View All Houston Listings &rarr;</a>
          </div>
          <div class="related-grid">
            ${rels
              .map(
                (r) => `
              <a class="rel-card" href="/listings/${encodeURIComponent(r.slug)}${relOrgSuffix}">
                <img src="${esc(r.image)}" alt="${esc(r.name)}" />
                <div class="rel-body">
                  <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.45rem">
                    <span class="badge-pill badge-gold" style="font-size:0.62rem">${esc(r.page_mode === "flagship" ? "Flagship" : r.listing_type === "for_sale" ? "For Sale" : "For Lease")}</span>
                    <span style="font-size:0.73rem;color:var(--muted)">${esc(r.submarket)}</span>
                  </div>
                  <div style="font-family:var(--serif);font-size:1.35rem;font-weight:700;line-height:1.18">${esc(r.name)}</div>
                  <div style="font-size:0.8rem;color:var(--muted);margin:0.25rem 0 0.65rem">${esc(r.address)}</div>
                  <div style="margin-top:auto;padding-top:0.65rem;border-top:1px solid var(--hairline);display:flex;justify-content:space-between;align-items:center;font-size:0.82rem">
                    <strong style="color:var(--gold-dark)">${esc(r.price_main)}</strong>
                    <span style="font-family:var(--mono);font-size:0.75rem">${esc(r.sf)}</span>
                  </div>
                </div>
              </a>`,
              )
              .join("")}
          </div>
        </div>
      </section>`
      : "";

    const main = document.getElementById("property-main");
    main.innerHTML = `
      <section class="prop-hero">
        <div class="prop-hero-bg" style="background-image:url('${esc(l.image)}')"></div>
        <div class="prop-hero-scrim"></div>
        <div class="prop-hero-inner">
          <nav class="breadcrumb" aria-label="Breadcrumb">
            <a href="${esc(dirUrl)}">All Properties</a>
            <span>/</span>
            <span>${esc(l.submarket)}</span>
            <span>/</span>
            <span style="color:#fff">${esc(l.name)}</span>
          </nav>
          <div class="hero-overline">&#9670; ${esc(modeBadgeText)} &middot; ${esc(l.submarket.toUpperCase())}</div>
          <div class="hero-badges">
            <span class="badge-pill badge-gold">${esc(modeBadgeText)}</span>
            <span class="badge-pill badge-white">${esc(l.asset_class)}</span>
            ${l.parcel_verified ? `<span class="badge-pill badge-verified">&#10003; HCAD Roll Matched (${esc(l.record_id)})</span>` : ""}
          </div>
          <div class="hero-grid">
            <div>
              <h1>${esc(l.name)}</h1>
              <p class="hero-subtitle">${esc(l.tagline || l.description)}</p>
              <div class="hero-cta-row">${heroCtasHtml}</div>
            </div>
            <div class="hero-price-box">
              <div class="hero-price-lbl">${isSale ? "Asking Guidance (Reported)" : "Asking Lease Terms (Reported)"}</div>
              <div class="hero-price-val">${esc(l.price_main)}</div>
              <div class="hero-price-sub">${esc(l.sf)} &middot; ${esc(l.address)}</div>
            </div>
          </div>
        </div>
      </section>
      <div class="gold-strip">${esc(l.banner_strip)}</div>
      ${flagshipPropertySection}
      ${whySectionHtml}
      ${galleryHtml}
      ${flagshipSpotlightsHtml}
      ${spacesAndRollHtml}
      ${locationHtml}
      ${inquireHtml}
      ${faqHtml}
      ${relatedHtml}
    `;

    // Bind dynamic handlers
    main.querySelectorAll("[data-open-flyer]").forEach((btn) => {
      btn.addEventListener("click", () => openOrGateFlyer(btn.getAttribute("data-open-flyer") === "pdf"));
    });

    document.getElementById("btn-hero-compare")?.addEventListener("click", (ev) => {
      const added = toggleCompare(l.slug);
      ev.currentTarget.textContent = added ? "✓ In Compare Tray" : "+ Add to Compare";
    });

    main.querySelectorAll("[data-select-space]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cat = btn.getAttribute("data-select-space") || "";
        document.getElementById("df-space-cat").value = cat;
        document.querySelectorAll("#df-choice-cards .choice-card").forEach((c) => {
          c.classList.toggle("selected", c.getAttribute("data-choice") === cat);
        });
        document.getElementById("inquire")?.scrollIntoView({ behavior: "smooth" });
      });
    });

    main.querySelectorAll("[data-inquire-suite]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const suite = btn.getAttribute("data-inquire-suite") || "";
        const sf = btn.getAttribute("data-inquire-sf") || "";
        document.getElementById("df-space-cat").value = suite;
        const sfInput = document.getElementById("df-sf-input");
        if (sfInput && sf) sfInput.value = `${Number(sf).toLocaleString("en-US")} SF (${suite})`;
        document.getElementById("inquire")?.scrollIntoView({ behavior: "smooth" });
      });
    });

    main.querySelectorAll("#df-choice-cards .choice-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        main.querySelectorAll("#df-choice-cards .choice-card").forEach((x) => x.classList.remove("selected"));
        btn.classList.add("selected");
        document.getElementById("df-space-cat").value = btn.getAttribute("data-choice") || "";
      });
    });

    main.querySelectorAll("#df-use-pills .use-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        main.querySelectorAll("#df-use-pills .use-pill").forEach((x) => x.classList.remove("selected"));
        btn.classList.add("selected");
        document.getElementById("df-use-type").value = btn.getAttribute("data-use") || "";
      });
    });

    const switchFlowMode = (mode) => {
      document.getElementById("df-action-kind").value = mode;
      main.querySelectorAll("[data-flow-mode]").forEach((t) => {
        t.classList.toggle("active", t.getAttribute("data-flow-mode") === mode);
      });
      const isLoi = mode === "submit_loi";
      document.getElementById("df-loi-fields").style.display = isLoi ? "block" : "none";
      document.getElementById("df-submit-btn").textContent = isLoi
        ? isSale
          ? "Transmit Purchase LOI to Deal OS →"
          : "Transmit Lease Proposal to Deal OS →"
        : "Send Inquiry & Tour Request →";
    };

    main.querySelectorAll("[data-flow-mode]").forEach((tab) => {
      tab.addEventListener("click", () => switchFlowMode(tab.getAttribute("data-flow-mode") || "tour_request"));
    });
    main.querySelectorAll("[data-switch-deal-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchFlowMode(btn.getAttribute("data-switch-deal-tab") || "submit_loi"));
    });

    document.getElementById("btn-map-light")?.addEventListener("click", () => {
      currentMapDark = false;
      if (propMap) propMap.setStyle(buildMapStyle(false));
    });
    document.getElementById("btn-map-dark")?.addEventListener("click", () => {
      currentMapDark = true;
      if (propMap) propMap.setStyle(buildMapStyle(true));
    });

    document.getElementById("prop-dealflow-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const fb = document.getElementById("df-feedback");
      fb.style.display = "block";
      fb.style.background = "var(--cream)";
      fb.style.border = "1px solid var(--hairline)";
      fb.style.color = "var(--ink)";
      fb.textContent = "Routing to FactLot Broker Deal OS…";

      try {
        const dealFlowOrgQ = data.org_slug && !data.is_demo ? `?org=${encodeURIComponent(data.org_slug)}` : "";
        const res = await fetch(`/api/v1/broker/public-site/listings/${encodeURIComponent(l.slug)}/deal-flow${dealFlowOrgQ}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.fromEntries(fd.entries())),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) {
          fb.style.background = "#fef3c7";
          fb.style.border = "1px solid #f59e0b";
          fb.style.color = "#78350f";
          fb.textContent = j.error || "Demo sandbox is read-only — sign in to a brokerage workspace to persist CRM contacts and Kanban deals.";
          return;
        }
        fb.style.background = "rgba(21,115,71,0.10)";
        fb.style.border = "1px solid var(--verified)";
        fb.style.color = "var(--verified)";
        fb.innerHTML =
          `<strong>&#10003; Connected to FactLot Deal OS:</strong> Logged CRM Contact (<code>${esc(j.crm_contact?.id)}</code>) &amp; Lead (<code>${esc(j.lead?.id)}</code>)` +
          (j.deal ? ` and staged Kanban Deal <strong>${esc(j.deal.title)}</strong> (<code>${esc(j.deal.stage)}</code>).` : ".");
        e.currentTarget.reset();
      } catch (err) {
        fb.textContent = `Network error: ${err.message}`;
      }
    });

    mountTradeAreaMap(l);
  }

  async function boot() {
    const slug = resolveSlug();
    const params = new URLSearchParams(window.location.search);
    const orgQ = params.get("org") ? `?org=${encodeURIComponent(params.get("org"))}` : "";
    const main = document.getElementById("property-main");
    try {
      const res = await fetch(`/api/v1/broker/public-site/listings/${encodeURIComponent(slug)}${orgQ}`);
      const j = await res.json();
      if (!res.ok || !j.ok) {
        main.innerHTML = `
          <div style="max-width:640px;margin:5rem auto;padding:2.5rem;background:var(--white);border:1px solid var(--hairline);border-radius:16px;text-align:center">
            <div class="overline">LISTING NOT FOUND</div>
            <h1 style="font-family:var(--serif);font-size:2.2rem;margin:0.3rem 0 0.6rem">This property page is unavailable</h1>
            <p style="color:var(--muted);margin-bottom:1.4rem">${esc(j.error || "The requested commercial property slug is no longer active.")}</p>
            <a class="btn-pill btn-gold" href="/listings">Browse Active Greater Houston Properties &rarr;</a>
          </div>`;
        return;
      }
      renderPage(j);
    } catch (e) {
      main.innerHTML = `<div style="padding:4rem;text-align:center;color:#dc2626">Unable to load property page: ${esc(e.message)}</div>`;
    }
  }

  boot();
})();
