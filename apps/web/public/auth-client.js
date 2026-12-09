/**
 * FactLot OS Production Auth, Multi-Tenant Onboarding, GCS Media Uploads & DNS Verification Client.
 * Uses Firebase Auth (Identity Toolkit REST API) with zero external bundle overhead and automatic
 * Bearer JWT + X-FactLot-Org-Id header injection for all `/api/v1/*` requests.
 */
(() => {
  const STORAGE_KEY = "factlot_auth_session_v1";
  const nativeFetch = window.fetch.bind(window);
  let memoryRefreshToken = null;

  function consumeInviteFromLocation() {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      let code = searchParams.get("invite") || "";
      let scrubbed = false;
      if (searchParams.has("invite")) {
        searchParams.delete("invite");
        scrubbed = true;
      }
      let hash = window.location.hash || "";
      const hashInviteMatch = hash.match(/(?:^#|&|\?)invite=([^&]+)/i);
      if (hashInviteMatch) {
        if (!code) code = decodeURIComponent(hashInviteMatch[1]);
        hash = hash
          .replace(/([#?&])invite=[^&]+&?/i, "$1")
          .replace(/[?&]$/, "");
        if (hash === "#") hash = "";
        scrubbed = true;
      }
      if (scrubbed && window.history && typeof window.history.replaceState === "function") {
        const qs = searchParams.toString();
        const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${hash}`;
        window.history.replaceState({}, document.title, cleanUrl);
      }
      return code.trim();
    } catch {
      return "";
    }
  }

  const state = {
    apiKey: null,
    session: null, // { idToken, expiresAt, email, uid, emailVerified } — refreshToken kept strictly in closure memory
    user: null,
    orgs: [],
    activeOrgId: null,
    pendingInviteCode: consumeInviteFromLocation(),
  };

  function loadStoredSession() {
    try {
      // Purge any legacy localStorage token persistence
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.idToken && Number(parsed.expiresAt || 0) > Date.now()) {
        state.session = {
          idToken: parsed.idToken,
          expiresAt: parsed.expiresAt,
          email: parsed.email,
          uid: parsed.uid,
          emailVerified: Boolean(parsed.emailVerified),
        };
        state.activeOrgId = parsed.activeOrgId || null;
        state.activeOrgRole = parsed.activeOrgRole || null;
        state.activeOrgKind = parsed.activeOrgKind || null;
        state.activeOrgSlug = parsed.activeOrgSlug || null;
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }

  function saveStoredSession() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    try {
      if (!state.session) {
        sessionStorage.removeItem(STORAGE_KEY);
        return;
      }
      // Never persist long-lived refreshToken to browser storage
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          idToken: state.session.idToken,
          expiresAt: state.session.expiresAt,
          email: state.session.email,
          uid: state.session.uid,
          emailVerified: Boolean(state.session.emailVerified),
          activeOrgId: state.activeOrgId,
          activeOrgRole: activeOrg()?.role || state.activeOrgRole || null,
          activeOrgKind: activeOrg()?.kind || state.activeOrgKind || null,
          activeOrgSlug: activeOrg()?.slug || state.activeOrgSlug || null,
        }),
      );
    } catch {
      // ignore
    }
  }

  async function ensureApiKey() {
    if (state.apiKey) return state.apiKey;
    const r = await nativeFetch("/firebase-config.json");
    if (!r.ok) throw new Error("Firebase config unavailable");
    const cfg = await r.json();
    state.apiKey = cfg.apiKey;
    return state.apiKey;
  }

  async function ensureFreshToken() {
    if (!state.session) return null;
    if (Date.now() < Number(state.session.expiresAt || 0) - 60_000) {
      return state.session.idToken;
    }
    if (!memoryRefreshToken) {
      signOut(false);
      return null;
    }
    try {
      const key = await ensureApiKey();
      const r = await nativeFetch(
        `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(key)}`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(memoryRefreshToken)}`,
        },
      );
      if (!r.ok) {
        signOut(false);
        return null;
      }
      const j = await r.json();
      state.session.idToken = j.id_token;
      memoryRefreshToken = j.refresh_token || memoryRefreshToken;
      state.session.expiresAt = Date.now() + Number(j.expires_in || 3600) * 1000;
      saveStoredSession();
      return state.session.idToken;
    } catch {
      return state.session?.idToken || null;
    }
  }

  function isSameOriginPlatformApiUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      return parsed.origin === window.location.origin && parsed.pathname.startsWith("/api/v1/");
    } catch {
      return false;
    }
  }

  // Intercept strictly same-origin `/api/v1/*` fetches to inject Bearer token & active org ID
  window.fetch = async function patchedFetch(input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input?.url || "";
    const isPlatformApi = isSameOriginPlatformApiUrl(url);
    const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    let res;
    if (!isPlatformApi || !state.session) {
      res = await nativeFetch(input, init);
    } else {
      const token = await ensureFreshToken();
      if (!token) {
        res = await nativeFetch(input, init);
      } else {
        const nextInit = { ...(init || {}) };
        const headers = new Headers(nextInit.headers || (input instanceof Request ? input.headers : undefined));
        if (!headers.has("authorization")) headers.set("Authorization", `Bearer ${token}`);
        if (state.activeOrgId && !headers.has("x-factlot-org-id")) {
          headers.set("X-FactLot-Org-Id", state.activeOrgId);
        }
        nextInit.headers = headers;
        res = await nativeFetch(input, nextInit);
      }
    }
    if (isPlatformApi && method !== "GET" && res.status === 403) {
      res
        .clone()
        .json()
        .then((j) => {
          if (j && j.code === "DEMO_READ_ONLY") {
            toast("Live Demo is Read-Only — Sign in or create a free workspace to save changes or seal packets.");
            const authBtn = el("btn-open-auth");
            if (authBtn && !state.session) authBtn.click();
          }
        })
        .catch(() => {});
    }
    return res;
  };

  function el(id) {
    return document.getElementById(id);
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toast(msg) {
    const t = el("toast-banner");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(window.__flToastTimer);
    window.__flToastTimer = setTimeout(() => t.classList.remove("show"), 4200);
  }

  function activeOrg() {
    return state.orgs.find((o) => o.org_id === state.activeOrgId) || state.orgs[0] || null;
  }

  function updateHeaderUi() {
    const authBtn = el("btn-open-auth");
    const switcher = el("org-switcher-select");
    const modePill = el("workspace-mode-pill");
    const pubBtns = [el("top-public-site-btn"), el("hero-public-site-btn"), el("btn-launch-broker-site"), el("admin-public-site-btn")];

    if (state.session && state.orgs.length > 0) {
      const org = activeOrg();
      if (authBtn) {
        authBtn.textContent = `${org?.name || state.session.email} ▾`;
        authBtn.classList.remove("btn-secondary");
        authBtn.classList.add("btn-emerald");
      }
      if (modePill) {
        modePill.innerHTML = `<span class="live-dot"></span>Firm Workspace · ${esc(org?.role || "member")}`;
      }
      if (switcher) {
        switcher.style.display = state.orgs.length > 1 ? "inline-block" : "none";
        switcher.innerHTML = state.orgs
          .map((o) => `<option value="${esc(o.org_id)}" ${o.org_id === state.activeOrgId ? "selected" : ""}>${esc(o.name)} (${o.kind === "brokerage" ? "Brokerage" : "Owner"})</option>`)
          .join("");
      }
      if (org?.slug) {
        pubBtns.forEach((b) => {
          if (b) b.href = `/broker-site.html?slug=${encodeURIComponent(org.slug)}`;
        });
      }
    } else if (state.session) {
      if (authBtn) {
        authBtn.textContent = "Complete Firm Setup";
        authBtn.classList.add("btn-gold");
      }
      if (modePill) modePill.innerHTML = `<span class="live-dot"></span>Signed In`;
      if (switcher) switcher.style.display = "none";
    } else {
      if (authBtn) {
        authBtn.textContent = "Sign In / Create Firm";
        authBtn.classList.remove("btn-emerald");
        authBtn.classList.add("btn-secondary");
      }
      if (modePill) modePill.innerHTML = `<span class="live-dot"></span>Demo Sandbox (Read-Only)`;
      if (switcher) switcher.style.display = "none";
      pubBtns.forEach((b) => {
        if (b && b.getAttribute("href")?.includes("?slug=")) b.href = "/broker-site.html";
      });
    }
  }

  async function refreshAccountState(emitReload = false) {
    if (!state.session) {
      state.user = null;
      state.orgs = [];
      state.activeOrgId = null;
      updateHeaderUi();
      if (emitReload) window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
      return;
    }
    try {
      const r = await window.fetch("/api/v1/auth/me");
      const j = await r.json();
      if (!j.authenticated) {
        signOut(false);
        return;
      }
      state.user = j.user;
      if (state.session && typeof j.email_verified === "boolean") {
        state.session.emailVerified = j.email_verified;
      }
      state.orgs = j.orgs || [];
      if (!state.activeOrgId || !state.orgs.some((o) => o.org_id === state.activeOrgId)) {
        state.activeOrgId = state.orgs[0]?.org_id || null;
      }
      saveStoredSession();
      updateHeaderUi();
      renderAuthModalBody();
      if (emitReload) window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
    } catch {
      updateHeaderUi();
    }
  }

  function signOut(showMsg = true) {
    memoryRefreshToken = null;
    state.session = null;
    state.user = null;
    state.orgs = [];
    state.activeOrgId = null;
    saveStoredSession();
    updateHeaderUi();
    renderAuthModalBody();
    window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
    if (showMsg) toast("Signed out — back in Live Houston Demo workspace.");
  }

  function showAuthTab(tab) {
    document.querySelectorAll("[data-auth-tab]").forEach((b) => {
      b.classList.toggle("btn-gold", b.dataset.authTab === tab);
      b.classList.toggle("btn-secondary", b.dataset.authTab !== tab);
    });
    const signInPanel = el("auth-panel-signin");
    const signUpPanel = el("auth-panel-signup");
    const onboardPanel = el("auth-panel-onboard");
    const accountPanel = el("auth-panel-account");
    if (signInPanel) signInPanel.style.display = tab === "signin" ? "grid" : "none";
    if (signUpPanel) signUpPanel.style.display = tab === "signup" ? "grid" : "none";
    if (onboardPanel) onboardPanel.style.display = tab === "onboard" ? "grid" : "none";
    if (accountPanel) accountPanel.style.display = tab === "account" ? "grid" : "none";
    const err = el("auth-modal-err");
    if (err) err.style.display = "none";
  }

  function renderAuthModalBody() {
    const tabsBar = el("auth-tabs-bar");
    const acctSummary = el("auth-account-summary");
    if (state.session) {
      if (tabsBar) tabsBar.style.display = "none";
      if (state.orgs.length === 0 || state.pendingInviteCode) {
        showAuthTab("onboard");
        const invInput = el("onb-invite-code");
        if (invInput && state.pendingInviteCode) invInput.value = state.pendingInviteCode;
      } else {
        showAuthTab("account");
        if (acctSummary) {
          const org = activeOrg();
          const verified = Boolean(state.session.emailVerified);
          acctSummary.innerHTML = `
            <div class="mini-stat" style="margin-bottom:0.75rem">
              <div class="mini-stat-lbl">Signed In Account</div>
              <div style="font-weight:600;font-size:0.95rem;margin-top:0.2rem">${esc(state.user?.display_name || state.session.email)}</div>
              <div class="muted" style="font-size:0.78rem">${esc(state.session.email)}</div>
              <div style="margin-top:0.45rem;display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap">
                <span class="tag ${verified ? "green" : "warn"}">${verified ? "&#10003; Email Verified" : "Email Unverified (Required to Claim Addressed Packets)"}</span>
                ${
                  !verified
                    ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-auth-send-verify">Send Verification Email</button>`
                    : ""
                }
              </div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-lbl">Active Firm Workspace</div>
              <div style="font-weight:600;font-size:1rem;color:var(--gold-bright);margin-top:0.2rem">${esc(org?.name || "—")}</div>
              <div class="muted" style="font-size:0.78rem;margin-top:0.15rem">
                Role: <strong>${esc(org?.role)}</strong> &middot; Slug: <code>${esc(org?.slug)}</code>
                ${org?.custom_domain ? `&middot; Domain: <code>${esc(org.custom_domain)}</code>` : ""}
              </div>
              ${org?.slug ? `<div style="margin-top:0.65rem"><a class="btn btn-gold btn-sm" href="/broker-site.html?slug=${encodeURIComponent(org.slug)}" target="_blank" rel="noopener noreferrer">Open Your Live Public Website &#8599;</a></div>` : ""}
            </div>`;
          el("btn-auth-send-verify")?.addEventListener("click", async () => {
            try {
              await sendFirebaseVerificationEmail();
              toast(`✓ Verification email sent to ${state.session?.email}. Sign out and back in after clicking the link.`);
            } catch (err) {
              toast(`Verification email: ${err.message}`);
            }
          });
        }
      }
    } else {
      if (tabsBar) tabsBar.style.display = "flex";
      showAuthTab(state.pendingInviteCode ? "signup" : "signin");
    }
  }

  function openAuthModal(defaultTab) {
    renderAuthModalBody();
    if (defaultTab && !state.session) showAuthTab(defaultTab);
    el("auth-modal")?.classList.add("open");
  }

  function closeAuthModal() {
    el("auth-modal")?.classList.remove("open");
  }

  function showAuthErr(msg) {
    const err = el("auth-modal-err");
    if (!err) return;
    err.textContent = msg;
    err.style.display = "block";
  }

  async function sendFirebaseVerificationEmail() {
    const token = await ensureFreshToken();
    if (!token) throw new Error("Sign in required");
    const key = await ensureApiKey();
    const r = await nativeFetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestType: "VERIFY_EMAIL", idToken: token }),
      },
    );
    if (!r.ok) {
      throw new Error("Could not send verification email right now. Please retry shortly.");
    }
    return true;
  }

  async function firebaseEmailAuth(mode, email, password) {
    const key = await ensureApiKey();
    const endpoint =
      mode === "signup"
        ? `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(key)}`
        : `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(key)}`;
    const r = await nativeFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const j = await r.json();
    if (!r.ok) {
      const code = String(j.error?.message || "Authentication failed");
      if (code.includes("WEAK_PASSWORD")) {
        throw new Error("Password must be at least 6 characters.");
      }
      if (code.includes("TOO_MANY_ATTEMPTS_TRY_LATER")) {
        throw new Error("Too many attempts. Please wait a moment before trying again.");
      }
      if (mode === "signup") {
        // Non-enumerating registration error message (Finding #10)
        throw new Error("Unable to complete registration with those details. If you already have an account, please use Sign In.");
      }
      throw new Error("Invalid email or password.");
    }
    memoryRefreshToken = j.refreshToken || null;
    state.session = {
      idToken: j.idToken,
      expiresAt: Date.now() + Number(j.expiresIn || 3600) * 1000,
      email: (j.email || email).toLowerCase(),
      uid: j.localId,
      emailVerified: false,
    };
    saveStoredSession();
    if (mode === "signup") {
      // Automatically dispatch email verification link so packets addressed to this email can be claimed after verification (Finding #4)
      sendFirebaseVerificationEmail().catch(() => {});
    }
  }

  // Wire Auth Modal, GCS Uploads, Invites & DNS Verification on DOM Ready
  function bindProductionControls() {
    el("btn-open-auth")?.addEventListener("click", () => openAuthModal());
    el("btn-close-auth-modal")?.addEventListener("click", closeAuthModal);
    document.querySelectorAll("[data-auth-tab]").forEach((b) => {
      b.addEventListener("click", () => showAuthTab(b.dataset.authTab));
    });

    el("btn-auth-create-another-org")?.addEventListener("click", () => showAuthTab("onboard"));
    el("btn-auth-signout")?.addEventListener("click", () => {
      signOut(true);
      closeAuthModal();
    });

    el("org-switcher-select")?.addEventListener("change", (e) => {
      state.activeOrgId = e.target.value;
      saveStoredSession();
      updateHeaderUi();
      window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
      toast(`Switched active workspace to ${activeOrg()?.name || "organization"}`);
    });

    // Sign In submit
    el("auth-signin-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await firebaseEmailAuth("signin", String(fd.get("email") || "").trim(), String(fd.get("password") || ""));
        await refreshAccountState(true);
        if (state.orgs.length > 0) {
          closeAuthModal();
          toast(`✓ Signed in to ${activeOrg()?.name}`);
        } else {
          showAuthTab("onboard");
          toast("✓ Signed in! Complete your Brokerage or Owner workspace setup.");
        }
      } catch (err) {
        showAuthErr(err.message);
      }
    });

    // Sign Up submit
    el("auth-signup-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const fullName = String(fd.get("display_name") || "").trim();
      try {
        await firebaseEmailAuth("signup", String(fd.get("email") || "").trim(), String(fd.get("password") || ""));
        const onbName = el("onb-display-name");
        if (onbName && fullName) onbName.value = fullName;
        await refreshAccountState(false);
        showAuthTab("onboard");
        toast("✓ Account created! Now launch your Brokerage or Owner workspace.");
      } catch (err) {
        showAuthErr(err.message);
      }
    });

    // Firm Onboarding / Invite Code submit
    el("auth-onboard-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = {
        display_name: String(fd.get("display_name") || "").trim(),
        org_kind: String(fd.get("org_kind") || "brokerage"),
        org_name: String(fd.get("org_name") || "").trim(),
        trec_license: String(fd.get("trec_license") || "").trim(),
        custom_domain: String(fd.get("custom_domain") || "").trim(),
        site_theme: String(fd.get("site_theme") || "portfolio"),
        invite_code: String(fd.get("invite_code") || "").trim(),
      };
      try {
        const r = await window.fetch("/api/v1/auth/onboard", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "Could not create workspace");
        state.pendingInviteCode = "";
        if (j.workspace?.org_id) state.activeOrgId = j.workspace.org_id;
        saveStoredSession();
        await refreshAccountState(true);
        closeAuthModal();
        toast(`✓ Launched ${j.workspace?.name} workspace!`);
        if (payload.org_kind === "owner_operator") {
          window.location.hash = "owner";
        } else {
          window.location.hash = "admin";
        }
      } catch (err) {
        showAuthErr(err.message);
      }
    });

    // Cloud Storage Property Photo Upload inside Add Listing Modal
    el("listing-photo-upload")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const statusEl = el("listing-photo-upload-status");
      if (statusEl) statusEl.textContent = `Uploading ${file.name} to Google Cloud Storage...`;
      try {
        const fd = new FormData();
        fd.append("file", file);
        const r = await window.fetch("/api/v1/media/upload", { method: "POST", body: fd });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "Upload failed");
        const hiddenUrl = el("listing-uploaded-image-url");
        if (hiddenUrl) hiddenUrl.value = j.media.url;
        if (statusEl) {
          statusEl.innerHTML = `<span style="color:#34d399">&#10003; Uploaded to GCS: ${esc(j.media.filename)} (${Math.round(Number(j.media.size_bytes || 0) / 1024)} KB)</span>`;
        }
        toast(`✓ Photo uploaded to Cloud Storage: ${j.media.filename}`);
      } catch (err) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#fb7185">${esc(err.message)}</span>`;
      }
    });

    // Cloud Storage Offering Memorandum PDF Upload inside Add Listing Modal
    el("listing-om-upload")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const statusEl = el("listing-om-upload-status");
      if (statusEl) statusEl.textContent = `Uploading OM PDF ${file.name} to Cloud Storage...`;
      try {
        const fd = new FormData();
        fd.append("file", file);
        const r = await window.fetch("/api/v1/media/upload", { method: "POST", body: fd });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "PDF upload failed");
        const hiddenUrl = el("listing-uploaded-om-url");
        if (hiddenUrl) hiddenUrl.value = j.media.url;
        if (statusEl) {
          statusEl.innerHTML = `<span style="color:#34d399">&#10003; OM PDF Attached: ${esc(j.media.filename)} (${Math.round(Number(j.media.size_bytes || 0) / 1024)} KB)</span>`;
        }
        toast(`✓ Offering Memo PDF uploaded: ${j.media.filename}`);
      } catch (err) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#fb7185">${esc(err.message)}</span>`;
      }
    });

    // Generate Shareable Agent Invite Link
    el("btn-generate-invite")?.addEventListener("click", async () => {
      const email = window.prompt("Enter the licensed agent's work email to generate an invite link:");
      if (!email || !email.includes("@")) return;
      try {
        const r = await window.fetch("/api/v1/auth/invites", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: email.trim(), role: "agent" }),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "Could not create invite");
        const box = el("admin-invite-output");
        // Use URL fragment (#invite=...) on /onboard so invite codes never travel in HTTP request paths or Referer headers (Finding #10)
        const activeFirm = activeOrg()?.name ? `&firm=${encodeURIComponent(activeOrg().name)}` : "";
        const emailFrag = `&email=${encodeURIComponent(email.trim().toLowerCase())}`;
        const shareUrl = `${window.location.origin}/onboard#invite=${encodeURIComponent(j.invite.invite_code)}${activeFirm}&role=agent${emailFrag}`;
        if (box) {
          box.style.display = "block";
          box.innerHTML = `<strong>Shareable Agent Invite Link (${esc(j.invite.invite_code)}):</strong> <code style="user-select:all">${esc(shareUrl)}</code>`;
        }
        toast(`✓ Created invite ${j.invite.invite_code} for ${email}`);
      } catch (err) {
        toast(`Invite error: ${err.message}`);
      }
    });

    // Live Custom Domain DNS Verification
    el("btn-verify-domain-dns")?.addEventListener("click", async () => {
      const domain = el("adm-firm-domain")?.value?.trim();
      const box = el("admin-dns-verify-box");
      if (!domain) return;
      if (box) {
        box.style.display = "block";
        box.innerHTML = `<span class="muted">Checking live DNS CNAME &amp; TXT records for <code>${esc(domain)}</code>...</span>`;
      }
      try {
        const r = await window.fetch("/api/v1/broker/workspace/domain/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ domain }),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "DNS verification error");
        if (box) {
          box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem">
              <strong>Custom Domain DNS (${esc(j.hostname)})</strong>
              <span class="tag ${j.verified ? "green" : "gold"}">${j.verified ? "&#10003; Verified Active" : "Pending DNS Records"}</span>
            </div>
            <div class="muted" style="font-size:0.76rem;margin-bottom:0.45rem">Add either record at your DNS registrar (Cloudflare, GoDaddy, Route 53) to connect your custom brokerage domain:</div>
            ${(j.dns_records || [])
              .map(
                (rec) => `<div style="font-family:var(--mono);font-size:0.74rem;padding:0.35rem 0.55rem;background:var(--bg);border:1px solid var(--border);border-radius:6px;margin-bottom:0.3rem"><strong>${esc(rec.type)}</strong> ${esc(rec.host)} &rarr; ${esc(rec.value)}</div>`,
              )
              .join("")}
          `;
        }
        toast(j.verified ? `✓ Custom domain ${j.hostname} verified live!` : `DNS records generated for ${j.hostname}`);
      } catch (err) {
        if (box) box.innerHTML = `<span style="color:#fb7185">${esc(err.message)}</span>`;
      }
    });

    // Open Invite modal automatically if URL contains ?invite=INV-...
    if (state.pendingInviteCode) {
      openAuthModal("signup");
    }
  }

  window.FactLotAuth = {
    openModal: openAuthModal,
    signOut,
    getState: () => state,
    isSignedIn: () => Boolean(state.session && (state.orgs.length > 0 || state.activeOrgId)),
    getActiveRole: () => (state.session ? activeOrg()?.role || state.activeOrgRole || null : null),
    getActiveOrg: () => activeOrg(),
    refreshAccountState,
  };

  loadStoredSession();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      bindProductionControls();
      refreshAccountState(false);
    });
  } else {
    bindProductionControls();
    refreshAccountState(false);
  }
})();
