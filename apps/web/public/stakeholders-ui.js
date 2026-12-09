/**
 * FactLot Unified 10-Stakeholder Operating System & Agent-First Console UI
 * Connects live to PostgreSQL 17 FORCE RLS endpoints:
 *   - /api/v1/stakeholders/* (overview, custody, tax, tenant/portal, work-orders, lois, legal/verify-quote)
 *   - /api/v1/broker/workspace/* (incoming mandates, LOI conversion, Draft-First AI approvals)
 *   - /a2a & /mcp (Google A2A JSON-RPC 2.0 + 63 operational MCP tools)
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
    window._toastTimer = setTimeout(() => el.classList.remove("show"), 4200);
  }

  const ROLE_META = {
    broker: { label: "Managing Broker", desk: "broker", scope: "Deal Pipeline, Commission Splits, Website Publish, Gate Approvals" },
    agent: { label: "Brokerage Agent", desk: "broker", scope: "Deals, Listing Drafts, Marketing Kits, eSign" },
    assistant: { label: "Deal Coordinator / Assistant", desk: "broker", scope: "Draft-Only Prep, Document Intake, Listing Drafts" },
    owner: { label: "Commercial Owner", desk: "owner", scope: "Asset OS, Rent Ledger, CAM, Custody Certify, Mandates" },
    pm: { label: "Property Manager (PM)", desk: "tenant-pm", scope: "Rent Ledger, Work Orders, COI Ops, Estoppel Prep" },
    tenant: { label: "Commercial Tenant", desk: "tenant-pm", scope: "Single-Tenant Scoped Portal, Estoppel Confirm/Redline" },
    lender: { label: "Institutional Lender", desk: "diligence", scope: "Debt Sizing, RFC 6962 Merkle Verification & Reliance" },
    tax_consultant: { label: "TX Tax Consultant", desk: "tax", scope: "TX §41.43 / §42.26 Unequal Appraisal & ARB Hearings" },
    attorney: { label: "CRE Attorney / Counsel", desk: "diligence", scope: "Verbatim Clause Verify, Use Conflicts, Custody Reliance" },
    investor: { label: "Institutional Investor", desk: "diligence", scope: "Underwriting, Structured LOIs, Certified Data Rooms" },
  };

  let activeDesk = "tenant-pm";
  let currentTenantName = "Sabine River Industrial Supply, Inc.";

  function switchDesk(deskName) {
    activeDesk = deskName;
    document.querySelectorAll("[data-st-desk]").forEach((btn) => {
      const isAct = btn.dataset.stDesk === deskName;
      btn.classList.toggle("btn-gold", isAct);
      btn.classList.toggle("btn-secondary", !isAct);
    });
    document.querySelectorAll(".st-desk-panel").forEach((p) => {
      p.style.display = p.id === `st-desk-${deskName}` ? "block" : "none";
    });
  }

  // =========================================================================
  // 1. LIVE 10-STAKEHOLDER OVERVIEW & FLOW MAP
  // =========================================================================
  async function loadOverview() {
    try {
      const r = await fetch("/api/v1/stakeholders/overview");
      const j = await r.json();
      if (!j.ok) return;
      const f = j.live_flows || {};
      if ($("st-kpi-mandates")) $("st-kpi-mandates").textContent = String(f.owner_to_broker_mandates ?? 0);
      if ($("st-kpi-lois")) $("st-kpi-lois").textContent = String(f.investor_to_broker_lois ?? 0);
      if ($("st-kpi-custody")) $("st-kpi-custody").textContent = String(f.custody_packages ?? 0);
      if ($("st-kpi-custody-sub")) {
        $("st-kpi-custody-sub").textContent = `${f.tenant_confirmed_estoppels ?? 0} confirmed · ${f.verified_merkle_reliances ?? 0} Merkle reliances`;
      }
      if ($("st-kpi-tax")) $("st-kpi-tax").textContent = fmtUsd((f.estimated_tax_savings_cents || 0) / 100, true);
      if ($("st-kpi-tax-sub")) $("st-kpi-tax-sub").textContent = `${f.active_tax_protest_cases ?? 0} active TX §42.26 cases`;
      if ($("st-kpi-wo")) $("st-kpi-wo").textContent = String(f.open_work_orders ?? 0);

      const grid = $("st-role-matrix");
      if (grid && Array.isArray(j.stakeholders)) {
        grid.innerHTML = j.stakeholders
          .map((s) => {
            const meta = ROLE_META[s.role] || { label: s.role, desk: "diligence", scope: "" };
            return `
              <div class="mini-stat" style="cursor:pointer;transition:border-color 0.15s ease" data-jump-role="${esc(s.role)}" data-jump-desk="${esc(meta.desk)}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem">
                  <span class="mini-stat-lbl" style="color:var(--gold-bright)">${esc(meta.label)}</span>
                  <span class="tag green" style="font-size:0.62rem;padding:0.1rem 0.4rem">${s.permission_count} perms</span>
                </div>
                <div style="font-size:0.75rem;color:var(--text-soft);margin-top:0.35rem;line-height:1.45">${esc(meta.scope)}</div>
                <div class="mono" style="font-size:0.65rem;color:var(--text-dim);margin-top:0.4rem">role: ${esc(s.role)}</div>
              </div>`;
          })
          .join("");

        grid.querySelectorAll("[data-jump-desk]").forEach((card) => {
          card.addEventListener("click", () => {
            const desk = card.dataset.jumpDesk;
            if (desk === "broker" || desk === "owner") {
              if (typeof window.switchView === "function") {
                window.location.hash = desk;
                window.switchView(desk);
              }
            } else {
              switchDesk(desk);
              $(`st-desk-${desk}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
            }
          });
        });
      }
    } catch {
      // non-blocking
    }
  }

  // =========================================================================
  // 2. DESK 1: SCOPED TENANT PORTAL & PM WORK ORDERS
  // =========================================================================
  async function loadTenantPortal(tenantName) {
    if (tenantName) currentTenantName = tenantName;
    try {
      const r = await fetch(`/api/v1/stakeholders/tenant/portal?tenant=${encodeURIComponent(currentTenantName)}`);
      const j = await r.json();
      if (!j.ok) return;

      const sel = $("st-tenant-select");
      if (sel && Array.isArray(j.available_demo_tenants) && j.available_demo_tenants.length) {
        const curVal = j.tenant_scope || currentTenantName;
        sel.innerHTML = j.available_demo_tenants
          .map((t) => `<option value="${esc(t)}"${t === curVal ? " selected" : ""}>${esc(t)}</option>`)
          .join("");
      }

      const leaseBox = $("st-tenant-lease-box");
      if (leaseBox) {
        const l = j.lease;
        const p = j.property_summary;
        if (!l) {
          leaseBox.innerHTML = `<div class="muted">No active lease found for this tenant scope.</div>`;
        } else {
          const monthlyCents = Number(l.base_rent_cents_mo ?? l.monthly_base_rent_cents ?? 0);
          const rentAnnual = monthlyCents * 12;
          const sf = Number(l.rentable_sf ?? l.leased_sf ?? 0);
          const suite = l.suite_label || l.suite || "A";
          const startDate = l.commencement_on || l.start_date || "—";
          const endDate = l.expiration_on || l.end_date || "—";
          const delinq =
            l.delinquency_cents !== undefined
              ? Number(l.delinquency_cents || 0)
              : Math.max(0, Number(l.billed_ytd_cents || 0) - Number(l.collected_ytd_cents || 0));
          leaseBox.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.75rem;flex-wrap:wrap;margin-bottom:0.8rem">
              <div>
                <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.12em;color:var(--gold-bright)">Strictly Isolated Single-Tenant View</div>
                <h3 style="margin:0.15rem 0 0;font-size:1.15rem">${esc(l.tenant_name)}</h3>
                <div class="muted" style="font-size:0.8rem">${esc(p?.name || l.property_name || "")} · Suite ${esc(suite)} · ${esc(p?.address || "")}</div>
              </div>
              <span class="tag green">Zero Co-Tenant Leakage</span>
            </div>
            <div class="comm-metrics" style="grid-template-columns:repeat(4,1fr);margin-top:0">
              <div class="mini-stat"><div class="mini-stat-lbl">Leased Area</div><div class="mini-stat-val">${sf.toLocaleString()} SF</div><div class="mini-stat-sub">${esc(l.lease_type || "NNN")}</div></div>
              <div class="mini-stat"><div class="mini-stat-lbl">Monthly Base Rent</div><div class="mini-stat-val">${fmtUsdCents(monthlyCents)}</div><div class="mini-stat-sub">${fmtUsdCents(rentAnnual)} / yr</div></div>
              <div class="mini-stat"><div class="mini-stat-lbl">Lease Term</div><div class="mini-stat-val" style="font-size:1rem">${esc(startDate)} → ${esc(endDate)}</div><div class="mini-stat-sub">COI &amp; Option Tracked</div></div>
              <div class="mini-stat"><div class="mini-stat-lbl">Open Balance</div><div class="mini-stat-val" style="color:${delinq > 0 ? "#fbbf24" : "#34d399"}">${fmtUsdCents(delinq)}</div><div class="mini-stat-sub">${delinq > 0 ? "Action Required" : "Account Current"}</div></div>
            </div>`;
        }
      }

      // Render Estoppels assigned to this tenant
      const estBox = $("st-tenant-estoppels");
      if (estBox) {
        const list = j.estoppels || [];
        estBox.innerHTML = list.length
          ? list
              .map(
                (pkg) => `
              <div class="lead-card" style="margin-bottom:0.55rem">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                  <div>
                    <strong>${esc(pkg.title)}</strong>
                    <div class="muted" style="font-size:0.75rem">${esc(pkg.property_name)} · Root: <code class="mono">${esc(String(pkg.merkle_root || "").slice(0, 22))}…</code></div>
                  </div>
                  <span class="tag ${pkg.status === "counterparty_confirmed" || pkg.status === "relied" ? "green" : pkg.status === "disputed" ? "warn" : "gold"}">${esc(pkg.status)}</span>
                </div>
                <div style="display:flex;gap:0.5rem;margin-top:0.6rem;flex-wrap:wrap">
                  <button class="btn btn-emerald btn-sm" data-confirm-estoppel="${esc(pkg.id)}" data-decision="confirm">&#10003; Confirm Estoppel Accurate</button>
                  <button class="btn btn-secondary btn-sm" data-confirm-estoppel="${esc(pkg.id)}" data-decision="redline">Flag Redline Exception</button>
                </div>
              </div>`,
              )
              .join("")
          : `<div class="muted">No pending estoppel certificates for ${esc(j.tenant_scope)}. Certify one in Owner Asset OS or Custody Exchange!</div>`;

        estBox.querySelectorAll("[data-confirm-estoppel]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.confirmEstoppel;
            const decision = btn.dataset.decision;
            const res = await fetch(`/api/v1/stakeholders/custody/${encodeURIComponent(id)}/confirm`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                signer_name: `${currentTenantName} Authorized Officer`,
                signer_title: "VP Real Estate & Operations",
                decision,
              }),
            });
            const out = await res.json();
            if (!res.ok || !out.ok) {
              toast(`⚠ ${out.error || "Unable to confirm estoppel"}`);
              return;
            }
            if (out.ok) {
              toast(decision === "confirm" ? "✓ Tenant confirmed estoppel — synced to Owner & Lender Custody Desk!" : "✓ Redline exception recorded — your open expense claim is preserved!");
              await refreshAll();
              window.FactLotFlows?.refreshAllFlows?.();
            }
          });
        });
      }
    } catch {
      // ignore
    }
  }

  async function loadWorkOrders() {
    try {
      const r = await fetch("/api/v1/stakeholders/work-orders");
      const j = await r.json();
      const tbody = $("st-work-orders-rows");
      if (!tbody || !j.ok) return;
      const rows = j.work_orders || [];
      const nextMap = {
        open: "in_progress",
        in_progress: "awaiting_owner_approval",
        awaiting_owner_approval: "resolved",
      };
      tbody.innerHTML =
        rows
          .map((w) => {
            const nextStatus = nextMap[w.status];
            const tagCls = w.status === "resolved" ? "green" : w.status === "awaiting_owner_approval" ? "warn" : "gold";
            return `
              <tr>
                <td><strong>${esc(w.title)}</strong><div class="muted" style="font-size:0.74rem">${esc(w.property_name)} · ${esc(w.tenant_name)}</div></td>
                <td><span class="tag">${esc(w.category)}</span> <span class="tag ${w.priority === "urgent" || w.priority === "high" ? "warn" : ""}">${esc(w.priority)}</span></td>
                <td class="num">${fmtUsdCents(w.estimated_cost_cents)}</td>
                <td><span class="tag ${tagCls}">${esc(w.status.replace(/_/g, " "))}</span></td>
                <td>
                  ${nextStatus ? `<button class="btn btn-secondary btn-sm" data-adv-wo="${esc(w.id)}" data-next-status="${esc(nextStatus)}">Advance → ${esc(nextStatus.replace(/_/g, " "))}</button>` : `<span class="tag green">Completed</span>`}
                </td>
              </tr>`;
          })
          .join("") || `<tr><td colspan="5" class="muted">No active work orders or COI requests.</td></tr>`;

      tbody.querySelectorAll("[data-adv-wo]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.advWo;
          const status = btn.dataset.nextStatus;
          const res = await fetch(`/api/v1/stakeholders/work-orders/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ status }),
          });
          if (res.ok) {
            toast(`✓ Work order moved to "${status.replace(/_/g, " ")}"`);
            await Promise.all([loadWorkOrders(), loadOverview()]);
          }
        });
      });
    } catch {
      // ignore
    }
  }

  // =========================================================================
  // 3. DESK 2: LENDER / INVESTOR / ATTORNEY DILIGENCE & LOIs
  // =========================================================================
  async function loadCustodyDesk() {
    try {
      const r = await fetch("/api/v1/stakeholders/custody");
      const j = await r.json();
      const tbody = $("st-custody-rows");
      if (!tbody || !j.ok) return;
      const pkgs = j.packages || [];
      tbody.innerHTML =
        pkgs
          .map((p) => {
            const relCount = Array.isArray(p.reliances) ? p.reliances.length : 0;
            const dispCount = Array.isArray(p.disputes) ? p.disputes.length : 0;
            const statusCls = p.status === "relied" || p.status === "counterparty_confirmed" ? "green" : p.status === "disputed" ? "warn" : "gold";
            return `
              <tr>
                <td>
                  <strong>${esc(p.title)}</strong>
                  <div class="muted" style="font-size:0.74rem">${esc(p.property_name)} · Counterparty: ${esc(p.counterparty_name)}</div>
                </td>
                <td><code class="mono" style="font-size:0.72rem">${esc(String(p.merkle_root || "").slice(0, 24))}…</code><div class="muted" style="font-size:0.72rem">${(p.facts || []).length} signed facts</div></td>
                <td>
                  <span class="tag ${statusCls}">${esc(p.status.replace(/_/g, " "))}</span>
                  <div class="muted" style="font-size:0.72rem;margin-top:0.2rem">${relCount} reliances · ${dispCount} disputes</div>
                </td>
                <td>
                  <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                    <button class="btn btn-emerald btn-sm" data-rely-pkg="${esc(p.id)}" data-role="lender" data-dec="rely">&#10003; Lender Verify &amp; Rely</button>
                    <button class="btn btn-secondary btn-sm" data-rely-pkg="${esc(p.id)}" data-role="attorney" data-dec="rely">Counsel Rely</button>
                  </div>
                </td>
              </tr>`;
          })
          .join("") || `<tr><td colspan="4" class="muted">No custody packages yet — certify one from Owner Asset OS!</td></tr>`;

      tbody.querySelectorAll("[data-rely-pkg]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.relyPkg;
          const role = btn.dataset.role || "lender";
          const res = await fetch(`/api/v1/stakeholders/custody/${encodeURIComponent(id)}/rely`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              relier_name: role === "lender" ? "Texas Institutional Credit Desk" : "Bayou CRE Real Estate Counsel",
              relier_role: role,
              decision: "rely",
            }),
          });
          const out = await res.json();
          if (out.ok) {
            toast(`✓ RFC 6962 Merkle root recomputed & verified (${out.merkle_verified ? "MATCH" : "CHECK"}) — reliance receipt logged!`);
            await Promise.all([loadCustodyDesk(), loadOverview()]);
          }
        });
      });
    } catch {
      // ignore
    }
  }

  async function loadInvestorLois() {
    try {
      const r = await fetch("/api/v1/stakeholders/lois");
      const j = await r.json();
      const tbody = $("st-lois-rows");
      if (!tbody || !j.ok) return;
      const lois = j.lois || [];
      tbody.innerHTML =
        lois
          .map((l) => {
            const converted = l.status === "converted_to_deal";
            return `
              <tr>
                <td><strong>${esc(l.listing_name)}</strong><div class="muted" style="font-size:0.74rem">${esc(l.investor_name)} · ${esc(l.investor_firm)}</div></td>
                <td class="num"><strong>${fmtUsdCents(l.offer_price_cents)}</strong><div class="muted" style="font-size:0.72rem">EM: ${fmtUsdCents(l.earnest_money_cents)}</div></td>
                <td><span class="tag">${esc(l.financing_type || "Reported")}</span><div class="muted" style="font-size:0.72rem">${esc(l.feasibility_days ?? l.diligence_days ?? "—")}d Feasibility / ${esc(l.closing_days ?? "—")}d Close</div></td>
                <td><span class="tag ${converted ? "green" : "gold"}">${esc(l.status.replace(/_/g, " "))}</span></td>
                <td>
                  ${
                    converted
                      ? `<span class="tag green">Deal ${esc(l.converted_deal_id || "")}</span>`
                      : `<button class="btn btn-gold btn-sm" data-convert-loi="${esc(l.id)}">Convert → Broker Deal</button>`
                  }
                </td>
              </tr>`;
          })
          .join("") || `<tr><td colspan="5" class="muted">No investor LOIs submitted yet — submit one below or from the public brokerage website!</td></tr>`;

      tbody.querySelectorAll("[data-convert-loi]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.convertLoi;
          const res = await fetch(`/api/v1/stakeholders/lois/${encodeURIComponent(id)}/convert`, { method: "POST" });
          const out = await res.json();
          if (out.ok) {
            toast(`✓ Converted Investor LOI into live Broker Deal (${out.deal.id}) in Under Contract!`);
            await refreshAll();
            window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
          }
        });
      });
    } catch {
      // ignore
    }
  }

  // =========================================================================
  // 4. DESK 3: TEXAS TAX CONSULTANT EQUITY PROTEST WORKBENCH
  // =========================================================================
  async function loadTaxCases() {
    try {
      const r = await fetch("/api/v1/stakeholders/tax/cases");
      const j = await r.json();
      const tbody = $("st-tax-rows");
      if (!tbody || !j.ok) return;
      const cases = j.cases || [];
      tbody.innerHTML =
        cases
          .map((c) => {
            const assessed = Number(c.assessed_value_cents || 0);
            const proposed = Number(c.proposed_value_cents || assessed);
            const settled = c.settled_value_cents ? Number(c.settled_value_cents) : null;
            const statusCls = c.status === "settled" ? "green" : c.status === "protest_filed" ? "gold" : "";
            return `
              <tr>
                <td>
                  <strong>${esc(c.property_name)}</strong>
                  <div class="muted" style="font-size:0.74rem">${esc(c.county)} County · ${c.tax_year} · Deadline: <strong>${esc(c.protest_deadline)}</strong></div>
                </td>
                <td class="num">${fmtUsdCents(assessed)}</td>
                <td class="num"><strong>${fmtUsdCents(settled ?? proposed)}</strong><div class="muted" style="font-size:0.72rem">${settled ? "Settled ARB Value" : "TX §42.26 Proposed"}</div></td>
                <td class="num" style="color:#34d399"><strong>${fmtUsdCents(c.estimated_savings_cents)}/yr</strong></td>
                <td><span class="tag ${statusCls}">${esc(c.status.replace(/_/g, " "))}</span></td>
                <td>
                  ${
                    c.status !== "settled"
                      ? `<div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                           ${c.status !== "protest_filed" ? `<button class="btn btn-secondary btn-sm" data-tax-status="${esc(c.id)}" data-next="protest_filed">File Protest</button>` : ""}
                           <button class="btn btn-emerald btn-sm" data-tax-settle="${esc(c.id)}" data-proposed="${Math.round(proposed / 100)}">Settle ARB</button>
                         </div>`
                      : `<span class="tag green">Synced to Owner</span>`
                  }
                </td>
              </tr>`;
          })
          .join("") || `<tr><td colspan="6" class="muted">No TX tax protest cases yet.</td></tr>`;

      tbody.querySelectorAll("[data-tax-status]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.taxStatus;
          const res = await fetch(`/api/v1/stakeholders/tax/cases/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ status: btn.dataset.next }),
          });
          if (res.ok) {
            toast("✓ Tax protest filed with Appraisal Review Board (ARB).");
            await Promise.all([loadTaxCases(), loadOverview()]);
          }
        });
      });

      tbody.querySelectorAll("[data-tax-settle]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.taxSettle;
          const settledDollars = Number(btn.dataset.proposed || 15000000);
          const res = await fetch(`/api/v1/stakeholders/tax/cases/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              status: "settled",
              settled_value_dollars: settledDollars,
              notes: `ARB equity settlement recorded at ${fmtUsd(settledDollars)} under TX Tax Code §41.43(b)(3).`,
            }),
          });
          if (res.ok) {
            toast(`✓ ARB settlement recorded at ${fmtUsd(settledDollars)} — tax savings synced to Owner Asset OS!`);
            await Promise.all([loadTaxCases(), loadOverview()]);
          }
        });
      });
    } catch {
      // ignore
    }
  }

  // =========================================================================
  // 5. DESK 4: AGENT-FIRST MCP & GOOGLE A2A LIVE CONSOLE
  // =========================================================================
  async function loadMcpToolsSummary() {
    try {
      const r = await fetch("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const j = await r.json();
      const tools = j.result?.tools || [];
      if ($("st-mcp-count")) $("st-mcp-count").textContent = `${tools.length} Live MCP Tools`;
      const box = $("st-mcp-tools-list");
      if (box && tools.length) {
        const platformTools = tools.filter((t) => String(t.name).startsWith("platform_"));
        const coreTools = tools.filter((t) => !String(t.name).startsWith("platform_")).slice(0, 14);
        box.innerHTML = [...platformTools, ...coreTools]
          .map(
            (t) =>
              `<div style="display:flex;justify-content:space-between;align-items:center;padding:0.4rem 0.6rem;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);font-size:0.76rem">
                <code class="mono" style="color:${String(t.name).startsWith("platform_") ? "#34d399" : "var(--gold-bright)"}">${esc(t.name)}</code>
                <span class="muted" style="max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.description || "")}</span>
              </div>`,
          )
          .join("");
      }
    } catch {
      // ignore
    }
  }

  async function runA2aTask(messageText, role) {
    const outEl = $("st-a2a-output");
    if (!outEl) return;
    outEl.textContent = "Executing live Google A2A JSON-RPC 2.0 task (tasks/send) via Vertex AI Gemini 3 Flash + operational MCP tools...";
    try {
      const r = await fetch("/a2a", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: `ui_${Date.now().toString(36)}`,
          method: "tasks/send",
          params: {
            role: role || "broker",
            message: {
              role: "user",
              parts: [{ type: "text", text: messageText }],
            },
          },
        }),
      });
      const j = await r.json();
      outEl.textContent = JSON.stringify(j, null, 2);
      if (j.result?.status?.state === "completed") {
        toast(`✓ A2A Task ${j.result.id} completed live (${(j.result.metadata?.tool_trace || []).length} MCP tools executed)`);
      }
    } catch (e) {
      outEl.textContent = `A2A execution error: ${e.message}`;
    }
  }

  // =========================================================================
  // 6. WIRE FORMS & BUTTONS
  // =========================================================================
  function bindEvents() {
    document.querySelectorAll("[data-st-desk]").forEach((btn) => {
      btn.addEventListener("click", () => switchDesk(btn.dataset.stDesk));
    });

    $("st-tenant-select")?.addEventListener("change", (e) => {
      loadTenantPortal(e.target.value);
    });

    $("st-loi-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch("/api/v1/stakeholders/lois", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          listing_name: fd.get("listing_name"),
          investor_name: fd.get("investor_name"),
          investor_firm: fd.get("investor_firm"),
          investor_email: fd.get("investor_email"),
          offer_type: fd.get("offer_type"),
          offer_price_dollars: fd.get("offer_price_dollars") ? Number(fd.get("offer_price_dollars")) : undefined,
          earnest_money_dollars: fd.get("earnest_money_dollars") ? Number(fd.get("earnest_money_dollars")) : undefined,
          financing_type: fd.get("financing_type"),
          feasibility_days: fd.get("diligence_days") ? Number(fd.get("diligence_days")) : undefined,
          diligence_days: fd.get("diligence_days") ? Number(fd.get("diligence_days")) : undefined,
          closing_days: fd.get("closing_days") ? Number(fd.get("closing_days")) : undefined,
          notes: fd.get("notes"),
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        toast(`⚠ ${j.error || "LOI requires explicit offer terms"}`);
        return;
      }
      e.target.reset();
      toast(`✓ Structured LOI (${j.loi.id}) delivered live to Broker Deal OS!`);
      await Promise.all([loadInvestorLois(), loadOverview()]);
      window.dispatchEvent(new CustomEvent("factlot:workspace-changed"));
    });

    $("st-legal-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch("/api/v1/stakeholders/legal/verify-quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          source_text: fd.get("source_text"),
          quoted_clause: fd.get("quoted_clause"),
          existing_exclusives: String(fd.get("existing_exclusives") || "")
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
          proposed_tenant_use: fd.get("proposed_tenant_use"),
        }),
      });
      const j = await r.json();
      const box = $("st-legal-result");
      if (box && j.ok) {
        const qv = j.quote_verification;
        const uc = j.use_conflict_check;
        box.style.display = "block";
        box.innerHTML = `
          <div style="display:grid;gap:0.5rem">
            <div><span class="tag ${qv.verified ? "green" : "warn"}">${qv.verified ? "✓ VERBATIM MATCH" : "⚠ NOT FOUND VERBATIM"}</span> <strong>${esc(qv.summary)}</strong></div>
            <div><span class="tag ${uc.conflict_detected ? "warn" : "green"}">${uc.conflict_detected ? "⚠ USE CONFLICT" : "✓ CLEAR USE"}</span> <strong>${esc(uc.summary)}</strong></div>
          </div>`;
      }
    });

    $("st-tax-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch("/api/v1/stakeholders/tax/cases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          property_name: fd.get("property_name"),
          county: fd.get("county"),
          tax_year: fd.get("tax_year") ? Number(fd.get("tax_year")) : undefined,
          notice_delivered_date: fd.get("notice_delivered_date") || undefined,
          assessed_value: fd.get("assessed_value") ? Number(fd.get("assessed_value")) : undefined,
          building_sf: fd.get("building_sf") ? Number(fd.get("building_sf")) : undefined,
          effective_tax_rate_pct: fd.get("effective_tax_rate_pct") ? Number(fd.get("effective_tax_rate_pct")) : undefined,
          consultant_firm: fd.get("consultant_firm"),
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        toast(`⚠ ${j.error || "Tax case requires explicit roll inputs"}`);
        return;
      }
      toast(`✓ Generated TX §42.26 Unequal Appraisal case (${fmtUsdCents(j.tax_case.estimated_savings_cents)}/yr est. savings)!`);
      await Promise.all([loadTaxCases(), loadOverview()]);
    });

    $("st-a2a-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("st-a2a-msg")?.value?.trim();
      const role = $("st-a2a-role")?.value || "broker";
      if (msg) await runA2aTask(msg, role);
    });

    document.querySelectorAll("[data-a2a-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if ($("st-a2a-msg")) $("st-a2a-msg").value = btn.dataset.a2aPreset;
        if ($("st-a2a-role") && btn.dataset.a2aRole) $("st-a2a-role").value = btn.dataset.a2aRole;
        runA2aTask(btn.dataset.a2aPreset, btn.dataset.a2aRole || "broker");
      });
    });

    $("btn-st-refresh")?.addEventListener("click", async () => {
      await refreshAll();
      toast("✓ Synced all 10 stakeholder desks");
    });
  }

  async function refreshAll() {
    const role = window.FactLotAuth?.getActiveRole?.();
    const isDemo = !window.FactLotAuth?.isSignedIn?.();
    const tasks = [loadOverview(), loadMcpToolsSummary()];
    if (isDemo || ["tenant", "pm", "owner"].includes(role)) {
      tasks.push(loadTenantPortal(), loadWorkOrders());
    }
    if (isDemo || ["owner", "pm", "tenant", "lender", "attorney", "investor"].includes(role)) {
      tasks.push(loadCustodyDesk());
    }
    if (isDemo || ["broker", "agent", "investor", "owner"].includes(role)) {
      tasks.push(loadInvestorLois());
    }
    if (isDemo || ["owner", "tax_consultant"].includes(role)) {
      tasks.push(loadTaxCases());
    }
    await Promise.all(tasks);
  }

  window.FactLotStakeholders = { refreshAll, switchDesk };

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    const qs = new URLSearchParams(window.location.search);
    const deskParam = qs.get("desk");
    const focusParam = qs.get("focus");
    if (deskParam && ["tenant-pm", "diligence", "tax", "a2a"].includes(deskParam)) {
      switchDesk(deskParam);
    }
    const shouldHydrateImmediately =
      window.location.hash === "#stakeholders" || Boolean(deskParam) || Boolean(focusParam);
    if (shouldHydrateImmediately) {
      window._stakeholdersLoaded = true;
      refreshAll().then(() => {
        if (focusParam) {
          const card = $(`card-stakeholder-${focusParam}`);
          if (card) {
            setTimeout(() => {
              card.scrollIntoView({ behavior: "smooth", block: "start" });
              card.style.boxShadow = "0 0 0 2px #c9a86a, 0 12px 32px rgba(201,168,106,0.22)";
              setTimeout(() => { card.style.boxShadow = ""; }, 2600);
            }, 120);
          }
        }
      });
    }
  });

  window.addEventListener("factlot:workspace-changed", () => {
    if (window.location.hash === "#stakeholders" || window._stakeholdersLoaded) {
      refreshAll();
    }
  });
})();
