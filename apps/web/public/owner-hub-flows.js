/**
 * FactLot Owner-Centric Executive Hub ("Served Dinner + 1-Click Drill Into The Weeds")
 * & Cross-Stakeholder Flow Engine UI (Owner <-> Property Manager <-> Tenant <-> Broker).
 */
(function () {
  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtUsd(n, compact = false) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
    const v = Number(n);
    if (compact) {
      if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
      if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
      if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
    }
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(v);
  }

  function fmtUsdCents(cents) {
    if (cents === null || cents === undefined || !Number.isFinite(Number(cents))) return "—";
    return fmtUsd(Number(cents) / 100, false);
  }

  function toast(msg) {
    if (typeof window.showToast === "function") {
      window.showToast(msg);
      return;
    }
    const el = $("toast-banner");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => el.classList.remove("show"), 4600);
  }

  // =========================================================================
  // SLIDE-OVER "DRILL INTO THE WEEDS" PROOF & AUDIT DRAWER
  // =========================================================================
  function openWeedsDrawer(title, subtitle, htmlContent) {
    if ($("weeds-drawer-title")) $("weeds-drawer-title").textContent = title;
    if ($("weeds-drawer-sub")) $("weeds-drawer-sub").textContent = subtitle || "Verified source facts, formulas & stakeholder audit history";
    if ($("weeds-drawer-body")) $("weeds-drawer-body").innerHTML = htmlContent;
    $("weeds-drawer-modal")?.classList.add("open");
  }

  // =========================================================================
  // 1. OWNER EXECUTIVE HUB ("SERVED DINNER")
  // =========================================================================
  let cachedOwnerHub = null;

  async function loadOwnerHub() {
    try {
      const r = await fetch("/api/v1/flows/owner-hub");
      const j = await r.json();
      if (!j.ok) return;
      cachedOwnerHub = j;

      // Populate Authorized Signer Selector (plus an Unauthorized test option to demo hard 403 control)
      const sigSel = $("ow-hub-signer-select");
      if (sigSel && Array.isArray(j.authorized_signers)) {
        const prev = sigSel.value;
        sigSel.innerHTML =
          j.authorized_signers
            .map(
              (s) =>
                `<option value="${esc(s.full_name)}">${esc(s.full_name)} — ${esc(s.title)} (Limit ${fmtUsd(Number(s.single_approval_limit_cents) / 100, true)})</option>`,
            )
            .join("") +
          `<option value="Unlisted External Person">Test Control: Unlisted Person (Should Block 403)</option>`;
        if (prev && [...sigSel.options].some((o) => o.value === prev)) sigSel.value = prev;
      }

      // Decisions Waiting on You
      const decList = $("ow-hub-decisions");
      const waiting = j.decisions_waiting || [];
      if ($("ow-hub-dec-badge")) {
        $("ow-hub-dec-badge").textContent = waiting.length
          ? `${waiting.length} waiting on you`
          : "All Caught Up ✓";
        $("ow-hub-dec-badge").className = `tag ${waiting.length ? "gold" : "green"}`;
      }
      if (decList) {
        decList.innerHTML =
          waiting
            .map((a) => {
              const amt = Number(a.amount_cents || 0);
              const awaiting2nd = a.status === "awaiting_second_signer";
              return `
                <div class="lead-card" style="border-color:${awaiting2nd ? "rgba(52,211,153,0.45)" : "rgba(201,168,106,0.38)"};padding:0.9rem">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.6rem;flex-wrap:wrap">
                    <div>
                      <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.3rem">
                        <span class="tag gold" style="text-transform:uppercase">${esc(a.source_stakeholder)}</span>
                        ${amt > 0 ? `<span class="tag">${fmtUsdCents(amt)}</span>` : ""}
                        ${a.requires_dual_approval ? `<span class="tag warn">Dual Signer Required</span>` : ""}
                        ${awaiting2nd ? `<span class="tag green">1st Signed: ${esc(a.first_signer_name)}</span>` : ""}
                      </div>
                      <strong style="font-size:0.96rem">${esc(a.title)}</strong>
                    </div>
                  </div>
                  <p style="margin:0.4rem 0 0.7rem;font-size:0.82rem;color:var(--text-soft);line-height:1.5">${esc(a.executive_summary)}</p>
                  <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center">
                    <button class="btn btn-emerald btn-sm" data-ow-sign="${esc(a.id)}" data-dec="approve">${awaiting2nd ? "✓ Countersign (2nd Signer)" : "✓ Approve & Sign"}</button>
                    <button class="btn btn-secondary btn-sm" data-ow-sign="${esc(a.id)}" data-dec="decline">Decline</button>
                    <button class="btn btn-secondary btn-sm" data-ow-weeds-approval="${esc(a.id)}" style="margin-left:auto;border-color:rgba(201,168,106,0.5);color:var(--gold-bright)">Inspect Proof / Into the Weeds &rarr;</button>
                  </div>
                </div>`;
            })
            .join("") ||
          `<div class="notice" style="margin:0"><strong>All Executive Decisions Complete.</strong> Your Property Manager, Broker, and Tax Consultant are executing day-to-day operations — only high-leverage sign-offs appear here.</div>`;

        decList.querySelectorAll("[data-ow-sign]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.owSign;
            const decision = btn.dataset.dec;
            const signerName = $("ow-hub-signer-select")?.value || "Victoria Caldwell";
            const errBox = $("ow-hub-sign-msg");
            const res = await fetch(`/api/v1/flows/approvals/${encodeURIComponent(id)}/sign`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ signer_name: signerName, decision }),
            });
            const out = await res.json();
            if (!res.ok || !out.ok) {
              if (errBox) {
                errBox.style.display = "block";
                errBox.style.borderColor = "rgba(251,113,133,0.45)";
                errBox.style.color = "#fb7185";
                errBox.textContent = `⛔ ${out.error || "Signature refused"}`;
              }
              toast(out.error || "Signature refused");
              return;
            }
            if (errBox) {
              errBox.style.display = "block";
              errBox.style.borderColor = "rgba(52,211,153,0.45)";
              errBox.style.color = "#34d399";
              errBox.textContent = `✓ ${out.message}`;
            }
            toast(`✓ ${out.message}`);
            await refreshAllFlows();
          });
        });

        decList.querySelectorAll("[data-ow-weeds-approval]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const item = [...waiting, ...(j.decisions_completed || [])].find((x) => x.id === btn.dataset.owWeedsApproval);
            if (!item) return;
            const hist = Array.isArray(item.audit_history) ? item.audit_history : [];
            openWeedsDrawer(
              item.title,
              `Prepared by ${item.source_stakeholder.toUpperCase()} · ${item.property_name} · Parcel ${item.parcel_record_id || "Verified"}`,
              `
                <div class="notice" style="margin-top:0"><strong>Executive Summary:</strong> ${esc(item.executive_summary)}</div>
                <h4 style="margin:0.85rem 0 0.4rem">Underlying Proof &amp; Verification Payload</h4>
                <pre style="padding:0.75rem;border-radius:8px;background:var(--bg);border:1px solid var(--border);font-size:0.75rem;overflow:auto">${esc(JSON.stringify(item.proof_payload || {}, null, 2))}</pre>
                <h4 style="margin:0.85rem 0 0.4rem">Immutable Signer &amp; Control Audit Trail</h4>
                ${
                  hist.length
                    ? hist.map((h) => `<div class="lead-card" style="margin-bottom:0.4rem;font-size:0.78rem"><strong>${esc(h.actor)}</strong> — <span class="tag green">${esc(h.action)}</span> <span class="muted">${esc(h.at)}</span><div>${esc(h.note || "")}</div></div>`).join("")
                    : `<div class="muted" style="font-size:0.8rem">No signatures recorded yet — waiting on an authorized Owner signer.</div>`
                }
              `,
            );
          });
        });
      }

      // 4 Live Cross-Stakeholder Progress Trackers
      const trackBox = $("ow-hub-trackers");
      if (trackBox && Array.isArray(j.process_trackers)) {
        trackBox.innerHTML = j.process_trackers
          .map(
            (t) => `
            <div class="lead-card" style="padding:0.85rem">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                <strong style="font-size:0.93rem">${esc(t.title)}</strong>
                <div style="display:flex;align-items:center;gap:0.4rem">
                  <span class="tag ${esc(t.badge_class)}">${esc(t.badge)} · ${t.pct}%</span>
                  <button class="btn btn-secondary btn-sm" data-ow-weeds-tracker="${esc(t.id)}" style="border-color:rgba(201,168,106,0.5);color:var(--gold-bright);padding:0.18rem 0.55rem;font-size:0.74rem">Into the Weeds &rarr;</button>
                </div>
              </div>
              <div style="height:6px;background:var(--bg);border-radius:999px;overflow:hidden;margin:0.5rem 0">
                <div style="height:100%;width:${t.pct}%;background:${t.pct === 100 ? "#34d399" : "linear-gradient(90deg,#c9a86a,#f1d594)"};border-radius:999px;transition:width 0.3s ease"></div>
              </div>
              <div style="font-size:0.82rem;color:var(--text)">${esc(t.headline)}</div>
              <div class="muted" style="font-size:0.74rem;margin-top:0.25rem"><em>Shielded from your plate:</em> ${esc(t.busywork_shielded)}</div>
            </div>`,
          )
          .join("");

        trackBox.querySelectorAll("[data-ow-weeds-tracker]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const tr = j.process_trackers.find((x) => x.id === btn.dataset.owWeedsTracker);
            if (!tr) return;
            openWeedsDrawer(
              tr.title,
              `${tr.pct}% Complete · End-to-End Cross-Stakeholder Proof Trail`,
              `
                <div class="notice" style="margin-top:0"><strong>Status Summary:</strong> ${esc(tr.headline)}<br/><span class="muted">${esc(tr.busywork_shielded)}</span></div>
                <div style="display:grid;gap:0.55rem;margin-top:0.85rem">
                  ${(tr.steps || [])
                    .map(
                      (s, idx) => `
                      <div class="lead-card" style="border-left:3px solid ${s.done ? "#34d399" : "#c9a86a"}">
                        <div style="display:flex;justify-content:space-between;align-items:center">
                          <strong>Step ${idx + 1} · ${esc(s.stakeholder)}</strong>
                          <span class="tag ${s.done ? "green" : "gold"}">${s.done ? "✓ Verified" : "In Progress"}</span>
                        </div>
                        <div style="font-size:0.84rem;margin-top:0.25rem">${esc(s.label)}</div>
                        <div class="muted mono" style="font-size:0.74rem;margin-top:0.3rem">Proof: ${esc(s.proof)}</div>
                      </div>`,
                    )
                    .join("")}
                </div>
              `,
            );
          });
        });
      }

      // Relied On By Others (with Recall With Reason!)
      const relBox = $("ow-hub-relied");
      if (relBox) {
        const pkgs = j.relied_on_by_others || [];
        relBox.innerHTML =
          pkgs
            .slice(0, 6)
            .map((p) => {
              const rels = Array.isArray(p.reliances) ? p.reliances : [];
              const recalled = p.status === "recalled";
              return `
                <div class="lead-card" style="border-color:${recalled ? "rgba(251,113,133,0.45)" : "var(--border)"}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                    <div>
                      <strong>${esc(p.title)}</strong>
                      <div class="muted" style="font-size:0.75rem">${esc(p.property_name)} · Counterparty: ${esc(p.counterparty_name)}${p.certified_by ? ` · Certified by ${esc(p.certified_by)}` : ""}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:0.4rem">
                      <span class="tag ${recalled ? "warn" : p.status === "relied" ? "green" : "gold"}">${recalled ? "RECALLED" : esc(String(p.status).replace(/_/g, " "))}</span>
                      ${!recalled ? `<button class="btn btn-secondary btn-sm" data-ow-recall="${esc(p.id)}" style="font-size:0.72rem;padding:0.2rem 0.5rem">Recall With Reason</button>` : ""}
                    </div>
                  </div>
                  ${
                    recalled
                      ? `<div style="margin-top:0.45rem;font-size:0.78rem;color:#fb7185"><strong>Recalled by ${esc(p.recalled_by || "Owner")}:</strong> ${esc(p.recall_reason)} — Earlier Lender/Investor reliance no longer carries over.</div>`
                      : rels.length
                        ? `<div style="margin-top:0.45rem;font-size:0.76rem;color:#34d399">✓ Relied on by: ${rels.map((x) => `${esc(x.relier_name)} (${esc(x.relier_role)})`).join(" · ")}</div>`
                        : `<div class="muted" style="margin-top:0.35rem;font-size:0.75rem">Awaiting counterparty reliance.</div>`
                  }
                </div>`;
            })
            .join("") || `<div class="muted">No certified exchanges yet.</div>`;

        relBox.querySelectorAll("[data-ow-recall]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.owRecall;
            const reason = window.prompt("Enter mandatory plain-English reason for recalling this certified package (shown to all Lenders & Investors):", "Updated rent roll after tenant CAM adjustment");
            if (!reason || !reason.trim()) return;
            const signerName = $("ow-hub-signer-select")?.value || "Victoria Caldwell";
            const r = await fetch(`/api/v1/flows/custody/${encodeURIComponent(id)}/recall`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ signer_name: signerName, reason: reason.trim() }),
            });
            const out = await r.json();
            if (!r.ok || !out.ok) {
              toast(`⛔ ${out.error || "Recall refused"}`);
              return;
            }
            toast("✓ Package recalled — Lenders & Investors now see RECALLED with your reason.");
            await refreshAllFlows();
          });
        });
      }

      // Broker Activity Rollup for Owner
      const brk = j.broker_activity_rollup || {};
      if ($("ow-brk-listings")) $("ow-brk-listings").textContent = String(brk.active_listings ?? 0);
      if ($("ow-brk-leads")) $("ow-brk-leads").textContent = String(brk.inbound_leads ?? 0);
      if ($("ow-brk-lois")) $("ow-brk-lois").textContent = String(brk.total_lois ?? 0);
      if ($("ow-brk-treqs")) $("ow-brk-treqs").textContent = String(brk.tenant_requirements ?? 0);
    } catch {
      // non-blocking
    }
  }

  // =========================================================================
  // 2. PROPERTY MANAGER KITCHEN (VENDOR COI GATE, >$2.5K ESCALATION, PACKAGE PREP, DISPUTE REPLIES)
  // =========================================================================
  async function loadPmKitchen() {
    try {
      const [vRes, dRes] = await Promise.all([
        fetch("/api/v1/flows/pm/vendors"),
        fetch("/api/v1/flows/disputes"),
      ]);
      const vJson = await vRes.json();
      const dJson = await dRes.json();

      // Populate PM Vendor Dropdown with COI status badges
      const vSel = $("pm-vendor-select");
      if (vSel && vJson.ok) {
        vSel.innerHTML = (vJson.vendors || [])
          .map(
            (v) =>
              `<option value="${esc(v.id)}">${v.coi_valid ? "✓" : "⛔ EXPIRED COI"} ${esc(v.company_name)} (COI exp ${esc(String(v.coi_expires_on).slice(0, 10))})</option>`,
          )
          .join("");
      }

      // Render Expense Disputes on BOTH PM Desk (finding-by-finding reply) & Tenant Desk (submit/withdraw + Estoppel warning!)
      const disputes = dJson.ok ? dJson.disputes || [] : [];
      const pmDispBox = $("pm-disputes-list");
      if (pmDispBox) {
        pmDispBox.innerHTML =
          disputes
            .map((d) => {
              const findings = Array.isArray(d.findings) ? d.findings : [];
              return `
                <div class="lead-card" style="margin-bottom:0.65rem">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                    <div>
                      <strong>${esc(d.title)}</strong>
                      <div class="muted" style="font-size:0.75rem">${esc(d.tenant_name)} · ${esc(d.property_name)} · Disputed: <strong>${fmtUsdCents(d.total_disputed_cents)}</strong> · Credited: <strong style="color:#34d399">${fmtUsdCents(d.total_credited_cents)}</strong></div>
                    </div>
                    <span class="tag ${d.status === "resolved" || d.status === "withdrawn" ? "green" : "warn"}">${esc(d.status.replace(/_/g, " "))}</span>
                  </div>
                  ${d.withdrawal_reason ? `<div class="muted" style="font-size:0.76rem;margin-top:0.35rem"><em>Tenant withdrew with reason:</em> ${esc(d.withdrawal_reason)}</div>` : ""}
                  <div style="display:grid;gap:0.45rem;margin-top:0.55rem">
                    ${findings
                      .map(
                        (f) => `
                        <div style="padding:0.55rem 0.7rem;border-radius:8px;background:var(--bg);border:1px solid var(--border);font-size:0.78rem">
                          <div style="display:flex;justify-content:space-between;gap:0.4rem;flex-wrap:wrap">
                            <strong>${esc(f.category)} (${fmtUsdCents(f.disputed_cents)})</strong>
                            <span class="tag ${f.status === "credit_approved" ? "green" : f.status === "denied_with_reason" ? "warn" : "gold"}">${esc(f.status.replace(/_/g, " "))}</span>
                          </div>
                          <div class="muted" style="font-size:0.73rem;margin-top:0.2rem"><em>${esc(f.lease_section)}:</em> "${esc(f.lease_quote)}"</div>
                          <div style="margin-top:0.2rem">${esc(f.tenant_note)}</div>
                          ${
                            f.pm_reply
                              ? `<div style="margin-top:0.3rem;color:#34d399"><strong>PM Reply:</strong> ${esc(f.pm_reply)}</div>`
                              : d.status !== "withdrawn"
                                ? `<div style="display:flex;gap:0.4rem;margin-top:0.45rem;flex-wrap:wrap">
                                     <button class="btn btn-emerald btn-sm" data-pm-reply="${esc(d.id)}" data-fnd="${esc(f.id)}" data-dec="credit_approved" data-amt="${Number(f.disputed_cents || 0) / 100}">Approve Full Credit (${fmtUsdCents(f.disputed_cents)})</button>
                                     <button class="btn btn-secondary btn-sm" data-pm-reply="${esc(d.id)}" data-fnd="${esc(f.id)}" data-dec="denied_with_reason" data-amt="0">Deny With Lease Reason</button>
                                   </div>`
                                : ""
                          }
                        </div>`,
                      )
                      .join("")}
                  </div>
                </div>`;
            })
            .join("") || `<div class="muted">No tenant expense disputes on file.</div>`;

        pmDispBox.querySelectorAll("[data-pm-reply]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const dispId = btn.dataset.pmReply;
            const fndId = btn.dataset.fnd;
            const dec = btn.dataset.dec;
            const amt = Number(btn.dataset.amt || 0);
            const replyText =
              dec === "credit_approved"
                ? `Verified against lease citation; issuing $${amt.toLocaleString()} credit memo on next monthly ledger.`
                : "Expense verified as recoverable pass-through under Section 4.1 operating cost definition.";
            const r = await fetch(`/api/v1/flows/disputes/${encodeURIComponent(dispId)}/reply`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ finding_id: fndId, decision: dec, credit_dollars: amt, pm_reply: replyText }),
            });
            if (r.ok) {
              toast("✓ PM finding-by-finding reply recorded — synced to Tenant & Owner Hub!");
              await refreshAllFlows();
            }
          });
        });
      }

      // Render Estoppel Waiver Warning & Tenant Disputes inside Tenant Desk
      const openTenantDisputes = disputes.filter((d) => ["open", "pm_responded", "partially_credited"].includes(d.status));
      const warnBanner = $("st-tenant-estoppel-warning");
      if (warnBanner) {
        if (openTenantDisputes.length > 0) {
          const totalAtRisk = openTenantDisputes.reduce((s, d) => s + Number(d.total_disputed_cents || 0), 0);
          warnBanner.style.display = "block";
          warnBanner.innerHTML = `<strong>⚠ Estoppel Safeguard Warning:</strong> You have <strong>${fmtUsdCents(totalAtRisk)}</strong> in open CAM/expense dispute(s). Agreeing to a clean "no claims" estoppel statement may waive your claim — use <strong>Flag Redline Exception</strong> or resolve the dispute first.`;
        } else {
          warnBanner.style.display = "none";
        }
      }
    } catch {
      // non-blocking
    }
  }

  // =========================================================================
  // 3. TENANT SPACE REQUIREMENTS <-> BROKER PROPOSALS & CONFIDENTIAL OM RELEASES
  // =========================================================================
  async function loadRequirementsAndOms() {
    try {
      const [rRes, omRes] = await Promise.all([
        fetch("/api/v1/flows/tenant/requirements"),
        fetch("/api/v1/flows/broker/om-releases"),
      ]);
      const rJson = await rRes.json();
      const omJson = await omRes.json();

      const reqs = rJson.ok ? rJson.requirements || [] : [];

      // Tenant Portal view of their submitted requirements + incoming Broker proposals
      const tReqBox = $("st-tenant-reqs-list");
      if (tReqBox) {
        tReqBox.innerHTML =
          reqs
            .map((rq) => {
              const props = Array.isArray(rq.broker_proposals) ? rq.broker_proposals : [];
              return `
                <div class="lead-card" style="margin-bottom:0.5rem">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;flex-wrap:wrap">
                    <strong>${esc(rq.submarket)} · ${Number(rq.min_sf).toLocaleString()}–${Number(rq.max_sf).toLocaleString()} SF (${esc(rq.asset_class)})</strong>
                    <span class="tag ${rq.status === "proposals_sent" || rq.status === "converted_to_deal" ? "green" : "gold"}">${esc(rq.status.replace(/_/g, " "))}</span>
                  </div>
                  <div class="muted" style="font-size:0.75rem;margin-top:0.2rem">Target: $${(Number(rq.target_rate_psf_cents || 0) / 100).toFixed(2)}/SF · Move-in: ${esc(rq.target_move_in_date)}</div>
                  ${
                    props.length
                      ? `<div style="margin-top:0.45rem;display:grid;gap:0.35rem">${props
                          .map(
                            (p) =>
                              `<div style="padding:0.45rem 0.6rem;border-radius:6px;background:rgba(52,211,153,0.08);border:1px solid rgba(52,211,153,0.3);font-size:0.76rem"><strong>Broker Proposal: ${esc(p.building_name)}</strong> (${Number(p.available_sf || 0).toLocaleString()} SF @ $${esc(p.asking_rate_psf)}/SF · ${esc(p.free_rent_months)} mo free · <code>${esc(p.parcel_record_id)}</code>)<div class="muted">${esc(p.broker_note || "")}</div></div>`,
                          )
                          .join("")}</div>`
                      : `<div class="muted" style="font-size:0.74rem;margin-top:0.25rem">Delivered live to Brokerage Deal OS — awaiting curated space proposals.</div>`
                  }
                </div>`;
            })
            .join("") || `<div class="muted">No space requirements submitted yet.</div>`;
      }

      // Broker Deal OS view of Incoming Tenant Space Requirements (Hand-off #9)
      const brkReqBox = $("broker-tenant-reqs-list");
      if (brkReqBox) {
        brkReqBox.innerHTML =
          reqs
            .map(
              (rq) => `
              <div class="lead-card" style="display:flex;justify-content:space-between;align-items:center;gap:0.7rem;flex-wrap:wrap">
                <div>
                  <span class="tag green" style="margin-right:0.35rem">Tenant Space Req</span>
                  <strong>${esc(rq.tenant_name)} · ${Number(rq.min_sf).toLocaleString()}–${Number(rq.max_sf).toLocaleString()} SF in ${esc(rq.submarket)}</strong>
                  <div class="muted" style="font-size:0.75rem;margin-top:0.15rem">${esc(rq.contact_name)} · Target $${(Number(rq.target_rate_psf_cents || 0) / 100).toFixed(2)}/SF · ${(rq.broker_proposals || []).length} proposal(s) sent</div>
                </div>
                <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
                  <button class="btn btn-secondary btn-sm" data-brk-send-prop="${esc(rq.id)}">Send FactLot Proposal &rarr;</button>
                  ${
                    rq.status !== "converted_to_deal"
                      ? `<button class="btn btn-gold btn-sm" data-brk-conv-req="${esc(rq.id)}">Convert &rarr; Deal</button>`
                      : `<span class="tag green">Deal ${esc(rq.converted_deal_id || "")}</span>`
                  }
                </div>
              </div>`,
            )
            .join("") || `<div class="muted">No incoming tenant space requirements yet.</div>`;

        brkReqBox.querySelectorAll("[data-brk-send-prop]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.brkSendProp;
            const r = await fetch(`/api/v1/flows/tenant/requirements/${encodeURIComponent(id)}/proposal`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                building_name: "Portway Logistics Center — Bldg A · Suite 200",
                parcel_record_id: "par_BDHND3J3CFSFE",
                available_sf: 93888,
                asking_rate_psf: 10.75,
                ti_allowance_psf: 8.5,
                free_rent_months: 3,
                broker_note: "32ft clear height, ESFR, 18 dock-high doors at 500 N Sam Houston Pkwy W, live HCAD roll attached.",
              }),
            });
            const j = await r.json().catch(() => ({}));
            if (r.ok && j.ok !== false) {
              toast("✓ Sent FactLot-backed space proposal directly to Tenant Portal!");
              await loadRequirementsAndOms();
            } else {
              toast(j.error || "Live demo is read-only — sign in to send space proposals.");
            }
          });
        });

        brkReqBox.querySelectorAll("[data-brk-conv-req]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.brkConvReq;
            const r = await fetch(`/api/v1/flows/tenant/requirements/${encodeURIComponent(id)}/convert`, { method: "POST" });
            const j = await r.json().catch(() => ({}));
            if (r.ok && j.ok) {
              toast(`✓ Converted Tenant Space Requirement into Broker Deal (${j.deal.id})!`);
              await loadRequirementsAndOms();
              window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
            } else {
              toast(j.error || "Live demo is read-only — sign in to convert space requirements.");
            }
          });
        });
      }

      // Broker Confidential Sale Memorandum (OM) Releases & >$10M Approval Gate
      const omBox = $("broker-om-releases-rows");
      if (omBox && omJson.ok) {
        omBox.innerHTML =
          (omJson.releases || [])
            .map((o) => {
              const awaiting = o.status === "awaiting_broker_approval";
              return `
                <tr>
                  <td><strong>${esc(o.listing_name)}</strong><div class="muted" style="font-size:0.73rem">Prepared by ${esc(o.prepared_by_agent)}</div></td>
                  <td><strong>${esc(o.recipient_name)}</strong><div class="muted" style="font-size:0.73rem">${esc(o.recipient_firm)} · ${esc(o.recipient_email)}</div></td>
                  <td class="num"><strong>${fmtUsdCents(o.asking_price_cents)}</strong><div class="muted" style="font-size:0.71rem">${o.requires_broker_approval ? "> $10M Gate" : "Standard"}</div></td>
                  <td><span class="tag ${o.status === "released" ? "green" : "warn"}">${esc(o.status.replace(/_/g, " "))}</span></td>
                  <td>
                    ${
                      awaiting
                        ? `<button class="btn btn-emerald btn-sm" data-approve-om="${esc(o.id)}">Managing Broker Approve &rarr;</button>`
                        : `<code class="mono" style="font-size:0.7rem">${esc(o.release_token)}</code>`
                    }
                  </td>
                </tr>`;
            })
            .join("") || `<tr><td colspan="5" class="muted">No confidential OM releases yet.</td></tr>`;

        omBox.querySelectorAll("[data-approve-om]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.approveOm;
            const r = await fetch(`/api/v1/flows/broker/om-releases/${encodeURIComponent(id)}/approve`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ broker_name: "Jordan Vance (Managing Principal)" }),
            });
            if (r.ok) {
              toast("✓ Managing Broker approved >$10M Confidential OM release!");
              await loadRequirementsAndOms();
            }
          });
        });
      }
    } catch {
      // non-blocking
    }
  }

  // =========================================================================
  // 4. ROLE-SCOPED LIVE FACTLOT DATABASE LOOKUP (cre-record-pg)
  // =========================================================================
  async function runFactlotDbLookup(role, targetTbodyId, queryInputId, typeSelectId) {
    const tbody = $(targetTbodyId);
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="5" class="muted">Querying live FactLot registry (87,717 Harris County HCAD / 1,099,275 U.S. parcels)...</td></tr>`;
    const q = $(queryInputId)?.value?.trim() || "";
    const type = $(typeSelectId)?.value || "";
    try {
      const qs = new URLSearchParams({ role, county: "201", limit: "6" });
      if (q) qs.set("q", q);
      if (type) qs.set("type", type);
      const r = await fetch(`/api/v1/flows/factlot-db?${qs.toString()}`);
      const j = await r.json();
      if (!j.ok) {
        tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(j.error || "Lookup failed")}</td></tr>`;
        return;
      }
      tbody.innerHTML =
        (j.rows || [])
          .map(
            (p) => `
            <tr>
              <td><strong>${esc(p.situs_address || p.address || "Harris County Parcel")}</strong><div class="muted mono" style="font-size:0.72rem">${esc(p.record_id)}</div></td>
              <td><span class="tag">${esc(p.property_type || "commercial")}</span></td>
              <td class="num">${p.building_area_sf ? Number(p.building_area_sf).toLocaleString() + " SF" : "—"}</td>
              <td class="num"><strong>${fmtUsd(p.latest_value)}</strong></td>
              <td class="muted" style="font-size:0.74rem">${esc(j.scope_label)}</td>
            </tr>`,
          )
          .join("") || `<tr><td colspan="5" class="muted">No matching parcels found.</td></tr>`;
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="5" class="muted">Error: ${esc(e.message)}</td></tr>`;
    }
  }

  // =========================================================================
  // 5. BIND FORMS & ACTIONS
  // =========================================================================
  function bindFlowEvents() {
    $("btn-close-weeds-drawer")?.addEventListener("click", () => $("weeds-drawer-modal")?.classList.remove("open"));
    $("weeds-drawer-modal")?.addEventListener("click", (e) => {
      if (e.target.id === "weeds-drawer-modal") $("weeds-drawer-modal").classList.remove("open");
    });

    // PM Work Order Dispatch (COI Gate + >$2,500 Auto-Escalation)
    $("pm-dispatch-wo-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const msgBox = $("pm-dispatch-msg");
      const r = await fetch("/api/v1/flows/pm/work-orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: fd.get("title"),
          vendor_id: fd.get("vendor_id"),
          category: fd.get("category"),
          priority: fd.get("priority"),
          estimated_cost_dollars: Number(fd.get("estimated_cost_dollars") || 0),
          property_name: "Portway Logistics Center — Bldg A",
          tenant_name: "Sabine Intermodal Freight LLC",
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        if (msgBox) {
          msgBox.style.display = "block";
          msgBox.style.color = "#fb7185";
          msgBox.textContent = `⛔ ${j.error || "Work order blocked"}`;
        }
        toast(j.error || "Work order blocked by PM control");
        return;
      }
      if (msgBox) {
        msgBox.style.display = "block";
        msgBox.style.color = "#34d399";
        msgBox.textContent = j.escalated_to_owner
          ? `✓ Cost exceeds $2,500 PM limit — automatically routed to Owner's "Decisions Waiting on You" queue (${j.owner_approval_id})!`
          : `✓ Dispatched to COI-verified vendor (${j.work_order.id}) without bothering the Owner.`;
      }
      e.target.reset();
      toast(j.escalated_to_owner ? "✓ Work order >$2,500 escalated to Owner Hub!" : "✓ Work order dispatched within PM limit!");
      await refreshAllFlows();
    });

    // PM Prepare Monthly/Quarterly Package -> Lands on Owner's Plate
    $("btn-pm-prepare-pkg")?.addEventListener("click", async () => {
      const r = await fetch("/api/v1/flows/pm/prepare-package", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          period_label: "Q1 2027",
          property_name: "Greater Houston 3-Asset Portfolio",
          collections_pct: 97.6,
          variance_note: "All anchor bays 100% current; OpEx 2.1% favorable to budget.",
        }),
      });
      const j = await r.json();
      if (j.ok) {
        toast("✓ PM prepared Q1 2027 Owner Package — ready for 1-click Owner Certification!");
        await refreshAllFlows();
      }
    });

    // Tenant Submit CAM Expense Dispute Finding -> PM
    $("st-tenant-dispute-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch("/api/v1/flows/disputes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tenant_name: $("st-tenant-select")?.value || "Sabine Intermodal Freight LLC",
          title: fd.get("title"),
          category: fd.get("category"),
          disputed_dollars: Number(fd.get("disputed_dollars") || 0),
          lease_section: fd.get("lease_section"),
          lease_quote: fd.get("lease_quote"),
          tenant_note: fd.get("tenant_note"),
        }),
      });
      const j = await r.json();
      if (j.ok) {
        e.target.reset();
        toast("✓ Lease-cited CAM finding sent to Property Manager (Owner shielded from back-and-forth)!");
        await refreshAllFlows();
      }
    });

    // Tenant Submit Space Requirement -> Broker Deal OS (Hand-off #9)
    $("st-tenant-req-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch("/api/v1/flows/tenant/requirements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tenant_name: $("st-tenant-select")?.value || "Sabine Intermodal Freight LLC",
          submarket: fd.get("submarket"),
          asset_class: fd.get("asset_class"),
          min_sf: Number(fd.get("min_sf") || 35000),
          max_sf: Number(fd.get("max_sf") || 75000),
          target_rate_psf: Number(fd.get("target_rate_psf") || 10.25),
          target_move_in_date: fd.get("target_move_in_date") || "2027-06-01",
          requirements_notes: fd.get("requirements_notes"),
        }),
      });
      const j = await r.json();
      if (j.ok) {
        e.target.reset();
        toast("✓ Space requirement sent live to Brokerage Deal OS!");
        await loadRequirementsAndOms();
        await loadOwnerHub();
      }
    });

    // Broker Confidential OM Release Form
    $("broker-om-release-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = $("broker-om-err");
      if (errEl) errEl.style.display = "none";
      const r = await fetch("/api/v1/flows/broker/om-releases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          listing_name: fd.get("listing_name"),
          asking_price_dollars: Number(fd.get("asking_price_dollars") || 12500000),
          recipient_name: fd.get("recipient_name"),
          recipient_firm: fd.get("recipient_firm"),
          recipient_email: fd.get("recipient_email"),
          nda_accepted: fd.get("nda_accepted") === "on",
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        if (errEl) {
          errEl.style.display = "block";
          errEl.textContent = `⛔ ${j.error}`;
        }
        return;
      }
      e.target.reset();
      toast(`✓ ${j.message}`);
      await loadRequirementsAndOms();
    });

    // Live FactLot Database Lookup Buttons (Owner & Tenant)
    $("btn-ow-factlot-search")?.addEventListener("click", () => {
      runFactlotDbLookup("owner", "ow-factlot-db-rows", "ow-factlot-q", "ow-factlot-type");
    });
    $("btn-tenant-factlot-search")?.addEventListener("click", () => {
      runFactlotDbLookup("tenant", "tenant-factlot-db-rows", "tenant-factlot-q", "tenant-factlot-type");
    });
  }

  async function refreshAllFlows() {
    const role = window.FactLotAuth?.getActiveRole?.();
    const isDemo = !window.FactLotAuth?.isSignedIn?.();
    const tasks = [];
    if (isDemo || ["owner", "pm"].includes(role)) {
      tasks.push(loadOwnerHub());
    }
    if (isDemo || ["owner", "pm", "tenant"].includes(role)) {
      tasks.push(loadPmKitchen());
    }
    if (isDemo || ["broker", "agent", "assistant", "tenant", "owner"].includes(role)) {
      tasks.push(loadRequirementsAndOms());
    }
    await Promise.all(tasks);
    if (window.location.hash === "#stakeholders") {
      window.FactLotStakeholders?.refreshAll?.();
    }
  }

  window.FactLotFlows = { refreshAllFlows, openWeedsDrawer };

  document.addEventListener("DOMContentLoaded", () => {
    bindFlowEvents();
    refreshAllFlows();
    const role = window.FactLotAuth?.getActiveRole?.();
    const isDemo = !window.FactLotAuth?.isSignedIn?.();
    if (isDemo || ["owner", "pm"].includes(role)) {
      runFactlotDbLookup("owner", "ow-factlot-db-rows", "ow-factlot-q", "ow-factlot-type");
    }
    if (isDemo || ["tenant", "pm"].includes(role)) {
      runFactlotDbLookup("tenant", "tenant-factlot-db-rows", "tenant-factlot-q", "tenant-factlot-type");
    }
  });

  window.addEventListener("factlot:workspace-changed", () => {
    refreshAllFlows();
  });
})();
