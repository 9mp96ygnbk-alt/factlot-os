/**
 * FactLot OS — 3-Step Production Commercial Real Estate Principal Onboarding Controller (`/onboard`).
 * Strict CSP (`script-src 'self'`) compliant. Shares `factlot_auth_session_v1` seamlessly with `auth-client.js`.
 */
(() => {
  const STORAGE_KEY = "factlot_auth_session_v1";
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const fmtUsd = (n) => {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(Number(n));
  };
  const fmtNum = (n) => {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
    return Number(n).toLocaleString("en-US");
  };

  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
  const urlInvite = (hashParams.get("invite") || params.get("invite") || "").trim();
  const urlFirm = (hashParams.get("firm") || params.get("firm") || "").trim();
  const urlRole = (hashParams.get("role") || params.get("role") || "").trim();
  const urlEmail = (hashParams.get("email") || params.get("email") || "").trim();
  if ((params.has("invite") || hashParams.has("invite")) && window.history?.replaceState) {
    params.delete("invite");
    const cleanQs = params.toString();
    window.history.replaceState({}, document.title, `${window.location.pathname}${cleanQs ? `?${cleanQs}` : ""}`);
  }

  const state = {
    apiKey: null,
    authMode: "signup", // "signup" | "signin"
    roleChoice: urlInvite ? "invite" : "brokerage", // "brokerage" | "invite" | "other_stakeholder"
    displayName: "",
    session: null,
    provisionedOrg: null, // { org_id, slug, name, kind, role }
    selectedParcel: null,
  };

  function slugify(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
  }

  function destinationHashForKind(kind, role) {
    if (kind === "brokerage" || ["broker", "agent", "assistant"].includes(role)) return "/#broker";
    if (kind === "owner_operator" || role === "owner") return "/#owner";
    return "/#stakeholders";
  }

  function loadStoredSession() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.idToken && Number(parsed.expiresAt || 0) > Date.now()) {
        return parsed;
      }
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    return null;
  }

  function saveSession(next) {
    state.session = next;
    try {
      if (!next) {
        sessionStorage.removeItem(STORAGE_KEY);
      } else {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // ignore
    }
  }

  async function authedFetch(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (state.session?.idToken) {
      headers.set("Authorization", `Bearer ${state.session.idToken}`);
    }
    if (state.session?.activeOrgId) {
      headers.set("X-FactLot-Org-Id", state.session.activeOrgId);
    }
    return fetch(path, { ...init, headers });
  }

  async function ensureFirebaseApiKey() {
    if (state.apiKey) return state.apiKey;
    const r = await fetch("/firebase-config.json");
    if (!r.ok) throw new Error("Firebase configuration unavailable");
    const cfg = await r.json();
    state.apiKey = cfg.apiKey;
    return state.apiKey;
  }

  async function authenticateEmailPassword(mode, email, password) {
    const key = await ensureFirebaseApiKey();
    const endpoint =
      mode === "signup"
        ? `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(key)}`
        : `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(key)}`;
    const r = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const j = await r.json();
    if (!r.ok) {
      const code = String(j.error?.message || "AUTH_FAILED");
      if (code.includes("WEAK_PASSWORD")) throw new Error("Password must be at least 6 characters.");
      if (code.includes("EMAIL_EXISTS")) {
        throw new Error("An account with that email already exists — switch to 'Sign In to Existing Account' above.");
      }
      if (code.includes("TOO_MANY_ATTEMPTS")) {
        throw new Error("Too many attempts — please wait a moment and retry.");
      }
      throw new Error(mode === "signup" ? "Unable to register with those details." : "Invalid email or password.");
    }
    const sess = {
      idToken: j.idToken,
      expiresAt: Date.now() + Number(j.expiresIn || 3600) * 1000,
      email: String(j.email || email).toLowerCase(),
      uid: j.localId,
      emailVerified: false,
      activeOrgId: null,
    };
    saveSession(sess);

    if (mode === "signup") {
      fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestType: "VERIFY_EMAIL", idToken: j.idToken }),
      }).catch(() => {});
    }
    return sess;
  }

  function setStep(stepNum) {
    [1, 2, 3].forEach((n) => {
      const panel = $(`step-${n}-panel`);
      if (panel) panel.style.display = n === stepNum ? "block" : "none";
      const rail = $(`rail-step-${n}`);
      if (rail) {
        rail.classList.toggle("active", n === stepNum);
        rail.classList.toggle("done", n < stepNum);
      }
    });
    if (stepNum === 2) syncStep2Fields();
    if (stepNum === 3) {
      runParcelSearch();
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function resolvedOrgKind() {
    if (state.roleChoice === "brokerage") return "brokerage";
    if (state.roleChoice === "other_stakeholder") return $("onb-other-kind")?.value || "owner_operator";
    return "brokerage";
  }

  function syncRoleSelectorUi() {
    document.querySelectorAll("[data-role-choice]").forEach((btn) => {
      btn.classList.toggle("selected", btn.dataset.roleChoice === state.roleChoice);
    });
    const otherWrap = $("other-stakeholder-wrap");
    if (otherWrap) otherWrap.style.display = state.roleChoice === "other_stakeholder" ? "grid" : "none";

    const btnLabel =
      state.roleChoice === "invite"
        ? "Continue to Accept Invite →"
        : state.roleChoice === "other_stakeholder"
          ? "Continue to Organization Setup →"
          : "Continue to Brokerage Setup →";
    if ($("s1-submit-btn")) {
      $("s1-submit-btn").textContent = state.authMode === "signin" ? "Sign In & Continue →" : btnLabel;
    }
  }

  function syncStep2Fields() {
    const isInvite = state.roleChoice === "invite";
    $("step-2-org-form").style.display = isInvite ? "none" : "grid";
    $("step-2-invite-form").style.display = isInvite ? "grid" : "none";

    if (isInvite) {
      $("s2-kicker").textContent = "Step 2 of 3 · Accept Workspace Invitation";
      $("s2-heading").textContent = urlFirm ? `Join ${urlFirm}` : "Accept Firm Invite Code";
      $("s2-lead").textContent =
        "Enter your workspace invite code below to join the firm's live PostgreSQL 17 RLS workspace with your assigned role.";
      if (urlInvite && !$("s2-invite-code").value) $("s2-invite-code").value = urlInvite;
      return;
    }

    const kind = resolvedOrgKind();
    const isBroker = kind === "brokerage";
    $("s2-kicker").textContent = isBroker
      ? "Step 2 of 3 · Brokerage & Statutory Setup"
      : "Step 2 of 3 · Stakeholder Workspace Setup";
    $("s2-heading").textContent = isBroker
      ? "Configure Your Commercial Brokerage"
      : "Configure Your Commercial Organization";
    $("s2-org-name-lbl").textContent = isBroker
      ? "Brokerage / Firm Legal Name *"
      : "Organization / Entity Legal Name *";
    $("s2-trec-wrap").style.display = isBroker ? "grid" : "none";
    $("s2-broker-profile-row").style.display = isBroker ? "grid" : "none";
    $("s2-web-row").style.display = isBroker ? "grid" : "none";
  }

  function showErr(id, msg) {
    const el = $(id);
    if (!el) return;
    if (!msg) {
      el.style.display = "none";
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.style.display = "block";
  }

  // Wire auth mode tabs
  document.querySelectorAll("[data-auth-mode]").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.authMode = tab.dataset.authMode;
      document.querySelectorAll("[data-auth-mode]").forEach((t) =>
        t.classList.toggle("active", t.dataset.authMode === state.authMode),
      );
      const nameField = $("s1-name-field");
      const nameInput = $("s1-display-name");
      if (nameField && nameInput) {
        nameField.style.display = state.authMode === "signup" ? "grid" : "none";
        nameInput.required = state.authMode === "signup";
      }
      showErr("s1-err", "");
      syncRoleSelectorUi();
    });
  });

  // Wire role cards
  document.querySelectorAll("[data-role-choice]").forEach((card) => {
    card.addEventListener("click", () => {
      state.roleChoice = card.dataset.roleChoice;
      syncRoleSelectorUi();
    });
  });

  // Live slug preview in Step 2
  $("s2-org-name")?.addEventListener("input", (e) => {
    const slugEl = $("s2-slug");
    if (slugEl && !slugEl.dataset.userEdited) {
      slugEl.value = slugify(e.target.value);
      $("s2-slug-preview").textContent = `/listings?org=${slugEl.value || "your-firm"}`;
    }
  });
  $("s2-slug")?.addEventListener("input", (e) => {
    e.target.dataset.userEdited = e.target.value ? "1" : "";
    const clean = slugify(e.target.value);
    $("s2-slug-preview").textContent = `/listings?org=${clean || "your-firm"}`;
  });

  $("btn-back-s1")?.addEventListener("click", () => setStep(1));
  $("btn-switch-create-org")?.addEventListener("click", () => {
    state.roleChoice = "brokerage";
    syncRoleSelectorUi();
    syncStep2Fields();
  });

  // Step 1 Submit -> Firebase Auth + Check Existing Orgs
  $("step-1-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    showErr("s1-err", "");
    const btn = $("s1-submit-btn");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Authenticating…";

    try {
      const email = $("s1-email").value.trim();
      const password = $("s1-password").value;
      state.displayName = $("s1-display-name").value.trim();

      await authenticateEmailPassword(state.authMode, email, password);

      const meRes = await authedFetch("/api/v1/auth/me");
      const me = await meRes.json().catch(() => ({}));
      if (me?.user?.display_name && !state.displayName) {
        state.displayName = me.user.display_name;
      }

      // If signing into an account that ALREADY has an org and no pending invite, jump right into their live workspace!
      if (state.authMode === "signin" && Array.isArray(me.orgs) && me.orgs.length > 0 && state.roleChoice !== "invite") {
        const primaryOrg = me.orgs[0];
        saveSession({
          ...state.session,
          activeOrgId: primaryOrg.org_id,
          activeOrgKind: primaryOrg.kind,
          activeOrgRole: primaryOrg.role,
          activeOrgSlug: primaryOrg.slug,
        });
        window.location.href = destinationHashForKind(primaryOrg.kind, primaryOrg.role);
        return;
      }

      setStep(2);
    } catch (err) {
      showErr("s1-err", err.message || "Authentication failed");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });

  async function completeOrgOnboarding(payload, errId, btnEl) {
    showErr(errId, "");
    const orig = btnEl.textContent;
    btnEl.disabled = true;
    btnEl.textContent = "Provisioning Cloud SQL Workspace & Seal Key…";

    try {
      const r = await authedFetch("/api/v1/auth/onboard", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        throw new Error(j.error || "Unable to provision workspace");
      }

      const ws = j.workspace || {};
      state.provisionedOrg = ws;
      saveSession({
        ...state.session,
        activeOrgId: ws.org_id,
        activeOrgKind: ws.kind,
        activeOrgRole: ws.role,
        activeOrgSlug: ws.slug,
      });

      const dest = destinationHashForKind(ws.kind, ws.role);
      $("btn-s3-skip-clean").href = dest;

      // Populate Provisioned Credentials Box on Step 3
      $("s3-heading").textContent = `${ws.name || "Your Workspace"} Is Live`;
      $("cred-org-val").textContent = `${ws.name} · Role: ${ws.role} · Slug: ${ws.slug}`;
      $("cred-seal-val").textContent = j.seal_identity?.key_id
        ? `${j.seal_identity.key_id} (Ed25519 Active)`
        : `Per-Org Ed25519 Keystore Ready`;

      const quickLinks = $("provisioned-quick-links");
      if (quickLinks) {
        if (ws.kind === "brokerage" && j.links) {
          quickLinks.innerHTML = `
            <a class="btn btn-outline btn-sm" href="${esc(j.links.listings_directory_url)}" target="_blank" rel="noopener">Live Public Listings &#8599;</a>
            <a class="btn btn-outline btn-sm" href="${esc(j.links.iabs_url)}" target="_blank" rel="noopener">Completed 2026 TREC IABS 1-2 &#8599;</a>`;
        } else {
          quickLinks.innerHTML = "";
        }
      }

      // If invited member or non-broker/non-owner stakeholder, offer direct jump or parcel lookup
      if (ws.joined_via_invite && !["broker", "agent"].includes(String(ws.role))) {
        window.location.href = dest;
        return;
      }

      // Tailor Step 3 action buttons for Owner vs Broker
      if (ws.kind === "owner_operator") {
        $("s3-launch-buttons").innerHTML = `
          <button type="button" class="btn btn-gold btn-sm" id="btn-s3-owner-claim">
            &#9889; Claim Selected Parcel into Owner Asset OS Portfolio &rarr;
          </button>`;
        $("btn-s3-owner-claim")?.addEventListener("click", () => claimOwnerParcelAndEnter());
      }

      setStep(3);
    } catch (err) {
      showErr(errId, err.message || "Workspace provisioning failed");
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = orig;
    }
  }

  // Step 2A Submit (Create Firm / Org)
  $("step-2-org-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const kind = resolvedOrgKind();
    const orgName = $("s2-org-name").value.trim();
    const trec = $("s2-trec").value.trim();
    if (kind === "brokerage" && !trec) {
      showErr("s2-err", "Please enter your TREC Broker or Individual License # (e.g., TX #9014820) for 2026 IABS 1-2 compliance.");
      return;
    }
    await completeOrgOnboarding(
      {
        display_name: state.displayName,
        org_name: orgName,
        org_kind: kind,
        slug: slugify($("s2-slug").value.trim() || orgName),
        custom_domain: $("s2-domain").value.trim(),
        trec_license: trec,
        site_theme: $("s2-theme").value,
        principal_title: $("s2-title").value.trim(),
        specialty: $("s2-specialty").value,
        office_address: $("s2-address").value.trim(),
        phone: $("s2-phone").value.trim(),
      },
      "s2-err",
      $("s2-submit-btn"),
    );
  });

  // Step 2B Submit (Accept Invite Code)
  $("step-2-invite-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    await completeOrgOnboarding(
      {
        display_name: state.displayName,
        invite_code: $("s2-invite-code").value.trim(),
        trec_license: $("s2-invite-lic").value.trim(),
      },
      "s2-inv-err",
      $("s2-inv-submit-btn"),
    );
  });

  // Step 3: Live FactLot Parcel Search (`cre-record-pg`)
  let lastSearchRows = [];

  async function runParcelSearch() {
    const q = $("s3-q")?.value.trim() || "";
    const county = $("s3-county")?.value || "201";
    const type = $("s3-type")?.value || "";
    const tbody = $("s3-parcel-rows");
    if (!tbody) return;

    const sp = new URLSearchParams({ op: "search", state: "48", county, limit: "15" });
    if (q) sp.set("q", q);
    if (type) sp.set("type", type);

    tbody.innerHTML = `<tr><td colspan="4" style="color:var(--muted)">Querying live FactLot Registry (cre-record-pg)…</td></tr>`;
    try {
      const r = await fetch(`/app?${sp.toString()}`);
      const j = await r.json();
      const rows = j.result?.rows || [];
      lastSearchRows = rows;
      $("s3-search-count").textContent = `${rows.length} verified parcels`;
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="4" style="color:var(--muted)">No parcels matched — try clearing the keyword or switching county.</td></tr>`;
        return;
      }
      tbody.innerHTML = rows
        .map(
          (p, idx) => `
          <tr class="selectable ${idx === 0 ? "selected" : ""}" data-pidx="${idx}">
            <td>
              <strong>${esc(p.address || p.apn || "Commercial Parcel")}</strong><br />
              <span style="font-family:var(--mono);font-size:0.71rem;color:var(--muted)">${esc(p.record_id)} &middot; APN ${esc(p.apn || "—")}${p.city ? ` &middot; ${esc(p.city)}` : ""}</span>
            </td>
            <td><span style="text-transform:capitalize;font-weight:600">${esc(p.property_type || "commercial")}</span></td>
            <td style="text-align:right;font-family:var(--mono)">${p.building_area_sf ? `${fmtNum(p.building_area_sf)} SF` : "Land / Site"}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:700">${fmtUsd(p.latest_value)}</td>
          </tr>`,
        )
        .join("");

      selectParcelRow(rows[0]);
      tbody.querySelectorAll("tr.selectable").forEach((tr) => {
        tr.addEventListener("click", () => {
          tbody.querySelectorAll("tr.selectable").forEach((x) => x.classList.remove("selected"));
          tr.classList.add("selected");
          const item = lastSearchRows[Number(tr.dataset.pidx)];
          if (item) selectParcelRow(item);
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="4" style="color:#b91c1c">Search error: ${esc(err.message)}</td></tr>`;
    }
  }

  function selectParcelRow(p) {
    if (!p) return;
    state.selectedParcel = p;
    $("s3-selected-card").style.display = "block";
    $("s3-sel-kicker").textContent = `${(p.property_type || "COMMERCIAL").toUpperCase()} · APN ${p.apn || "—"}`;
    $("s3-sel-addr").textContent = `${p.address || p.apn}${p.city ? `, ${p.city}, TX` : ""}`;
    $("s3-sel-rid").textContent = p.record_id;
    $("s3-sel-meta").textContent = `Building Area: ${p.building_area_sf ? `${fmtNum(p.building_area_sf)} SF` : "Land Parcel"} · Certified Roll: ${fmtUsd(p.latest_value)} · Click an action below to pull into your live workspace.`;
  }

  $("s3-parcel-search-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runParcelSearch();
  });

  async function importBrokerParcelAndEnter(mode) {
    const p = state.selectedParcel;
    if (!p) return;
    const st = $("s3-import-status");
    st.style.display = "block";
    st.textContent = `Hydrating ${p.record_id} from HCAD roll & staging into your brokerage workspace…`;

    const countyMap = {
      "201": "Houston / Harris County",
      "157": "Sugar Land / Fort Bend",
      "339": "The Woodlands / Montgomery",
      "167": "Galveston Corridor",
      "039": "Pearland / Brazoria",
    };
    const submarket = countyMap[$("s3-county")?.value || "201"] || "Greater Houston";
    const rawType = String(p.property_type || "industrial").toLowerCase();
    const assetClass = rawType.includes("office")
      ? "office"
      : rawType.includes("retail")
        ? "retail"
        : "industrial";
    const propTitle = p.address ? `${p.address}${p.city ? ` (${p.city})` : ""}` : `Parcel ${p.apn || p.record_id}`;

    try {
      if (mode === "both" || mode === "deal") {
        const estVol = Number(p.latest_value) > 0 ? Math.round(Number(p.latest_value)) : 5000000;
        await authedFetch("/api/v1/broker/workspace/deals", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: propTitle,
            submarket,
            asset_class: assetClass.charAt(0).toUpperCase() + assetClass.slice(1),
            deal_side: "sale_seller",
            volume: estVol,
            fee: Math.round(estVol * 0.03),
            stage: "pitching",
            record_id: p.record_id,
          }),
        });
      }

      if (mode === "both" || mode === "listing") {
        const hydRes = await authedFetch("/api/v1/broker/workspace/listings/hydrate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: propTitle,
            address: `${p.address || p.apn}, ${p.city || "Houston"}, TX`,
            submarket,
            asset_class: assetClass,
            listing_type: "for_lease",
            page_mode: "flagship",
            record_id: p.record_id,
            price_main: assetClass === "office" ? "$32.00 / SF / yr FSG" : assetClass === "retail" ? "$44.00 / SF / yr NNN" : "$10.95 / SF / yr NNN",
          }),
        });
        const hydJson = await hydRes.json().catch(() => ({}));
        const h = hydJson.hydrated || {};
        await authedFetch("/api/v1/broker/workspace/listings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: h.name || propTitle,
            submarket,
            address: h.address || `${p.address || p.apn}, ${p.city || "Houston"}, TX`,
            asset_class: assetClass,
            listing_type: "for_lease",
            page_mode: "flagship",
            sf: h.sf || (p.building_area_sf ? `${fmtNum(p.building_area_sf)} Rentable SF` : "Flexible Commercial Area"),
            price_main: h.price_main || "$10.95 / SF / yr NNN",
            price_sub: h.price_sub || "Reported Asking Terms · Subject to Written Listing Agreement",
            spec2_val: h.spec2_val || "Verified Roll",
            spec3_val: h.spec3_val || "Immediate",
            record_id: p.record_id,
            banner_strip: h.banner_strip || `EXCLUSIVE OFFERING · ${propTitle.toUpperCase()}`,
            highlights: h.highlights,
            suites: h.suites,
            description: h.description || `${propTitle} in ${submarket}, hydrated from verified FactLot public-record parcel ${p.record_id}.`,
            status: "draft",
            listing_agreement_signed: false,
          }),
        });
      }

      window.location.href = mode === "listing" ? "/#admin" : "/#broker";
    } catch (err) {
      st.textContent = `Import error: ${err.message}`;
    }
  }

  async function claimOwnerParcelAndEnter() {
    const p = state.selectedParcel;
    if (!p) return;
    const st = $("s3-import-status");
    st.style.display = "block";
    st.textContent = `Claiming ${p.record_id} into your Owner Asset OS portfolio…`;
    await authedFetch("/api/v1/owner/workspace/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ record_id: p.record_id, name: p.address || p.apn }),
    }).catch(() => {});
    window.location.href = "/#owner";
  }

  $("btn-s3-import-both")?.addEventListener("click", () => importBrokerParcelAndEnter("both"));
  $("btn-s3-import-listing")?.addEventListener("click", () => importBrokerParcelAndEnter("listing"));
  $("btn-s3-import-deal")?.addEventListener("click", () => importBrokerParcelAndEnter("deal"));

  // Boot: Check invite banner, live backbone stats, and any existing tab session
  async function boot() {
    if (urlInvite) {
      const b = $("invite-banner");
      if (b) {
        b.style.display = "block";
        $("invite-banner-title").textContent = urlFirm
          ? `Invited to Join ${urlFirm}${urlRole ? ` (${urlRole})` : ""}`
          : `Workspace Invite Code Ready (${urlInvite})`;
        if (urlEmail && $("invite-banner-sub")) {
          $("invite-banner-sub").textContent = `This invite is bound to ${urlEmail}. Register or sign in with ${urlEmail} below to accept automatically.`;
        }
      }
      if (urlEmail && $("s1-email")) $("s1-email").value = urlEmail;
      state.roleChoice = "invite";
    }
    syncRoleSelectorUi();

    fetch("/app?op=stats")
      .then((r) => r.json())
      .then((j) => {
        const total = j.result?.total_parcels || j.total_parcels;
        if (total && $("onb-stat-us")) $("onb-stat-us").textContent = Number(total).toLocaleString("en-US");
      })
      .catch(() => {});

    const existing = loadStoredSession();
    if (existing) {
      state.session = existing;
      try {
        const r = await authedFetch("/api/v1/auth/me");
        const me = await r.json();
        if (me?.authenticated) {
          const bar = $("existing-session-bar");
          const activeOrg = (me.orgs || []).find((o) => o.org_id === existing.activeOrgId) || me.orgs?.[0];
          if (bar) {
            bar.style.display = "flex";
            $("existing-session-text").textContent = activeOrg
              ? `${me.email} · Active Firm: ${activeOrg.name} (${activeOrg.role})`
              : `${me.email} (Ready to complete firm setup)`;
            $("btn-enter-existing").href = activeOrg
              ? destinationHashForKind(activeOrg.kind, activeOrg.role)
              : "/#broker";
          }
          $("btn-new-org-same-user")?.addEventListener("click", () => {
            state.displayName = me.user?.display_name || me.email.split("@")[0];
            setStep(2);
          });
          $("btn-reset-session")?.addEventListener("click", () => {
            saveSession(null);
            bar.style.display = "none";
            setStep(1);
          });
        } else {
          saveSession(null);
        }
      } catch {
        // ignore
      }
    }
  }

  boot();
})();
