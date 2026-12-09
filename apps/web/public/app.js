// FactLot Executive CRE Platform OS
// Connects live to GCP endpoints:
//   - /app (cre-record-public)
//   - /tools/* & /agent/ask (factlot-ai-mcp / Vertex AI Gemini 3 Flash)
//   - /api/v1/* (factlot-platform-api)

const API_BASE = window.location.origin.includes("localhost")
  ? "https://record.factlot.com"
  : "";

const $ = (id) => document.getElementById(id);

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
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(cents) / 100);
}

function fmtNum(n) {
  return n === null || n === undefined || !Number.isFinite(Number(n))
    ? "—"
    : Number(n).toLocaleString("en-US");
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdownLite(md) {
  const safe = esc(md || "");
  return safe
    .replace(/^### (.+)$/gm, "<h4>$1</h4>")
    .replace(/^## (.+)$/gm, "<h3>$1</h3>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/^- (.+)$/gm, "<li>$1</li>")
    .replace(/(<li>.*<\/li>)/gs, "<ul>$1</ul>")
    .replace(/\n\n/g, "<br /><br />")
    .replace(/\n/g, "<br />");
}

function showToast(msg) {
  const el = $("toast-banner");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.remove("show"), 4200);
}

function addActivity(actionHtml, badgeText = "Approved", badgeClass = "green") {
  const tbody = $("activity-ledger-rows");
  if (!tbody) return;
  const now = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const tr = document.createElement("tr");
  tr.innerHTML = `<td class="muted num">${now}</td><td>${actionHtml}</td><td><span class="tag ${badgeClass}">${esc(badgeText)}</span></td>`;
  tbody.prepend(tr);
}

// =============================================================
// 1. NAVIGATION & HASH ROUTING
// =============================================================
function switchView(viewName) {
  const target = $(`view-${viewName}`);
  if (!target) return;
  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
  if (viewName === "houston") {
    if (!window._houMap) initHoustonMap();
    if (!window._houSearched) {
      window._houSearched = true;
      searchHouston();
    }
    setTimeout(() => window._houMap?.resize(), 60);
  }
  if (viewName === "stakeholders" && window.FactLotStakeholders && !window._stakeholdersLoaded) {
    window._stakeholdersLoaded = true;
    window.FactLotStakeholders.refreshAll();
  }
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const v = btn.dataset.view;
    window.location.hash = v;
    switchView(v);
  });
});

// =============================================================
// 2. BROKER DEAL OS — KANBAN, STUDIO, COMMISSIONS, AI DRAFTS
// =============================================================
const ALL_DEAL_STAGES = [
  { id: "prospecting", label: "Prospecting" },
  { id: "pitch_sent", label: "Pitch Sent" },
  { id: "touring", label: "Marketing / Touring" },
  { id: "loi_negotiation", label: "LOI Negotiation" },
  { id: "contract", label: "Under Contract" },
  { id: "feasibility", label: "Feasibility (TXR-1801)" },
  { id: "closing", label: "Escrow / Closing" },
  { id: "closed", label: "Closed" },
];

const STAGES_SALE = [
  { id: "prospecting", label: "Prospecting & Pitch", matches: ["prospecting", "pitch_sent"] },
  { id: "touring", label: "Marketing & LOI", matches: ["touring", "loi_negotiation"] },
  { id: "contract", label: "Contract & Feasibility", matches: ["contract", "feasibility", "closing"] },
  { id: "closed", label: "Closed", matches: ["closed"] },
];

const STAGES_LEASING = [
  { id: "prospecting", label: "Requirement / Lead", matches: ["prospecting", "pitch_sent"] },
  { id: "touring", label: "Site Tours", matches: ["touring"] },
  { id: "loi_negotiation", label: "Proposal / RFP", matches: ["loi_negotiation"] },
  { id: "contract", label: "Lease Draft & Execution", matches: ["contract", "feasibility", "closing", "closed"] },
];

let DEALS = [];
let DRAFTS = [];
let activePipelineMode = "all"; // "all" | "sale" | "lease"

document.querySelectorAll("[data-pipe-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    activePipelineMode = btn.dataset.pipeMode || "all";
    document.querySelectorAll("[data-pipe-mode]").forEach((b) => {
      const isAct = b.dataset.pipeMode === activePipelineMode;
      b.classList.toggle("btn-gold", isAct);
      b.classList.toggle("btn-secondary", !isAct);
    });
    renderKanban();
  });
});

function renderKanban() {
  const board = $("broker-kanban");
  if (!board) return;
  const filteredDeals = DEALS.filter((d) => {
    const side = String(d.dealSide || "sale_seller");
    const isLease = side.startsWith("lease_");
    if (activePipelineMode === "sale") return !isLease;
    if (activePipelineMode === "lease") return isLease;
    return true;
  });
  const totalVol = filteredDeals.reduce((a, d) => a + (Number(d.volume) || 0), 0);
  const totalFee = filteredDeals.reduce((a, d) => a + (Number(d.fee) || 0), 0);
  $("bk-kpi-vol").textContent = fmtUsd(totalVol, true);
  $("bk-kpi-fee").textContent = fmtUsd(totalFee, true);
  $("bk-kpi-count").textContent = `${filteredDeals.length} active Houston ${activePipelineMode === "lease" ? "leasing " : activePipelineMode === "sale" ? "sale " : ""}mandates`;

  const stageCols = activePipelineMode === "lease" ? STAGES_LEASING : STAGES_SALE;
  board.innerHTML = stageCols.map((st) => {
    const items = filteredDeals.filter((d) => st.matches.includes(d.stage));
    const stageVol = items.reduce((a, d) => a + (Number(d.volume) || 0), 0);
    return `
      <div class="kb-col">
        <div class="kb-col-head">
          <span class="kb-stage">${st.label} (${items.length})</span>
          <span class="kb-sum">${fmtUsd(stageVol, true)}</span>
        </div>
        ${items
          .map((d) => {
            const idx = ALL_DEAL_STAGES.findIndex((s) => s.id === d.stage);
            const curStageMeta = ALL_DEAL_STAGES[idx] || { label: d.stage };
            const nextStage = idx >= 0 ? ALL_DEAL_STAGES[idx + 1] : null;
            return `
              <div class="deal-card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;flex-wrap:wrap">
                  <span class="tag gold">${esc(d.assetClass)}</span>
                  <span class="tag mono">${esc(curStageMeta.label)}</span>
                </div>
                <div class="deal-title">${esc(d.title)}</div>
                <div class="deal-sub">${esc(d.submarket)} &middot; <code>${esc(d.recordId)}</code></div>
                <div class="deal-nums">
                  <span class="deal-val">${fmtUsd(Number(d.volume) || 0, true)}</span>
                  <span class="deal-fee">${d.fee === null ? "Fee Confidential" : `Fee ${fmtUsd(Number(d.fee) || 0, true)}`}</span>
                </div>
                <div class="deal-foot">
                  <button class="btn btn-secondary btn-sm" data-inspect-rid="${esc(d.recordId)}">HCAD Roll</button>
                  <div style="display:flex;gap:0.35rem;align-items:center">
                    ${
                      nextStage
                        ? `<button class="btn btn-emerald btn-sm" data-advance-id="${esc(d.id)}">Advance &rarr;</button>`
                        : `<span class="tag green">&#10003; Closed</span>`
                    }
                    <button class="btn btn-ghost btn-sm" data-delete-deal-id="${esc(d.id)}" title="Archive mandate (4-yr retention)" style="padding:0.25rem 0.5rem;color:var(--text-dim)">&times;</button>
                  </div>
                </div>
              </div>`;
          })
          .join("") || `<div class="muted" style="font-size:0.78rem;padding:0.5rem 0">No mandates in this stage.</div>`}
      </div>`;
  }).join("");

  board.querySelectorAll("[data-advance-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const deal = DEALS.find((x) => x.id === btn.dataset.advanceId);
      if (!deal) return;
      const idx = ALL_DEAL_STAGES.findIndex((s) => s.id === deal.stage);
      if (idx >= 0 && idx < ALL_DEAL_STAGES.length - 1) {
        const nextStage = ALL_DEAL_STAGES[idx + 1];
        const r = await fetch(`/api/v1/broker/workspace/deals/${encodeURIComponent(deal.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ stage: nextStage.id }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) {
          showToast(j.error || "Live demo is read-only — sign in to advance pipeline deals.");
          return;
        }
        deal.stage = nextStage.id;
        renderKanban();
        await loadBrokerAdmin();
        showToast(`✓ Moved "${deal.title}" to ${nextStage.label}`);
      }
    });
  });

  board.querySelectorAll("[data-delete-deal-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.deleteDealId;
      const deal = DEALS.find((x) => x.id === id);
      if (!deal) return;
      const r = await fetch(`/api/v1/broker/workspace/deals/${encodeURIComponent(id)}`, { method: "DELETE" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        showToast(j.error || "Live demo is read-only — sign in to archive mandates.");
        return;
      }
      DEALS = DEALS.filter((x) => x.id !== id);
      renderKanban();
      await loadBrokerAdmin();
      showToast(`Archived mandate "${deal.title}" (4-yr TREC record retention)`);
    });
  });

  board.querySelectorAll("[data-inspect-rid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchView("houston");
      loadParcelDossier(btn.dataset.inspectRid);
    });
  });
}

// New Deal Modal (persisted to live Broker API)
$("btn-open-new-deal")?.addEventListener("click", () => $("new-deal-modal").classList.add("open"));
$("btn-close-deal-modal")?.addEventListener("click", () => $("new-deal-modal").classList.remove("open"));
$("btn-cancel-deal")?.addEventListener("click", () => $("new-deal-modal").classList.remove("open"));
$("new-deal-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const title = String(fd.get("title") || "").trim();
  const r = await fetch("/api/v1/broker/workspace/deals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title,
      submarket: String(fd.get("submarket") || "Greater Houston"),
      asset_class: String(fd.get("assetClass") || "Industrial"),
      volume: Number(fd.get("volume") || 0),
      fee: Number(fd.get("fee") || 0),
      stage: String(fd.get("stage") || "prospecting"),
      record_id: String(fd.get("recordId") || "").trim(),
    }),
  });
  const j = await r.json();
  if (j.ok) {
    await loadBrokerAdmin();
    $("new-deal-modal").classList.remove("open");
    e.target.reset();
    showToast(`✓ Added "${title}" to live Broker Deal Pipeline`);
  }
});

function renderDrafts() {
  const wrap = $("draft-list");
  if (!wrap) return;
  const pendingCount = DRAFTS.filter((d) => d.status === "pending").length;
  $("bk-kpi-drafts").textContent = String(pendingCount);

  wrap.innerHTML = DRAFTS.map((d) => {
    const flagPill = d.flags.length
      ? `<span class="tag red">&#9888; ${esc(d.flags[0])}</span>`
      : `<span class="tag green">&#10003; 0 Risk Flags &middot; Guardrail Passed</span>`;
    const actions =
      d.status === "pending"
        ? `<div style="display:flex;gap:0.45rem">
             <button class="btn btn-emerald btn-sm" data-approve="${d.id}">Approve &amp; Execute</button>
             <button class="btn btn-rose btn-sm" data-reject="${d.id}">Dismiss</button>
           </div>`
        : d.status === "approved"
          ? `<span class="tag green">&#10003; Approved &amp; Applied</span>`
          : `<span class="tag">Dismissed</span>`;

    return `
      <div class="draft-card ${d.status}">
        <div class="draft-top">
          <div>
            <div class="draft-title">${esc(d.title)}</div>
            <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-top:0.3rem">
              <span class="tag">${esc(d.kind)}</span>
              <span class="tag mono">${esc(d.recordId)}</span>
              ${flagPill}
            </div>
          </div>
        </div>
        <div class="draft-body">${esc(d.summary)}</div>
        <div class="draft-foot">
          <span class="muted" style="font-size:0.74rem">Drafted by Vertex AI Gemini 3 Flash</span>
          ${actions}
        </div>
      </div>`;
  }).join("");

  wrap.querySelectorAll("[data-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.approve;
      const draft = DRAFTS.find((x) => x.id === id);
      const body = { action: "approve" };
      if (draft && Array.isArray(draft.flags) && draft.flags.length > 0) {
        const note = window.prompt(
          `Compliance flag requires written broker resolution before approval:\n• ${draft.flags.join("\n• ")}\n\nEnter how this flag was resolved or verified (min 8 chars):`,
        );
        if (!note || note.trim().length < 8) {
          showToast("Approval cancelled — flagged drafts require a written resolution note.");
          return;
        }
        body.acknowledge_flags = true;
        body.flag_resolution_note = note.trim();
      }
      const r = await fetch(`/api/v1/broker/workspace/drafts/${encodeURIComponent(id)}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        showToast(j.error || "Live demo is read-only — sign in to approve AI drafts.");
        return;
      }
      await loadBrokerAdmin();
      showToast("✓ AI draft approved and recorded in Brokerage Activity Log");
    });
  });

  wrap.querySelectorAll("[data-reject]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.reject;
      const r = await fetch(`/api/v1/broker/workspace/drafts/${encodeURIComponent(id)}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reject" }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        showToast(j.error || "Live demo is read-only — sign in to dismiss AI drafts.");
        return;
      }
      await loadBrokerAdmin();
      showToast("Dismissed AI draft");
    });
  });
}

// Live Custom-Domain Studio Branding Sync
function syncStudioBranding() {
  const firm = ($("dom-firm")?.value || "Bayou Commercial Partners").trim();
  const domain = ($("dom-host")?.value || "bayoucommercial.example").trim();
  const theme = $("dom-theme")?.value || "portfolio";
  const initials = firm.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "FL";

  $("os-monogram").textContent = initials;
  $("os-firm-label").textContent = `FactLot OS · ${firm}`;
  $("broker-hero-title").textContent = `${firm} — Deal & Domain OS`;
  $("bk-kpi-domain").textContent = domain;
  $("preview-url").textContent = `https://${domain}`;
  $("preview-firm-title").textContent = firm;

  const isSignedIn = Boolean(window.FactLotAuth?.isSignedIn?.());
  const href = isSignedIn
    ? `/broker-site.html?firm=${encodeURIComponent(firm)}&domain=${encodeURIComponent(domain)}&theme=${encodeURIComponent(theme)}`
    : `/broker-site.html?theme=${encodeURIComponent(theme)}`;
  ["top-public-site-btn", "hero-public-site-btn", "btn-launch-broker-site"].forEach((id) => {
    const el = $(id);
    if (el) el.href = href;
  });
}

["dom-firm", "dom-host", "dom-theme"].forEach((id) => {
  $(id)?.addEventListener("input", syncStudioBranding);
});

// Live Commission Cap & Co-Broke / Referral / Team Waterfall Calculator (0058)
async function calcCommission() {
  const feeDollars = Number($("comm-fee")?.value || 0);
  const coBrokePct = Number($("comm-cobroke")?.value || 0);
  const referralPct = Number($("comm-referral")?.value || 0);
  const teamPct = Number($("comm-team")?.value || 0);
  const payload = {
    gross_commission_cents: Math.round(feeDollars * 100),
    co_broke_pct_bps: Math.round(coBrokePct * 100),
    referral_pct_bps: Math.round(referralPct * 100),
    team_member_pct_bps: Math.round(teamPct * 100),
    agent_pct_bps: Math.round(Number($("comm-pct")?.value || 70) * 100),
    cap_cents: Math.round(Number($("comm-cap")?.value || 25000) * 100),
    after_cap_pct_bps: 9500,
    house_kept_ytd_cents: Math.round(Number($("comm-ytd")?.value || 0) * 100),
  };
  try {
    const r = await fetch(`/api/v1/broker/commissions/calculate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const j = await r.json();
    const res = j.split || j.result || j;
    const primaryNetCents = res.primaryAgentNetCents ?? res.agentShareCents ?? 0;
    const teamCents = res.teamMemberShareCents ?? 0;
    const total = Number(res.agentShareCents || 0) + Number(res.houseShareCents || 0) || 1;
    const agentPct = ((Number(res.agentShareCents || 0) / total) * 100).toFixed(1);
    const housePct = ((Number(res.houseShareCents || 0) / total) * 100).toFixed(1);

    $("cm-agent").textContent = fmtUsdCents(primaryNetCents);
    $("cm-house").textContent = fmtUsdCents(res.houseShareCents);
    $("cm-rem").textContent = fmtUsdCents(res.capRemainingCents);
    $("cm-agent-pct").textContent =
      teamCents > 0
        ? `Primary Net (Team: ${fmtUsdCents(teamCents)})`
        : `${agentPct}% effective agent payout`;
    $("cm-house-pct").textContent = res.hitCap ? `${housePct}% (crossed annual cap)` : `${housePct}% standard brokerage split`;
    $("cm-bar-agent").style.width = `${agentPct}%`;
    $("cm-bar-house").style.width = `${housePct}%`;
    $("cm-leg-agent").textContent = `Agent Pool: ${agentPct}%`;
    $("cm-leg-house").textContent = `Brokerage House: ${housePct}%`;

    if ($("comm-waterfall-line")) {
      $("comm-waterfall-line").textContent =
        `Gross ${fmtUsdCents(res.grossCommissionCents ?? payload.gross_commission_cents)}` +
        ` → Co-Broke -${fmtUsdCents(res.coBrokeCents ?? 0)}` +
        ` → Referral -${fmtUsdCents(res.referralCents ?? 0)}` +
        ` → Firm GCI ${fmtUsdCents(res.firmSideFeeCents ?? total)}` +
        ` → House ${fmtUsdCents(res.houseShareCents ?? 0)}` +
        (teamCents > 0 ? ` → Team ${fmtUsdCents(teamCents)}` : "") +
        ` → Primary Agent ${fmtUsdCents(primaryNetCents)}`;
    }

    const badge = $("comm-cap-badge");
    if (res.hitCap) {
      badge.textContent = "✓ Annual Cap Crossed · 95/5 Active";
      badge.className = "tag green";
    } else {
      badge.textContent = `Cap Remaining: ${fmtUsdCents(res.capRemainingCents)}`;
      badge.className = "tag gold";
    }
    $("comm-raw-json").textContent = JSON.stringify(j, null, 2);
  } catch (e) {
    $("comm-raw-json").textContent = `API error: ${e.message}`;
  }
}

$("btn-comm-calc")?.addEventListener("click", calcCommission);

// =============================================================
// 2B. BROKERAGE ADMIN — LIVE WEBSITE LISTINGS CMS & AGENTS
// =============================================================
let brokerWorkspace = null;

function renderBrokerAdmin(data) {
  if (!data || !data.firm) return;
  brokerWorkspace = data;
  const f = data.firm;
  const st = data.stats || {};

  // Sync Admin & Broker OS header & KPIs (zero demo bleed for real onboarded brokerages)
  const orgSlug = data.slug || "bayou-commercial";
  const isRealFirm = !data.is_demo;
  const orgQueryParam = isRealFirm ? `?org=${encodeURIComponent(orgSlug)}` : "";
  const orgAmpParam = isRealFirm ? `&org=${encodeURIComponent(orgSlug)}` : "";

  if ($("broker-hero-title")) $("broker-hero-title").textContent = `${f.name} — Deal & Domain OS`;
  if ($("bk-kpi-domain")) $("bk-kpi-domain").textContent = f.domain || `${orgSlug}.factlot.com`;
  if ($("bk-kpi-domain-sub")) {
    $("bk-kpi-domain-sub").textContent = isRealFirm ? "Managed SSL · Live Firm Workspace" : "Managed SSL · Demo Sandbox";
  }

  // Sync Day-1 Clean-Slate Launchpad & Studio Preview Buttons
  const day1Box = $("broker-day1-launchpad");
  if (day1Box) {
    const isEmptyFirm = isRealFirm && (data.deals || []).length === 0 && (data.listings || []).length === 0;
    day1Box.hidden = !isEmptyFirm;
    day1Box.style.display = isEmptyFirm ? "block" : "none";
    if (isEmptyFirm) {
      if ($("day1-launchpad-badge")) {
        $("day1-launchpad-badge").textContent = "✓ Isolated Cloud SQL Workspace Active · Clean Slate";
      }
      if ($("day1-launchpad-title")) $("day1-launchpad-title").textContent = `Welcome to ${f.name} — Live Commercial Brokerage OS`;
      if ($("day1-launchpad-sub")) {
        $("day1-launchpad-sub").textContent =
          "Your brokerage workspace is isolated with PostgreSQL 17 Row-Level Security, your completed 2026 TREC Form IABS 1-2 is live, and you are connected directly to 1,099,275 verified commercial parcels across 87 hosted U.S. counties.";
      }
      if ($("day1-iabs-link")) $("day1-iabs-link").href = `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(orgSlug)}`;
      if ($("day1-listings-link")) $("day1-listings-link").href = `/listings?org=${encodeURIComponent(orgSlug)}`;
    } else {
      if ($("day1-launchpad-badge")) $("day1-launchpad-badge").textContent = "";
      if ($("day1-launchpad-title")) $("day1-launchpad-title").textContent = "";
      if ($("day1-launchpad-sub")) $("day1-launchpad-sub").textContent = "";
    }
  }

  const firstPublished = (data.listings || []).find((l) => l.status === "published") || (data.listings || [])[0] || null;
  const firstDeal = (data.deals || [])[0] || null;
  if ($("preview-firm-sub")) {
    const pubCnt = (data.listings || []).filter((l) => l.status === "published").length;
    $("preview-firm-sub").textContent = isRealFirm
      ? `${pubCnt} Live Offering${pubCnt === 1 ? "" : "s"} · County Roll Provenance · Completed 2026 TREC IABS`
      : "4 Houston Offerings · County Roll Provenance · Completed 2026 TREC IABS";
  }
  if ($("admin-preview-offerings-btn")) {
    $("admin-preview-offerings-btn").href = isRealFirm
      ? `/listings?org=${encodeURIComponent(orgSlug)}`
      : "/broker-site.html#offerings";
  }
  if ($("btn-studio-iabs")) {
    $("btn-studio-iabs").href = `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(orgSlug)}`;
  }
  if ($("btn-studio-prop-page")) {
    if (isRealFirm) {
      $("btn-studio-prop-page").href = firstPublished
        ? `/listings/${encodeURIComponent(firstPublished.slug)}${orgQueryParam}`
        : `/listings${orgQueryParam}`;
      $("btn-studio-prop-page").textContent = firstPublished
        ? `Open ${firstPublished.name.slice(0, 24)} Page ↗`
        : `Open Public Listings Directory ↗`;
    } else {
      $("btn-studio-prop-page").href = "/listings/town-country-retail-pavilion";
      $("btn-studio-prop-page").textContent = "Preview Flagship Property Page ↗";
    }
  }
  if ($("btn-studio-prop-flyer")) {
    if (isRealFirm) {
      $("btn-studio-prop-flyer").href = firstPublished
        ? `/flyer.html?slug=${encodeURIComponent(firstPublished.slug)}${orgAmpParam}`
        : `/listings${orgQueryParam}`;
      $("btn-studio-prop-flyer").textContent = firstPublished
        ? `Open 4-Page Property Flyer ↗`
        : `Publish Listing to Generate Flyer ↗`;
    } else {
      $("btn-studio-prop-flyer").href = "/flyer.html?slug=town-country-retail-pavilion";
      $("btn-studio-prop-flyer").textContent = "4-Page CRECO-Style Flyer ↗";
    }
  }

  // Clear demo Portway defaults on real firms unless already customized
  if (isRealFirm && !window.__realFirmFormsCleaned) {
    window.__realFirmFormsCleaned = true;
    const seedTitle = firstPublished?.name || firstDeal?.title || "";
    const seedRid = firstPublished?.record_id || firstDeal?.record_id || "";
    const omNameIn = document.querySelector('#broker-om-release-form input[name="listing_name"]');
    if (omNameIn && omNameIn.value.includes("Portway")) {
      omNameIn.value = seedTitle;
      omNameIn.placeholder = "e.g., 1800 Post Oak Tower";
    }
    const bpoNameIn = document.querySelector('#bk-bpo-form input[name="property_name"]');
    if (bpoNameIn && bpoNameIn.value.includes("Portway")) {
      bpoNameIn.value = seedTitle || "Select a FactLot DB parcel above";
      const bpoRidIn = document.querySelector('#bk-bpo-form input[name="parcel_record_id"]');
      if (bpoRidIn) bpoRidIn.value = seedRid;
    }
  }

  if ($("admin-hero-title")) $("admin-hero-title").textContent = `${f.name} — Admin & Website CMS`;
  if ($("adm-kpi-live")) $("adm-kpi-live").textContent = `${st.published_listings ?? 0} Live`;
  if ($("adm-kpi-drafts")) $("adm-kpi-drafts").textContent = `${st.draft_listings ?? 0} internal draft(s)`;
  if ($("adm-kpi-agents")) $("adm-kpi-agents").textContent = String(st.active_agents ?? 0);
  if ($("adm-kpi-pub-agents")) $("adm-kpi-pub-agents").textContent = `${st.public_agents ?? 0} shown on public website`;
  if ($("adm-kpi-leads")) $("adm-kpi-leads").textContent = String(st.inbound_leads ?? 0);
  if ($("adm-kpi-trec")) {
    const rawLic = f.trec_broker_license || "TREC Demo #900000-DEMO";
    $("adm-kpi-trec").textContent = /^(?:TX|TREC)\b/i.test(rawLic) ? rawLic : `TX #${rawLic}`;
  }
  if ($("adm-kpi-dom")) $("adm-kpi-dom").textContent = `${f.domain} · SSL Active`;

  // Populate Firm Profile form
  if ($("adm-firm-name")) $("adm-firm-name").value = f.name || "";
  if ($("adm-firm-domain")) $("adm-firm-domain").value = f.domain || "";
  if ($("adm-firm-theme")) $("adm-firm-theme").value = f.theme || "portfolio";
  if ($("adm-firm-lic")) $("adm-firm-lic").value = f.trec_broker_license || "";
  if ($("adm-firm-addr")) $("adm-firm-addr").value = f.office_address || "";
  if ($("adm-firm-phone")) $("adm-firm-phone").value = f.phone || "";
  if ($("adm-firm-iabs")) $("adm-firm-iabs").value = f.trec_iabs_url || "";
  if ($("adm-firm-req-agr")) $("adm-firm-req-agr").checked = f.require_listing_agreement !== false;

  // Keep Broker OS studio inputs synced with saved firm profile when URL params weren't forced
  if (!urlParams.get("firm") && $("dom-firm")) $("dom-firm").value = f.name;
  if (!urlParams.get("domain") && $("dom-host")) $("dom-host").value = f.domain;
  if (!urlParams.get("theme") && $("dom-theme")) $("dom-theme").value = f.theme;
  window.switchView = switchView;
window.showToast = showToast;
syncStudioBranding();

  // Populate Listing Agent dropdown in Add Property modal
  const agentOpts = (data.agents || [])
    .filter((a) => a.active)
    .map((a) => `<option value="${esc(a.id)}">${esc(a.name)} — ${esc(a.title)} (${esc(a.license_number)})</option>`)
    .join("");
  if ($("listing-agent-select")) $("listing-agent-select").innerHTML = agentOpts;

  // Render Website Property Listings Table
  const lBody = $("admin-listings-rows");
  if (lBody) {
    lBody.innerHTML =
      (data.listings || [])
        .map((l) => {
          const isLive = l.status === "published";
          const statusPill = isLive
            ? `<span class="tag green">&#9679; Live on Website</span>`
            : `<span class="tag warn">Draft (Hidden)</span>`;
          const toggleBtn = isLive
            ? `<button class="btn btn-secondary btn-sm" data-toggle-listing="${esc(l.id)}" data-next-status="draft">Unpublish</button>`
            : `<button class="btn btn-emerald btn-sm" data-toggle-listing="${esc(l.id)}" data-next-status="published">Publish Live</button>`;
          const modeTag =
            l.page_mode === "flagship"
              ? `<span class="tag gold" style="font-size:0.63rem">★ Flagship</span>`
              : l.listing_type === "for_sale"
                ? `<span class="tag" style="font-size:0.63rem">For Sale</span>`
                : `<span class="tag" style="font-size:0.63rem">For Lease</span>`;
          return `
            <tr>
              <td>
                <div class="listing-cell">
                  <img class="listing-thumb" src="${esc(l.image)}" alt="${esc(l.name)}" />
                  <div>
                    <strong>${esc(l.name)}</strong> ${modeTag}<br />
                    <span class="muted" style="font-size:0.75rem">${esc(l.submarket)} &middot; <code>${esc(l.record_id)}</code>${l.parcel_verified !== false ? ' <span style="color:#34d399" title="Matched to County Appraisal Roll">&#10003;</span>' : ""}</span>
                  </div>
                </div>
              </td>
              <td>
                <strong>${esc(l.price_main)}</strong><br />
                <span class="muted" style="font-size:0.74rem">${esc(l.badge)}</span>
              </td>
              <td class="num">
                <strong>${esc(l.sf)}</strong><br />
                <span class="muted" style="font-size:0.74rem">${esc(l.spec2_val)} &middot; ${esc(l.spec3_val)}</span>
              </td>
              <td>
                <strong>${esc(l.agent_name)}</strong><br />
                <code class="muted" style="font-size:0.71rem">${esc(l.agent_license)}</code>
              </td>
              <td>${statusPill}</td>
              <td>
                <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                  <a class="btn btn-gold btn-sm" href="/listings/${encodeURIComponent(l.slug)}${orgQueryParam}" target="_blank" rel="noopener">Page &#8599;</a>
                  <a class="btn btn-secondary btn-sm" href="/flyer.html?slug=${encodeURIComponent(l.slug)}${orgAmpParam}" target="_blank" rel="noopener">Flyer &#8599;</a>
                  <button class="btn btn-secondary btn-sm" type="button" data-edit-listing="${esc(l.id)}">Edit</button>
                  ${toggleBtn}
                  <button class="btn btn-rose btn-sm" data-del-listing="${esc(l.id)}">Delete</button>
                </div>
              </td>
            </tr>`;
        })
        .join("") || `<tr><td colspan="6" class="muted">No properties yet. Click "+ Add Property Listing" above to publish your first listing.</td></tr>`;

    lBody.querySelectorAll("[data-toggle-listing]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.toggleListing;
        const nextStatus = btn.dataset.nextStatus;
        const r = await fetch(`/api/v1/broker/workspace/listings/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        });
        const j = await r.json().catch(() => ({}));
        if (j.ok) {
          await loadBrokerAdmin();
          addActivity(
            `${nextStatus === "published" ? "Published live to website" : "Moved to draft"}: <strong>${esc(j.listing.name)}</strong>`,
            nextStatus === "published" ? "Live CMS" : "Draft",
            nextStatus === "published" ? "green" : "warn",
          );
          showToast(
            nextStatus === "published"
              ? `✓ "${j.listing.name}" is now LIVE on your custom-domain website`
              : `Moved "${j.listing.name}" back to internal Draft`,
          );
        } else {
          showToast(j.error || "Live demo is read-only — sign in to edit website listings.");
        }
      });
    });

    lBody.querySelectorAll("[data-del-listing]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.delListing;
        const r = await fetch(`/api/v1/broker/workspace/listings/${encodeURIComponent(id)}`, { method: "DELETE" });
        const j = await r.json().catch(() => ({}));
        if (j.ok) {
          await loadBrokerAdmin();
          showToast(`Archived "${j.removed?.name || "listing"}" from brokerage CMS`);
        } else {
          showToast(j.error || "Live demo is read-only — sign in to archive website listings.");
        }
      });
    });

    lBody.querySelectorAll("[data-edit-listing]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const l = (brokerWorkspace?.listings || []).find((x) => x.id === btn.dataset.editListing);
        if (!l) return;
        if ($("listing-modal-title")) $("listing-modal-title").textContent = `Edit Property Page & Flyer — ${l.name}`;
        if ($("listing-edit-id")) $("listing-edit-id").value = l.id;
        if ($("lst-in-name")) $("lst-in-name").value = l.name || "";
        if ($("lst-in-submarket")) $("lst-in-submarket").value = l.submarket || "";
        if ($("lst-in-pagemode")) $("lst-in-pagemode").value = l.page_mode || (l.listing_type === "for_sale" ? "for_sale" : "for_lease");
        if ($("lst-in-address")) $("lst-in-address").value = l.address || "";
        if ($("lst-in-record")) $("lst-in-record").value = l.record_id || "";
        if ($("lst-in-class")) $("lst-in-class").value = l.asset_class || "industrial";
        if ($("lst-in-type")) $("lst-in-type").value = l.listing_type || "for_lease";
        if ($("lst-in-sf")) $("lst-in-sf").value = l.sf || "";
        if ($("lst-in-price")) $("lst-in-price").value = l.price_main || "";
        if ($("lst-in-pricesub")) $("lst-in-pricesub").value = l.price_sub || "";
        if ($("lst-in-spec2")) $("lst-in-spec2").value = l.spec2_val || "";
        if ($("lst-in-spec3")) $("lst-in-spec3").value = l.spec3_val || "";
        if ($("listing-agent-select")) $("listing-agent-select").value = l.agent_id || "";
        if ($("lst-in-banner")) $("lst-in-banner").value = l.banner_strip || "";
        if ($("lst-in-pkt")) $("lst-in-pkt").value = l.sealed_packet_token || "";
        if ($("lst-in-gated")) $("lst-in-gated").checked = Boolean(l.flyer_email_gated);
        if ($("lst-in-highlights")) $("lst-in-highlights").value = Array.isArray(l.highlights) ? l.highlights.join("\n") : "";
        if ($("lst-in-suites")) {
          $("lst-in-suites").value = Array.isArray(l.suites)
            ? l.suites.map((s) => `${s.suite} | ${s.sf} | ${s.rate_label} | ${s.space_type} · ${s.availability}`).join("\n")
            : "";
        }
        const descEl = document.querySelector('#add-listing-form textarea[name="description"]');
        if (descEl) descEl.value = l.description || "";
        const imgSel = document.querySelector('#add-listing-form select[name="image"]');
        if (imgSel && l.image) imgSel.value = l.image;
        const stSel = document.querySelector('#add-listing-form select[name="status"]');
        if (stSel && l.status) stSel.value = l.status;
        $("add-listing-modal")?.classList.add("open");
      });
    });
  }

  // Render Brokerage Team & Licensed Agents Table
  const aBody = $("admin-agents-rows");
  if (aBody) {
    aBody.innerHTML =
      (data.agents || [])
        .map((a) => {
          const initials = a.name
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0]?.toUpperCase() || "")
            .join("");
          const visPill = a.show_on_website
            ? `<span class="tag green">&#9679; Shown on Website</span>`
            : `<span class="tag">Internal Only</span>`;
          const capPct = a.annual_cap_dollars > 0 ? Math.min(100, Math.round((a.ytd_house_dollars / a.annual_cap_dollars) * 100)) : 100;
          const assignedCount = (data.listings || []).filter((l) => l.agent_id === a.id).length;
          const avatarHtml = a.photo_url
            ? `<img src="${esc(a.photo_url)}" alt="${esc(a.name)}" style="width:40px;height:40px;border-radius:50%;object-fit:cover;border:1px solid var(--border)" />`
            : `<div class="agent-avatar">${esc(initials || "AG")}</div>`;
          return `
            <tr>
              <td>
                <div class="listing-cell">
                  ${avatarHtml}
                  <div>
                    <strong>${esc(a.name)}</strong> <span class="tag" style="font-size:0.64rem;padding:0.08rem 0.35rem">${assignedCount} listings</span><br />
                    <span class="muted" style="font-size:0.75rem">${esc(a.title)} &middot; ${esc(a.email)}</span>
                  </div>
                </div>
              </td>
              <td>
                <strong>${esc(a.specialty)}</strong><br />
                <code class="muted" style="font-size:0.72rem">${esc(a.license_number)}${a.license_expires_on ? ` · exp ${esc(a.license_expires_on)}` : ""}</code>
              </td>
              <td class="num">
                ${
                  a.splits_redacted || a.split_pct === null
                    ? `<span class="tag">Confidential (Broker Only)</span>`
                    : `<strong>${a.split_pct}% / ${100 - a.split_pct}%</strong><br />
                       <span class="muted" style="font-size:0.72rem">${fmtUsd(a.annual_cap_dollars)} cap &middot; ${capPct}% YTD</span>
                       <div style="height:4px;background:rgba(255,255,255,0.08);border-radius:3px;margin-top:3px;overflow:hidden"><div style="height:100%;width:${capPct}%;background:${capPct >= 100 ? "#34d399" : "var(--gold-bright)"}"></div></div>`
                }
              </td>
              <td>${visPill}</td>
              <td>
                <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                  <button class="btn btn-secondary btn-sm" data-edit-agent="${esc(a.id)}">Edit</button>
                  <button class="btn btn-secondary btn-sm" data-invite-agent="${esc(a.id)}">Invite</button>
                  <button class="btn btn-secondary btn-sm" data-toggle-agent-vis="${esc(a.id)}" data-next-vis="${!a.show_on_website}">
                    ${a.show_on_website ? "Hide" : "Show"}
                  </button>
                  <button class="btn btn-emerald btn-sm" data-load-split="${esc(a.id)}">Split</button>
                  <button class="btn btn-rose btn-sm" data-del-agent="${esc(a.id)}">Remove</button>
                </div>
              </td>
            </tr>`;
        })
        .join("") || `<tr><td colspan="5" class="muted">No agents added yet. Click "+ Add Real Estate Agent" above.</td></tr>`;

    aBody.querySelectorAll("[data-edit-agent]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ag = (brokerWorkspace?.agents || []).find((x) => x.id === btn.dataset.editAgent);
        if (!ag) return;
        if ($("agent-modal-title")) $("agent-modal-title").textContent = `Edit Team Member — ${ag.name}`;
        if ($("agent-edit-id")) $("agent-edit-id").value = ag.id;
        if ($("ag-in-name")) $("ag-in-name").value = ag.name || "";
        if ($("ag-in-title")) $("ag-in-title").value = ag.title || "";
        if ($("ag-in-role")) $("ag-in-role").value = ag.role || "sales_agent";
        if ($("ag-in-lic")) $("ag-in-lic").value = ag.license_number || "";
        if ($("ag-in-exp")) $("ag-in-exp").value = ag.license_expires_on || "";
        if ($("ag-in-spec")) $("ag-in-spec").value = ag.specialty || "";
        if ($("ag-in-email")) $("ag-in-email").value = ag.email || "";
        if ($("ag-in-phone")) $("ag-in-phone").value = ag.phone || "";
        if ($("ag-in-split")) $("ag-in-split").value = ag.split_pct ?? 75;
        if ($("ag-in-cap")) $("ag-in-cap").value = ag.annual_cap_dollars ?? 25000;
        if ($("ag-in-ytd")) $("ag-in-ytd").value = ag.ytd_house_dollars ?? 0;
        if ($("ag-in-bio")) $("ag-in-bio").value = ag.bio || "";
        if ($("ag-in-vis")) $("ag-in-vis").checked = ag.show_on_website !== false;
        if ($("agent-uploaded-photo-url")) $("agent-uploaded-photo-url").value = ag.photo_url || "";
        if ($("agent-photo-upload-status")) {
          $("agent-photo-upload-status").textContent = ag.photo_url
            ? "Portrait already uploaded — choose a new image to replace it."
            : "Displayed publicly on your brokerage homepage advisory roster & Person JSON-LD schema.";
        }
        $("add-agent-modal").classList.add("open");
      });
    });

    aBody.querySelectorAll("[data-invite-agent]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ag = (brokerWorkspace?.agents || []).find((x) => x.id === btn.dataset.inviteAgent);
        if (!ag) return;
        const r = await fetch("/api/v1/auth/invites", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: ag.email,
            display_name: ag.name,
            role: ag.role === "managing_broker" ? "broker" : "agent",
            title: ag.title,
            license_number: ag.license_number,
          }),
        });
        const j = await r.json();
        if (j.ok && $("admin-invite-output")) {
          const firmFrag = f.name ? `&firm=${encodeURIComponent(f.name)}` : "";
          const roleFrag = `&role=${encodeURIComponent(ag.role === "managing_broker" ? "broker" : "agent")}`;
          const emailFrag = ag.email ? `&email=${encodeURIComponent(ag.email.toLowerCase())}` : "";
          const shareUrl = `${window.location.origin}/onboard#invite=${encodeURIComponent(j.invite.invite_code)}${firmFrag}${roleFrag}${emailFrag}`;
          $("admin-invite-output").style.display = "block";
          $("admin-invite-output").innerHTML = `<strong>Onboarding Invite Link for ${esc(ag.name)} (${esc(j.invite.invite_code)}):</strong> <code style="user-select:all">${esc(shareUrl)}</code>`;
          navigator.clipboard?.writeText(shareUrl).catch(() => {});
          showToast(`✓ Onboarding invite link copied for ${ag.name} (${j.invite.invite_code})`);
        }
      });
    });

    aBody.querySelectorAll("[data-toggle-agent-vis]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.toggleAgentVis;
        const show = btn.dataset.nextVis === "true";
        const r = await fetch(`/api/v1/broker/workspace/agents/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ show_on_website: show }),
        });
        const j = await r.json();
        if (j.ok) {
          await loadBrokerAdmin();
          showToast(show ? `✓ ${j.agent.name} is now visible on your public website` : `Hidden ${j.agent.name} from public site`);
        }
      });
    });

    aBody.querySelectorAll("[data-load-split]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ag = (brokerWorkspace?.agents || []).find((x) => x.id === btn.dataset.loadSplit);
        if (!ag) return;
        $("comm-pct").value = ag.split_pct;
        $("comm-cap").value = ag.annual_cap_dollars;
        $("comm-ytd").value = ag.ytd_house_dollars;
        switchView("broker");
        calcCommission();
        showToast(`Loaded ${ag.name}'s ${ag.split_pct}% split & ${fmtUsd(ag.annual_cap_dollars)} cap into Commission Engine`);
      });
    });

    aBody.querySelectorAll("[data-del-agent]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.delAgent;
        const r = await fetch(`/api/v1/broker/workspace/agents/${encodeURIComponent(id)}`, { method: "DELETE" });
        const j = await r.json();
        if (j.ok) {
          await loadBrokerAdmin();
          showToast(`Removed ${j.removed?.name || "agent"} from brokerage roster`);
        }
      });
    });
  }

  // Hydrate live Deals Kanban, AI Drafts & Immutable Activity Ledger from backend
  if (Array.isArray(data.deals)) {
    DEALS = data.deals.map((d) => ({
      id: d.id,
      title: d.title,
      submarket: d.submarket,
      assetClass: d.asset_class,
      dealSide: d.deal_side || "sale_seller",
      volume: d.volume,
      fee: d.fee,
      stage: d.stage,
      recordId: d.record_id,
      trec: d.trec,
    }));
    renderKanban();
  }

  // Render CRM Contacts & Companies Ledger
  const crmRows = $("broker-crm-contacts-rows");
  if (crmRows && Array.isArray(data.contacts)) {
    if ($("bk-crm-count-pill")) $("bk-crm-count-pill").textContent = `${data.contacts.length} Principals`;
    const roleLabels = {
      owner_client: "Owner Client",
      investor_buyer: "Investor / Buyer",
      tenant_prospect: "Tenant",
      co_broker: "Co-Broker",
      lender: "Lender",
    };
    crmRows.innerHTML =
      data.contacts
        .map(
          (ct) => `<tr>
            <td><strong>${esc(ct.name)}</strong><div class="muted" style="font-size:0.73rem">${esc(ct.company)} &middot; ${esc(ct.email)}</div></td>
            <td><span class="tag gold">${esc(roleLabels[ct.role_type] || ct.role_type)}</span></td>
            <td style="font-size:0.77rem">${esc(ct.assigned_agent_name || "Firm Team")}</td>
            <td class="mono" style="font-size:0.75rem">${esc(ct.next_followup_on || ct.last_touch_on || "—")}</td>
          </tr>`,
        )
        .join("") || `<tr><td colspan="4" class="muted">No CRM contacts added yet.</td></tr>`;
  }

  // Render Live Incoming Cross-Stakeholder Flow (Owner Mandates + Investor LOIs)
  const incCard = $("broker-incoming-flow-card");
  const incList = $("broker-incoming-list");
  const incCount = $("broker-incoming-count");
  if (incCard && incList) {
    const pendingMandates = (data.incoming_mandates || []).filter((m) => m.status !== "accepted");
    const pendingLois = (data.investor_lois || []).filter((l) => l.status !== "converted_to_deal");
    const totalPending = pendingMandates.length + pendingLois.length;
    if (totalPending > 0) {
      incCard.style.display = "block";
      if (incCount) incCount.textContent = `${totalPending} incoming handoff${totalPending === 1 ? "" : "s"}`;
      const mandateHtml = pendingMandates
        .map(
          (m) => `
          <div class="lead-card" style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap">
            <div>
              <span class="tag gold" style="margin-right:0.4rem">Owner Mandate</span>
              <strong>${esc(m.title || `${m.property_name || "Owner Asset"} — ${m.mandate_type || "Exclusive Mandate"}`)}</strong>
              <div class="muted" style="font-size:0.76rem;margin-top:0.15rem">${esc(m.owner_org_name || "Commercial Owner")} · ${esc(m.submarket || "Greater Houston")} · Est. Volume ${fmtUsd(m.volume ?? (Number(m.volume_cents || 0) / 100))} · Fee ${fmtUsd(m.fee ?? (Number(m.fee_cents || 0) / 100))}</div>
            </div>
            <button class="btn btn-emerald btn-sm" data-accept-mandate="${esc(m.id)}">&#10003; Accept Mandate &rarr; Create Deal</button>
          </div>`,
        )
        .join("");
      const loiHtml = pendingLois
        .map(
          (l) => `
          <div class="lead-card" style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap">
            <div>
              <span class="tag green" style="margin-right:0.4rem">Investor LOI</span>
              <strong>${esc(l.listing_name)}</strong>
              <div class="muted" style="font-size:0.76rem;margin-top:0.15rem">${esc(l.investor_name)} (${esc(l.investor_firm)}) · Offer ${fmtUsd((l.offer_price_cents || 0) / 100)} · ${esc(l.financing_type)}</div>
            </div>
            <button class="btn btn-gold btn-sm" data-broker-convert-loi="${esc(l.id)}">Convert LOI &rarr; Deal</button>
          </div>`,
        )
        .join("");
      incList.innerHTML = mandateHtml + loiHtml;

      incList.querySelectorAll("[data-accept-mandate]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.acceptMandate;
          const r = await fetch(`/api/v1/broker/workspace/mandates/${encodeURIComponent(id)}/accept`, { method: "POST" });
          const j = await r.json();
          if (j.ok) {
            await loadBrokerAdmin();
            window.FactLotStakeholders?.refreshAll?.();
            showToast(`✓ Accepted Owner Mandate into persisted Broker Deal (${j.deal.id})!`);
          }
        });
      });

      incList.querySelectorAll("[data-broker-convert-loi]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.brokerConvertLoi;
          const r = await fetch(`/api/v1/stakeholders/lois/${encodeURIComponent(id)}/convert`, { method: "POST" });
          const j = await r.json();
          if (j.ok) {
            await loadBrokerAdmin();
            window.FactLotStakeholders?.refreshAll?.();
            showToast(`✓ Converted Investor LOI into Under Contract Deal (${j.deal.id})!`);
          }
        });
      });
    } else {
      incCard.style.display = "none";
    }
  }
  if (Array.isArray(data.drafts)) {
    DRAFTS = data.drafts.map((d) => ({
      id: d.id,
      title: d.title,
      kind: d.kind,
      recordId: d.record_id,
      summary: d.summary,
      flags: d.flags || [],
      status: d.status,
    }));
    renderDrafts();
  }
  if (Array.isArray(data.activity) && $("activity-ledger-rows")) {
    $("activity-ledger-rows").innerHTML = data.activity
      .slice(0, 15)
      .map(
        (a) =>
          `<tr><td class="muted num">${esc(a.time)}</td><td>${esc(a.action_text)}</td><td><span class="tag ${esc(a.badge_class)}">${esc(a.badge)}</span></td></tr>`,
      )
      .join("");
  }

  // Render Inbound Website Leads
  const leadsEl = $("admin-leads-list");
  if (leadsEl) {
    leadsEl.innerHTML =
      (data.inquiries || [])
        .map(
          (ld) => `
          <div class="lead-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
              <strong>${esc(ld.name)} <span class="muted" style="font-weight:500">&middot; ${esc(ld.company)}</span></strong>
              <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap">
                <span class="tag gold">${esc(ld.interest)}</span>
                <button class="btn btn-emerald btn-sm" data-convert-lead="${esc(ld.id)}" style="padding:0.18rem 0.5rem;font-size:0.72rem">Convert &rarr; Deal</button>
                <button class="btn btn-ghost btn-sm" data-delete-lead="${esc(ld.id)}" title="Dismiss lead" style="padding:0.15rem 0.45rem;color:var(--text-dim)">&times;</button>
              </div>
            </div>
            <div class="muted" style="font-size:0.76rem;margin-top:0.2rem">${esc(ld.email)}${ld.phone ? ` &middot; ${esc(ld.phone)}` : ""}</div>
            ${ld.message ? `<div style="font-size:0.82rem;color:var(--text-soft);margin-top:0.45rem">${esc(ld.message)}</div>` : ""}
          </div>`,
        )
        .join("") || `<div class="muted">No visitor inquiries submitted yet.</div>`;

    leadsEl.querySelectorAll("[data-convert-lead]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.convertLead;
        const r = await fetch(`/api/v1/broker/workspace/leads/${encodeURIComponent(id)}/convert`, { method: "POST" });
        const j = await r.json();
        if (j.ok) {
          await loadBrokerAdmin();
          showToast(`✓ Converted inbound website lead into Broker Deal (${j.deal.id})!`);
        }
      });
    });

    leadsEl.querySelectorAll("[data-delete-lead]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.deleteLead;
        const r = await fetch(`/api/v1/broker/workspace/inquiries/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (r.ok) {
          await loadBrokerAdmin();
          showToast("Lead archived from inbox.");
        }
      });
    });
  }
}

async function loadBrokerAdmin() {
  try {
    const r = await fetch("/api/v1/broker/workspace");
    const j = await r.json();
    if (j.ok) renderBrokerAdmin(j);
  } catch (e) {
    if ($("admin-listings-rows")) $("admin-listings-rows").innerHTML = `<tr><td colspan="6" class="muted">Admin load error: ${esc(e.message)}</td></tr>`;
  }
}

// Wire Admin Shortcuts & Modals
$("btn-jump-admin")?.addEventListener("click", () => {
  window.location.hash = "admin";
  switchView("admin");
});
["btn-quick-add-listing", "btn-open-listing-modal", "btn-open-listing-modal-2"].forEach((id) => {
  $(id)?.addEventListener("click", () => {
    $("add-listing-form")?.reset();
    if ($("listing-edit-id")) $("listing-edit-id").value = "";
    if ($("listing-modal-title")) $("listing-modal-title").textContent = "Property Page & 4-Page Flyer CMS Builder";
    if ($("listing-form-err")) $("listing-form-err").style.display = "none";
    window.__lastHydratedListingDraft = null;
    $("add-listing-modal").classList.add("open");
  });
});

$("btn-hydrate-listing")?.addEventListener("click", async () => {
  const r = await fetch("/api/v1/broker/workspace/listings/hydrate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: $("lst-in-name")?.value,
      address: $("lst-in-address")?.value,
      submarket: $("lst-in-submarket")?.value,
      asset_class: $("lst-in-class")?.value,
      listing_type: $("lst-in-type")?.value,
      page_mode: $("lst-in-pagemode")?.value,
      record_id: $("lst-in-record")?.value,
      price_main: $("lst-in-price")?.value,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) {
    showToast(j.error || "Unable to hydrate listing from HCAD.");
    return;
  }
  const h = j.hydrated || {};
  window.__lastHydratedListingDraft = h;
  if (h.name && !$("lst-in-name").value) $("lst-in-name").value = h.name;
  if (h.address) $("lst-in-address").value = h.address;
  if (h.sf) $("lst-in-sf").value = h.sf;
  if (h.spec2_val) $("lst-in-spec2").value = h.spec2_val;
  if (h.spec3_val) $("lst-in-spec3").value = h.spec3_val;
  if (h.banner_strip) $("lst-in-banner").value = h.banner_strip;
  if (Array.isArray(h.highlights)) $("lst-in-highlights").value = h.highlights.join("\n");
  if (Array.isArray(h.suites)) {
    $("lst-in-suites").value = h.suites
      .map((s) => `${s.suite} | ${s.sf} | ${s.rate_label} | ${s.space_type} · ${s.availability}`)
      .join("\n");
  }
  const descEl = document.querySelector('#add-listing-form textarea[name="description"]');
  if (descEl && h.description) descEl.value = h.description;
  showToast(
    j.parcel_matched
      ? `✓ Hydrated HCAD roll (${h.building_sf_num?.toLocaleString() || ""} SF · ${h.lot_acres || ""} ac) + 1/3/5-Mi demographics & flyer schedule!`
      : "✓ Hydrated Houston submarket 1/3/5-Mi demographics, corridors, highlights & flyer schedule!",
  );
});
["btn-close-listing-modal", "btn-cancel-listing"].forEach((id) => {
  $(id)?.addEventListener("click", () => $("add-listing-modal").classList.remove("open"));
});

["btn-open-agent-modal", "btn-open-agent-modal-2"].forEach((id) => {
  $(id)?.addEventListener("click", () => {
    $("add-agent-form")?.reset();
    if ($("agent-edit-id")) $("agent-edit-id").value = "";
    if ($("agent-uploaded-photo-url")) $("agent-uploaded-photo-url").value = "";
    if ($("agent-modal-title")) $("agent-modal-title").textContent = "Add Licensed Real Estate Agent";
    if ($("agent-photo-upload-status")) $("agent-photo-upload-status").textContent = "Displayed publicly on your brokerage homepage advisory roster & Person JSON-LD schema.";
    $("add-agent-modal").classList.add("open");
  });
});
["btn-close-agent-modal", "btn-cancel-agent"].forEach((id) => {
  $(id)?.addEventListener("click", () => $("add-agent-modal").classList.remove("open"));
});

$("btn-refresh-admin")?.addEventListener("click", async () => {
  await loadBrokerAdmin();
  showToast("✓ Synced live brokerage listings, agents & inbound leads");
});

$("add-listing-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const editId = String(fd.get("edit_listing_id") || "").trim();
  const errEl = $("listing-form-err");
  if (errEl) errEl.style.display = "none";

  const rawHighlights = String(fd.get("highlights_text") || "")
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const rawSuites = String(fd.get("suites_text") || "")
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((line) => {
      const [suite, sfStr, rateLabel, useAvail] = line.split("|").map((p) => (p || "").trim());
      return {
        suite: suite || "Available Suite",
        sf: Number(String(sfStr || "0").replace(/[^0-9.]/g, "")) || 0,
        rate_label: rateLabel || String(fd.get("price_main") || "Call for Terms"),
        space_type: useAvail || "Commercial Space",
        availability: "Immediate",
        status: "available",
      };
    });
  const hyd = window.__lastHydratedListingDraft || {};
  const payload = {
    name: fd.get("name"),
    submarket: fd.get("submarket"),
    address: fd.get("address"),
    record_id: fd.get("record_id"),
    asset_class: fd.get("asset_class"),
    listing_type: fd.get("listing_type"),
    page_mode: fd.get("page_mode"),
    flyer_email_gated: fd.get("flyer_email_gated") === "on",
    banner_strip: fd.get("banner_strip") || undefined,
    sealed_packet_token: fd.get("sealed_packet_token") || undefined,
    sf: fd.get("sf"),
    price_main: fd.get("price_main"),
    price_sub: fd.get("price_sub"),
    spec2_val: fd.get("spec2_val"),
    spec3_val: fd.get("spec3_val"),
    agent_id: fd.get("agent_id"),
    image: fd.get("uploaded_image_url") || fd.get("image"),
    om_pdf_url: fd.get("om_pdf_url") || null,
    status: fd.get("status"),
    listing_agreement_signed: fd.get("listing_agreement_signed") === "on",
    listing_agreement_expires_on: fd.get("listing_agreement_expires_on") || null,
    description: fd.get("description"),
    ...(rawHighlights.length ? { highlights: rawHighlights } : {}),
    ...(rawSuites.length ? { suites: rawSuites } : {}),
    ...(hyd.demographics ? { demographics: hyd.demographics } : {}),
    ...(hyd.nearby_anchors ? { nearby_anchors: hyd.nearby_anchors } : {}),
    ...(hyd.flagship_components && fd.get("page_mode") === "flagship" ? { flagship_components: hyd.flagship_components } : {}),
    ...(hyd.faqs ? { faqs: hyd.faqs } : {}),
  };

  const url = editId
    ? `/api/v1/broker/workspace/listings/${encodeURIComponent(editId)}`
    : "/api/v1/broker/workspace/listings";
  const r = await fetch(url, {
    method: editId ? "PATCH" : "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) {
    if (errEl) {
      errEl.textContent = j.error || "Unable to save property listing.";
      errEl.style.display = "block";
    }
    return;
  }
  await loadBrokerAdmin();
  $("add-listing-modal").classList.remove("open");
  e.target.reset();
  if ($("listing-uploaded-image-url")) $("listing-uploaded-image-url").value = "";
  if ($("listing-uploaded-om-url")) $("listing-uploaded-om-url").value = "";
  if ($("listing-photo-upload-status")) $("listing-photo-upload-status").textContent = "JPG, PNG, or WebP up to 10 MB — stored durably in GCS.";
  if ($("listing-om-upload-status")) $("listing-om-upload-status").textContent = "Attaches a downloadable OM PDF directly on your public site.";
  addActivity(
    `Added website property: <strong>${esc(j.listing.name)}</strong> (${j.listing.status === "published" ? "Live" : "Draft"})`,
    "Website CMS",
    "green",
  );
  showToast(
    j.listing.status === "published"
      ? `✓ Published "${j.listing.name}" LIVE to your custom-domain website!`
      : `Saved "${j.listing.name}" as internal Draft`,
  );
});

$("add-agent-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const editId = String(fd.get("edit_agent_id") || "").trim();
  const payload = {
    name: fd.get("name"),
    title: fd.get("title"),
    role: fd.get("role"),
    license_number: fd.get("license_number"),
    license_expires_on: fd.get("license_expires_on") || null,
    specialty: fd.get("specialty"),
    email: fd.get("email"),
    phone: fd.get("phone"),
    photo_url: fd.get("photo_url") || null,
    split_pct: Number(fd.get("split_pct") || 75),
    annual_cap_dollars: Number(fd.get("annual_cap_dollars") || 25000),
    ytd_house_dollars: Number(fd.get("ytd_house_dollars") || 0),
    bio: fd.get("bio"),
    show_on_website: fd.get("show_on_website") === "on",
  };
  const url = editId
    ? `/api/v1/broker/workspace/agents/${encodeURIComponent(editId)}`
    : "/api/v1/broker/workspace/agents";
  const r = await fetch(url, {
    method: editId ? "PATCH" : "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  if (j.ok) {
    await loadBrokerAdmin();
    window.FactLotAdminPro?.loadAnalytics?.();
    $("add-agent-modal").classList.remove("open");
    e.target.reset();
    if ($("agent-edit-id")) $("agent-edit-id").value = "";
    if ($("agent-uploaded-photo-url")) $("agent-uploaded-photo-url").value = "";
    addActivity(`${editId ? "Updated" : "Onboarded"} licensed agent: <strong>${esc(j.agent.name)}</strong> (${esc(j.agent.license_number)})`, "Broker Admin", "gold");
    showToast(`✓ ${editId ? "Updated" : "Added"} ${j.agent.name} in Brokerage Roster${j.agent.show_on_website ? " & Live Website" : ""}`);
  }
});

$("admin-firm-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const r = await fetch("/api/v1/broker/workspace/firm", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: fd.get("name"),
      domain: fd.get("domain"),
      theme: fd.get("theme"),
      trec_broker_license: fd.get("trec_broker_license"),
      office_address: fd.get("office_address"),
      phone: fd.get("phone"),
      trec_iabs_url: fd.get("trec_iabs_url"),
      require_listing_agreement: fd.get("require_listing_agreement") === "on",
    }),
  });
  const j = await r.json();
  if (j.ok) {
    await loadBrokerAdmin();
    addActivity(`Updated firm profile & custom domain: <strong>${esc(j.firm.name)}</strong> (${esc(j.firm.domain)})`, "Firm Admin", "gold");
    showToast(`✓ Saved firm settings — live website updated for ${j.firm.name}`);
  }
});

// =============================================================
// 3. HOUSTON INTELLIGENCE — MAP, LIVE PARCEL SEARCH & DOSSIER
// =============================================================
function initHoustonMap() {
  if (typeof maplibregl === "undefined" || window._houMap) return;
  const map = new maplibregl.Map({
    container: "houston-map",
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "© OpenStreetMap · Public Census ZCTA",
        },
      },
      layers: [
        {
          id: "osm",
          type: "raster",
          source: "osm",
          paint: {
            "raster-brightness-max": 0.44,
            "raster-contrast": 0.28,
            "raster-saturation": -0.75,
          },
        },
      ],
    },
    center: [-95.3698, 29.7604],
    zoom: 9.4,
  });
  window._houMap = map;
  map.on("load", async () => {
    try {
      const geo = await fetch("/data/hou-zips.geojson").then((r) => r.json());
      map.addSource("hou-zips", { type: "geojson", data: geo });
      map.addLayer({
        id: "hou-zips-fill",
        type: "fill",
        source: "hou-zips",
        paint: { "fill-color": "#c8a253", "fill-opacity": 0.12 },
      });
      map.addLayer({
        id: "hou-zips-line",
        type: "line",
        source: "hou-zips",
        paint: { "line-color": "#e5c67e", "line-width": 1, "line-opacity": 0.42 },
      });
    } catch {
      // Optional ZCTA overlay
    }
  });
}

let selectedParcel = null;

const HOUSTON_ZIP_COORDS = {
  "77002": [-95.3658, 29.7568],
  "77027": [-95.4561, 29.7426],
  "77032": [-95.3679, 29.9367],
  "77041": [-95.5812, 29.8588],
  "77047": [-95.3887, 29.6095],
  "77056": [-95.4664, 29.7429],
  "77067": [-95.4329, 29.9517],
  "77079": [-95.6052, 29.7764],
  "77507": [-95.0398, 29.6224],
};

function updateHoustonMapPins(rows) {
  const map = window._houMap;
  if (!map || !Array.isArray(rows)) return;
  const features = rows.map((r, idx) => {
    const zipMatch = String(r.zip || r.address || "").match(/\b(77\d{3})\b/);
    const base = (zipMatch && HOUSTON_ZIP_COORDS[zipMatch[1]]) || [-95.3698, 29.7604];
    const angle = (idx * 137.5 * Math.PI) / 180;
    const radius = idx === 0 ? 0.002 : 0.008 + (idx % 7) * 0.004;
    const lng = Number((base[0] + Math.cos(angle) * radius).toFixed(5));
    const lat = Number((base[1] + Math.sin(angle) * radius).toFixed(5));
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [lng, lat] },
      properties: {
        record_id: r.record_id || "",
        address: r.address || r.apn || "Commercial Parcel",
        property_type: r.property_type || "commercial",
        value_label: fmtUsd(r.latest_value, true),
      },
    };
  });
  const fc = { type: "FeatureCollection", features };
  const applyPins = () => {
    if (map.getSource("hou-parcel-pins")) {
      map.getSource("hou-parcel-pins").setData(fc);
      return;
    }
    map.addSource("hou-parcel-pins", { type: "geojson", data: fc });
    map.addLayer({
      id: "hou-parcel-pins-circle",
      type: "circle",
      source: "hou-parcel-pins",
      paint: {
        "circle-radius": 7,
        "circle-color": "#34d399",
        "circle-stroke-width": 2,
        "circle-stroke-color": "#070a10",
      },
    });
    map.on("click", "hou-parcel-pins-circle", (ev) => {
      const f = ev.features?.[0];
      const rid = f?.properties?.record_id;
      if (rid) loadParcelDossier(rid);
    });
    map.on("mouseenter", "hou-parcel-pins-circle", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "hou-parcel-pins-circle", () => {
      map.getCanvas().style.cursor = "";
    });
  };
  if (map.loaded()) applyPins();
  else map.once("load", applyPins);
}

async function searchHouston() {
  const county = $("hou-county").value;
  const type = $("hou-type").value;
  const q = $("hou-q").value.trim();
  const minVal = $("hou-min-val").value.trim();
  const params = new URLSearchParams({ op: "search", state: "48", county, limit: "25" });
  if (type) params.set("type", type);
  if (q) params.set("q", q);
  if (minVal) params.set("min_value", minVal);

  $("hou-rows").innerHTML = `<tr><td colspan="4" class="muted">Querying live GCP cre-record-pg...</td></tr>`;
  try {
    const res = await fetch(`${API_BASE}/app?${params.toString()}`);
    const j = await res.json();
    const rows = j.result?.rows ?? [];
    $("hou-count").textContent = `${rows.length} verified parcels shown`;
    if (!rows.length) {
      $("hou-rows").innerHTML = `<tr><td colspan="4" class="muted">No matching parcels found.</td></tr>`;
      return;
    }
    $("hou-rows").innerHTML = rows
      .map(
        (r) => `<tr class="clickable" data-rid="${esc(r.record_id)}">
          <td><strong>${esc(r.address || r.apn || "—")}</strong><br /><code class="muted" style="font-size:0.74rem">${esc(r.record_id || r.apn)} &middot; ${esc(r.city || "")}</code></td>
          <td><span class="tag gold">${esc(r.property_type || "commercial")}</span></td>
          <td class="num">${fmtNum(r.building_area_sf)}</td>
          <td class="num"><strong>${fmtUsd(r.latest_value)}</strong></td>
        </tr>`,
      )
      .join("");
    updateHoustonMapPins(rows);

    document.querySelectorAll("#hou-rows tr.clickable").forEach((tr) => {
      tr.addEventListener("click", () => {
        document.querySelectorAll("#hou-rows tr").forEach((x) => x.classList.remove("selected-row"));
        tr.classList.add("selected-row");
        loadParcelDossier(tr.dataset.rid);
      });
    });
  } catch (e) {
    $("hou-rows").innerHTML = `<tr><td colspan="4" class="muted">Search error: ${esc(e.message)}</td></tr>`;
  }
}

async function loadParcelDossier(recordId) {
  if (!recordId) return;
  $("dossier-card").style.display = "block";
  $("dos-title").textContent = `Loading ${recordId}...`;
  $("dos-comps-panel").innerHTML = `Click <strong>Run Live Same-County Comps</strong> to benchmark <code>${esc(recordId)}</code> against verified same-county peers.`;
  try {
    const res = await fetch(`${API_BASE}/app?op=parcel&record_id=${encodeURIComponent(recordId)}`);
    const j = await res.json();
    const d = j.result;
    const p = d.parcel;
    selectedParcel = p;

    $("dos-kicker").textContent = `${p.county_name || p.county_fips} County, TX · APN ${p.apn} · ${p.record_id}`;
    $("dos-title").textContent = p.address || p.apn;
    $("dos-meta-line").textContent = `${p.owner_withheld ? "Individual owner withheld per privacy policy" : `Entity Owner on Roll: ${p.owner_name || "Recorded Entity"}`} · ${(p.property_type || "commercial").toUpperCase()} · TX Non-Disclosure (Sale Price & Private Debt Not on County Roll)`;

    const vals = (d.values || []).filter((v) => v.value_type === "market");
    const displayVals = (vals.length ? vals : d.values || []).slice(0, 6);
    const latestVal = displayVals[0]?.total || null;
    const psf = latestVal && p.building_area_sf ? (Number(latestVal) / Number(p.building_area_sf)).toFixed(2) : null;

    $("dos-kpis").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-lbl">Latest Roll Value</div><div class="mini-stat-val" style="color:var(--gold-bright)">${fmtUsd(latestVal)}</div><div class="mini-stat-sub">${displayVals[0]?.tax_year || "Latest"} ${displayVals[0]?.value_type || "assessed"}</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Building Area</div><div class="mini-stat-val">${fmtNum(p.building_area_sf)} SF</div><div class="mini-stat-sub">${psf ? `$${psf} / SF assessed` : "Land / structure"}</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Land Area</div><div class="mini-stat-val">${fmtNum(p.land_area_sf)} SF</div><div class="mini-stat-sub">${p.year_built ? `Year Built: ${p.year_built}` : "Public CAD record"}</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Tax Jurisdictions</div><div class="mini-stat-val" style="color:#34d399">${(d.taxing_units?.items || []).length}</div><div class="mini-stat-sub">${(d.activity?.organisations || []).length} active business records</div></div>
    `;

    // Visual 5-Year Valuation Bar Chart
    const maxTotal = Math.max(...displayVals.map((v) => Number(v.total || 0)), 1);
    $("dos-val-chart").innerHTML = displayVals
      .map((v) => {
        const pct = Math.max(6, Math.round((Number(v.total || 0) / maxTotal) * 100));
        return `
          <div class="val-row">
            <strong class="num">${esc(v.tax_year)}</strong>
            <div class="val-bar-track"><div class="val-bar-fill" style="width:${pct}%"></div></div>
            <span class="num" style="text-align:right;font-weight:600">${fmtUsd(v.total)}</span>
          </div>`;
      })
      .join("");

    $("dos-val-rows").innerHTML = displayVals
      .map(
        (v) => `<tr>
          <td class="num"><strong>${esc(v.tax_year)}</strong></td>
          <td><span class="tag">${esc(v.value_type)}</span></td>
          <td class="num">${fmtUsd(v.land)}</td>
          <td class="num">${fmtUsd(v.improvement)}</td>
          <td class="num"><strong>${fmtUsd(v.total)}</strong></td>
        </tr>`,
      )
      .join("");

    const taxUnits = d.taxing_units?.items || [];
    $("dos-tax-pills").innerHTML = taxUnits.length
      ? taxUnits.map((t) => `<span class="tag gold">${esc(t.unit_code)} · ${esc(t.unit_name)}</span>`).join("")
      : `<span class="muted">No taxing jurisdiction breakdown on file.</span>`;

    const orgs = (d.activity?.organisations || []).slice(0, 12);
    $("dos-tenant-pills").innerHTML = orgs.length
      ? orgs.map((o) => `<span class="tag green">${esc(o.organisation)}</span>`).join("")
      : `<span class="muted">No Comptroller commercial business outlets matched to this parcel.</span>`;

    $("dossier-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (e) {
    $("dos-title").textContent = `Error loading dossier: ${e.message}`;
  }
}

$("btn-dos-comps")?.addEventListener("click", async () => {
  if (!selectedParcel?.record_id) return;
  $("dos-comps-panel").innerHTML = `Computing live same-county comps for <code>${esc(selectedParcel.record_id)}</code> via FactLot MCP...`;
  try {
    const r = await fetch(`${API_BASE}/tools/cre_find_comps`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ record_id: selectedParcel.record_id, limit: 10 }),
    });
    const j = await r.json();
    if (!r.ok || j.ok === false) {
      $("dos-comps-panel").innerHTML = `<div class="notice-bar" style="margin-top:0.25rem">${esc(j.error || "This parcel lacks county-reported building square footage for $/SF comp benchmarking.")}</div>`;
      return;
    }
    const res = j.result || j;
    const comps = res.comps || [];
    const bench = res.benchmarks || res.benchmark || {};
    $("dos-comps-panel").innerHTML = `
      <div class="grid-3" style="margin-bottom:0.85rem">
        <div class="mini-stat"><div class="mini-stat-lbl">Peer Median $/SF</div><div class="mini-stat-val" style="color:var(--gold-bright)">$${Number(bench.median_per_sf || 0).toFixed(2)}</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">Subject $/SF</div><div class="mini-stat-val">$${Number(res.subject?.value_per_sf ?? res.subject?.per_sf ?? 0).toFixed(2)}</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">Comps Found</div><div class="mini-stat-val" style="color:#34d399">${comps.length}</div></div>
      </div>
      <div style="max-height:240px;overflow-y:auto;border:1px solid var(--border);border-radius:8px">
        <table>
          <thead><tr><th>Comparable Property</th><th>SF</th><th>Value</th><th>$/SF</th></tr></thead>
          <tbody>
            ${comps
              .map(
                (c) => `<tr>
                  <td><strong>${esc(c.address || c.record_id)}</strong><br /><code class="muted" style="font-size:0.7rem">${esc(c.record_id)}</code></td>
                  <td class="num">${fmtNum(c.building_area_sf)}</td>
                  <td class="num">${fmtUsd(c.latest_value)}</td>
                  <td class="num"><strong>$${Number(c.value_per_sf ?? c.per_sf ?? 0).toFixed(2)}</strong></td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  } catch (e) {
    $("dos-comps-panel").textContent = `Comps error: ${e.message}`;
  }
});

$("btn-dos-claim")?.addEventListener("click", async () => {
  if (!selectedParcel) return;
  try {
    const r = await fetch("/api/v1/owner/workspace/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        record_id: selectedParcel.record_id,
        name: selectedParcel.address || selectedParcel.apn,
        address: selectedParcel.address || selectedParcel.apn,
        asset_class: selectedParcel.property_type || "Commercial",
        building_sf: selectedParcel.building_area_sf || 45000,
      }),
    });
    const j = await r.json();
    if (j.ok && j.workspace) {
      renderOwnerWorkspace(j.workspace);
      showToast(`✓ Claimed ${selectedParcel.record_id} into Owner Asset OS`);
      switchView("owner");
    }
  } catch (e) {
    showToast(`Claim error: ${e.message}`);
  }
});

$("btn-dos-tax-pdf")?.addEventListener("click", async () => {
  $("dos-comps-panel").innerHTML = "Generating SHA-256 verified Texas Protest Deadline PDF...";
  try {
    const r = await fetch(`${API_BASE}/tools/report_create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "tx_protest_deadline",
        format: "pdf",
        arguments: { tax_year: 2026, notice_delivered_date: "2026-04-28" },
      }),
    });
    const j = await r.json();
    if (j.ok && j.result?.base64) {
      const link = document.createElement("a");
      link.href = `data:application/pdf;base64,${j.result.base64}`;
      link.download = j.result.filename || "tx-protest-deadline.pdf";
      link.click();
      $("dos-comps-panel").innerHTML = `<div class="deadline-banner"><span class="tag green">&#10003; Deterministic PDF Downloaded</span><div style="margin-top:0.5rem"><strong>${esc(j.result.filename)}</strong> (${fmtNum(j.result.bytes)} bytes)<br /><code class="muted">SHA-256: ${esc(j.result.sha256)}</code></div></div>`;
    }
  } catch (e) {
    $("dos-comps-panel").textContent = `Report error: ${e.message}`;
  }
});

$("btn-hou-search")?.addEventListener("click", searchHouston);

// =============================================================
// 4. VERTEX AI ANALYST & DETERMINISTIC DEBT-SIZING WORKBENCH
// =============================================================
document.querySelectorAll(".ai-prompt-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    $("ai-question").value = chip.dataset.q;
    runAiAnalyst();
  });
});

async function runAiAnalyst() {
  const question = $("ai-question").value.trim();
  const role = $("ai-role").value;
  if (!question) return;
  $("ai-answer").innerHTML = "<em>Vertex AI Gemini 3 Flash invoking live FactLot MCP tools on Google Cloud...</em>";
  $("ai-trace-pills").style.display = "none";
  try {
    const r = await fetch(`${API_BASE}/agent/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, role }),
    });
    const j = await r.json();
    if (j.ok) {
      $("ai-answer").innerHTML = renderMarkdownLite(j.answer);
      const trace = j.tool_trace || [];
      if (trace.length) {
        $("ai-trace-pills").style.display = "flex";
        $("ai-trace-pills").innerHTML = trace
          .map((t) => `<span class="tag green mono">&#10003; ${esc(t.tool || t.name || "mcp_tool")} &middot; ${t.ms ?? 0}ms</span>`)
          .join("");
      }
    } else {
      $("ai-answer").textContent = j.error || "Unable to complete AI analysis.";
    }
  } catch (e) {
    $("ai-answer").textContent = `Analyst error: ${e.message}`;
  }
}

$("btn-ai-ask")?.addEventListener("click", runAiAnalyst);

async function runDebtCalc(asPdf = false) {
  const args = {
    noi: Number($("calc-noi").value),
    value: Number($("calc-val").value),
    rate_annual: Number($("calc-rate").value),
    amortization_years: 30,
    max_ltv: 0.65,
    min_dscr: 1.25,
  };
  try {
    const url = asPdf ? `${API_BASE}/tools/report_create` : `${API_BASE}/tools/calc_debt_sizing`;
    const body = asPdf ? { kind: "debt_sizing", format: "pdf", arguments: args } : args;
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (asPdf && j.ok && j.result?.base64) {
      const link = document.createElement("a");
      link.href = `data:application/pdf;base64,${j.result.base64}`;
      link.download = j.result.filename || "factlot-debt-sizing.pdf";
      link.click();
      return;
    }
    const res = j.result || j;
    const val = res.value || res.outputs || res;
    const maxLoan = val.max_loan ?? val.max_loan_proceeds;
    const binding = val.binding_constraint ?? "LTV / DSCR";
    const dscr = val.resulting?.dscr ?? val.dscr_at_max_loan ?? val.implied_dscr;
    const ads = val.annual_debt_service;
    const formulaLabel = res.formula?.id ? `${res.formula.id}@${res.formula.version}` : res.formula_id || "calc.debt_sizing@3";

    $("calc-kpis").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-lbl">Max Loan Proceeds</div><div class="mini-stat-val" style="color:#34d399">${fmtUsd(maxLoan)}</div><div class="mini-stat-sub">Formula: ${esc(formulaLabel)}</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Binding Constraint</div><div class="mini-stat-val" style="color:var(--gold-bright);text-transform:uppercase">${esc(binding)}</div><div class="mini-stat-sub">65% LTV · 1.25x Min DSCR</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Implied DSCR</div><div class="mini-stat-val">${dscr ? Number(dscr).toFixed(2) + "x" : "—"}</div><div class="mini-stat-sub">At max sized proceeds</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Annual Debt Service</div><div class="mini-stat-val">${fmtUsd(ads)}</div><div class="mini-stat-sub">30-yr amortization</div></div>
    `;

    const steps = res.steps || [];
    $("calc-steps-wrap").innerHTML = steps.length
      ? `<table><thead><tr><th>Audit Step</th><th>Result</th></tr></thead><tbody>${steps
          .slice(0, 6)
          .map((s) => `<tr><td>${esc(s.label || s.name || s.id)}</td><td class="num"><strong>${esc(typeof s.value === "number" ? (s.value > 1000 ? fmtUsd(s.value) : s.value.toFixed(4)) : s.value)}</strong></td></tr>`)
          .join("")}</tbody></table>`
      : "";
  } catch (e) {
    $("calc-steps-wrap").textContent = `Calc error: ${e.message}`;
  }
}

$("btn-calc-debt")?.addEventListener("click", () => runDebtCalc(false));
$("btn-calc-pdf")?.addEventListener("click", () => runDebtCalc(true));

// =============================================================
// 5. OWNER ASSET OS — LIVE CONNECTED PORTFOLIO COMMAND
// =============================================================
let ownerWorkspace = null;
let selectedOwnerPropId = "all";

function ownerAssetPhoto(assetClass) {
  const c = String(assetClass || "").toLowerCase();
  if (c.includes("office")) return "/images/prop-office.jpg";
  if (c.includes("retail")) return "/images/prop-retail.jpg";
  if (c.includes("bayport") || c.includes("port")) return "/images/prop-bayport.jpg";
  return "/images/prop-industrial.jpg";
}

// Cross-stakeholder mandates are now persisted directly via PostgreSQL RLS (app.list_incoming_mandates).

function renderOwnerWorkspace(ws) {
  if (!ws || !ws.summary) return;
  ownerWorkspace = ws;
  const s = ws.summary;

  if ($("owner-org-title")) $("owner-org-title").textContent = `${ws.org_name} — Asset OS`;
  $("ow-kpi-val").textContent = fmtUsd(s.total_market_value_cents / 100, true);
  $("ow-kpi-assets").textContent = `${s.property_count} Houston assets · ${fmtNum(s.total_sf)} SF`;
  $("ow-kpi-noi").textContent = fmtUsd(s.annual_noi_cents / 100, true);
  $("ow-kpi-cap").textContent = `${s.implied_cap_rate_pct}% implied cap rate`;
  $("ow-kpi-occ").textContent = `${s.occupancy_pct}%`;
  $("ow-kpi-sf").textContent = `${fmtNum(s.occupied_sf)} / ${fmtNum(s.total_sf)} SF leased`;
  $("ow-kpi-walt").textContent = `${s.walt_area_years} Yrs`;
  $("ow-kpi-walt-sub").textContent = `${s.walt_rent_years} yrs rent-weighted · ${s.walt_formula}`;
  $("ow-kpi-coll").textContent = `${s.collection_rate_pct}%`;
  $("ow-kpi-delinq").textContent =
    s.delinquency_cents > 0 ? `${fmtUsdCents(s.delinquency_cents)} open balance` : "100% current · Integer cents";
  $("ow-kpi-ltv").textContent = `${s.portfolio_ltv_pct}%`;
  $("ow-kpi-debt").textContent = `${fmtUsd(s.total_debt_cents / 100, true)} senior debt`;

  // Populate property dropdowns (Custody Certifier + Add Lease modal)
  const optHtml = ws.properties.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  if ($("ow-cert-prop")) $("ow-cert-prop").innerHTML = optHtml;
  if ($("lease-prop-select")) $("lease-prop-select").innerHTML = optHtml;

  // Render Owned Asset Cards
  const cardGrid = $("owner-asset-cards");
  cardGrid.innerHTML = ws.properties
    .map((p) => {
      const hcadVal = p.hcad_live?.latest_value;
      const taxBadgeClass =
        p.tax_status === "Notice Review" ? "warn" : p.tax_status === "Protest Filed" ? "gold" : "green";
      const isSelected = selectedOwnerPropId === p.id;
      return `
        <article class="asset-card ${isSelected ? "selected" : ""}" data-prop-card="${esc(p.id)}">
          <div class="asset-media">
            <img src="${ownerAssetPhoto(p.asset_class)}" alt="${esc(p.name)}" />
            <div class="asset-media-scrim"></div>
            <div class="asset-media-top">
              <span class="tag gold">${esc(p.asset_class)}</span>
              <span class="tag mono">${esc(p.parcel_record_id)}</span>
            </div>
            <div class="asset-media-bottom">
              <div class="asset-name">${esc(p.name)}</div>
              <div class="asset-sub">${esc(p.address)} &middot; ${esc(p.submarket)}</div>
            </div>
          </div>
          <div class="asset-body">
            <div class="asset-metrics">
              <div><div class="am-lbl">Annual NOI</div><div class="am-val" style="color:#34d399">${fmtUsd(p.annual_noi_cents / 100, true)}</div></div>
              <div><div class="am-lbl">Occupancy</div><div class="am-val">${p.occupancy_pct}%</div></div>
              <div><div class="am-lbl">LTV / Cap</div><div class="am-val">${p.ltv_pct}% / ${p.implied_cap_rate_pct}%</div></div>
            </div>
            <div class="occ-track"><div class="occ-fill" style="width:${Math.min(100, p.occupancy_pct)}%"></div></div>
            <div class="asset-hcad-strip">
              <span>HCAD Roll: <strong>${hcadVal ? fmtUsd(hcadVal, true) : fmtUsd(p.market_value_cents / 100, true)}</strong>${p.hcad_live?.taxing_unit_count ? ` · ${p.hcad_live.taxing_unit_count} districts` : ""}</span>
              <span class="tag ${taxBadgeClass}">${esc(p.tax_status)}</span>
            </div>
            <div class="asset-actions">
              <button class="btn btn-secondary btn-sm" data-ow-filter="${esc(p.id)}">Leases (${p.active_leases})</button>
              <button class="btn btn-secondary btn-sm" data-ow-hcad="${esc(p.parcel_record_id)}">HCAD Roll</button>
              <button class="btn btn-emerald btn-sm" data-ow-mandate="${esc(p.id)}">Send to Broker OS &rarr;</button>
            </div>
          </div>
        </article>`;
    })
    .join("");

  // Wire Asset Card Actions
  cardGrid.querySelectorAll("[data-ow-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedOwnerPropId = selectedOwnerPropId === btn.dataset.owFilter ? "all" : btn.dataset.owFilter;
      renderOwnerWorkspace(ownerWorkspace);
      computeTxDeadline();
    });
  });

  cardGrid.querySelectorAll("[data-ow-hcad]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchView("houston");
      loadParcelDossier(btn.dataset.owHcad);
    });
  });

  cardGrid.querySelectorAll("[data-ow-mandate]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const propId = btn.dataset.owMandate;
      btn.disabled = true;
      btn.textContent = "Publishing...";
      try {
        const r = await fetch("/api/v1/owner/mandates/publish", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ property_id: propId, mandate_type: "Investment Disposition" }),
        });
        const j = await r.json();
        if (j.ok && j.mandate) {
          addActivity(`Owner OS published verified mandate: <strong>${esc(j.mandate.title)}</strong> (${fmtUsd(j.mandate.volume, true)})`, "Owner Flow", "gold");
          showToast(`✓ Sent "${j.mandate.title}" directly to Broker Deal OS Incoming Mandates`);
          renderOwnerWorkspace(j.workspace);
          loadBrokerAdmin();
          window.FactLotStakeholders?.refreshAll?.();
        }
      } catch (e) {
        showToast(`Mandate error: ${e.message}`);
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Property Filter Chips for Rent Roll
  const filterWrap = $("owner-prop-filters");
  filterWrap.innerHTML =
    `<button class="chip-btn ${selectedOwnerPropId === "all" ? "active" : ""}" data-pf="all">All Properties (${ws.leases.length})</button>` +
    ws.properties
      .map(
        (p) =>
          `<button class="chip-btn ${selectedOwnerPropId === p.id ? "active" : ""}" data-pf="${esc(p.id)}">${esc(p.name.split("—")[0].trim())} (${p.active_leases})</button>`,
      )
      .join("");
  filterWrap.querySelectorAll("[data-pf]").forEach((b) => {
    b.addEventListener("click", () => {
      selectedOwnerPropId = b.dataset.pf;
      renderOwnerWorkspace(ownerWorkspace);
      computeTxDeadline();
    });
  });

  // Render Integer-Cent Rent Roll (0052)
  const filteredLeases =
    selectedOwnerPropId === "all" ? ws.leases : ws.leases.filter((l) => l.property_id === selectedOwnerPropId);
  $("ow-rent-count").textContent = `${filteredLeases.length} Active Leases`;

  $("owner-rows").innerHTML =
    filteredLeases
      .map((l) => {
        const annualPsf = l.rentable_sf > 0 ? ((l.base_rent_cents_mo * 12) / 100 / l.rentable_sf).toFixed(2) : "—";
        const balCents = Math.max(0, l.billed_ytd_cents - l.collected_ytd_cents);
        const ledgerBadge =
          balCents === 0
            ? `<span class="tag green">&#10003; Paid 100%</span>`
            : `<span class="tag warn">Due ${fmtUsdCents(balCents)}</span>`;
        return `
          <tr>
            <td>
              <strong>${esc(l.tenant_name)}</strong><br />
              <code class="muted" style="font-size:0.71rem">${esc(l.lease_record_id)} &middot; ${esc(l.source_ref)}</code>
            </td>
            <td class="num">
              ${esc(l.suite_label)}<br />
              <span class="muted">${fmtNum(l.rentable_sf)} SF &middot; ${esc(l.lease_type)}</span>
            </td>
            <td class="num">
              <strong>${fmtUsdCents(l.base_rent_cents_mo)}</strong><br />
              <span class="muted">$${annualPsf}/SF/yr</span>
            </td>
            <td class="num">
              <strong>${esc(l.expiration_on)}</strong><br />
              <span class="muted">${l.next_option_notice_on ? `Notice: ${esc(l.next_option_notice_on)}` : "Fixed term"}</span>
            </td>
            <td>${ledgerBadge}</td>
            <td>
              ${
                balCents > 0
                  ? `<button class="btn btn-emerald btn-sm" data-pay-lease="${esc(l.id)}" data-pay-cents="${balCents}">Record Pay</button>`
                  : `<span class="muted" style="font-size:0.74rem">Current</span>`
              }
            </td>
          </tr>`;
      })
      .join("") || `<tr><td colspan="6" class="muted">No leases recorded for this property yet. Click "+ Add Tenant Lease" above.</td></tr>`;

  $("owner-rows")
    .querySelectorAll("[data-pay-lease]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        const r = await fetch("/api/v1/owner/workspace/payments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lease_id: btn.dataset.payLease, amount_cents: Number(btn.dataset.payCents) }),
        });
        const j = await r.json().catch(() => ({}));
        if (j.ok && j.workspace) {
          renderOwnerWorkspace(j.workspace);
          showToast("✓ Tenant rent payment recorded in Rent Roll Ledger");
        } else {
          showToast(j.error || "Live demo is read-only — sign in to record rent payments.");
        }
      });
    });

  // Render Lease Expiration Rollover Ladder
  const maxRollSf = Math.max(...(ws.rollover || []).map((x) => x.sf), 1);
  $("owner-rollover-chart").innerHTML = (ws.rollover || [])
    .map((x) => {
      const pct = Math.max(8, Math.round((x.sf / maxRollSf) * 100));
      return `
        <div class="rollover-row">
          <strong class="num">${x.year}</strong>
          <div class="val-bar-track"><div class="val-bar-fill" style="width:${pct}%"></div></div>
          <span class="num" style="text-align:right"><strong>${fmtNum(x.sf)} SF</strong> <span class="muted">(${fmtUsd(x.annual_rent_cents / 100, true)})</span></span>
        </div>`;
    })
    .join("");

  // Render Automated Critical Alerts Strip (Option Notices, Lease Expirations, Vendor COI Insurance)
  const alertsListEl = $("ow-alerts-list");
  if (alertsListEl && Array.isArray(ws.alerts)) {
    if ($("ow-alerts-count-pill")) $("ow-alerts-count-pill").textContent = `${ws.alerts.length} Active Alerts`;
    alertsListEl.innerHTML =
      ws.alerts
        .map(
          (al) => `
          <div style="padding:0.65rem 0.8rem;border-radius:9px;background:var(--surface-2);border:1px solid ${al.severity === "urgent" ? "rgba(251,113,133,0.45)" : "var(--border)"}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;flex-wrap:wrap">
              <span class="tag ${al.severity === "urgent" ? "warn" : "gold"}">${esc(al.kind.replace(/_/g, " "))}</span>
              <span class="mono muted" style="font-size:0.73rem">Due ${esc(al.due_on)} (${al.days_until >= 0 ? `in ${al.days_until}d` : `${Math.abs(al.days_until)}d ago`})</span>
            </div>
            <div style="font-weight:600;font-size:0.82rem;margin-top:0.35rem">${esc(al.title)}</div>
            <div class="muted" style="font-size:0.74rem;margin-top:0.15rem">${esc(al.detail)}</div>
          </div>`,
        )
        .join("") || `<div class="muted">No upcoming critical alerts.</div>`;
  }

  // Render Multi-Year Tax Protest History (2024-2026)
  const taxHistRows = $("ow-tax-history-rows");
  if (taxHistRows && Array.isArray(ws.tax_history)) {
    const cumNetCents = ws.tax_history.reduce((s, t) => s + Number(t.net_saving_cents || 0), 0);
    if ($("ow-tax-net-saved-pill")) $("ow-tax-net-saved-pill").textContent = `Net Saved: ${fmtUsdCents(cumNetCents)}`;
    taxHistRows.innerHTML = ws.tax_history
      .map(
        (t) => `<tr>
          <td><strong>${esc(t.tax_year)} &middot; ${esc(t.property_name.split("—")[0].trim())}</strong><div class="mono muted" style="font-size:0.7rem">${esc(t.parcel_record_id)}</div></td>
          <td class="num">${fmtUsd(t.noticed_value_cents / 100, true)} &rarr; <strong>${fmtUsd(t.settled_value_cents / 100, true)}</strong></td>
          <td class="num muted">${fmtUsdCents(t.consultant_fee_cents)}</td>
          <td class="num" style="color:#34d399;font-weight:700">${fmtUsdCents(t.net_saving_cents)}</td>
          <td style="font-size:0.74rem">${esc(t.outcome)}</td>
        </tr>`,
      )
      .join("");
  }

  // Render Certified Custody Exchange Feed
  $("owner-custody-feed").innerHTML = (ws.custody_packages || [])
    .slice(0, 4)
    .map(
      (c) => `
      <div class="custody-item">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem">
          <strong style="font-size:0.83rem">${esc(c.title)}</strong>
          <span class="tag green">${esc(c.status)}</span>
        </div>
        <div class="muted" style="font-size:0.74rem;margin-top:0.2rem">${esc(c.counterparty)} &middot; ${c.fact_count} verified facts</div>
        <div class="custody-hash">Merkle Root: ${esc(c.merkle_root)}</div>
      </div>`,
    )
    .join("");

  // Cross-stakeholder mandates are loaded directly from PostgreSQL into Broker Deal OS.
}

async function loadOwnerWorkspace() {
  try {
    const r = await fetch("/api/v1/owner/workspace");
    const j = await r.json();
    if (j.ok) {
      renderOwnerWorkspace(j);
      computeTxDeadline();
    }
  } catch (e) {
    if ($("owner-rows")) $("owner-rows").innerHTML = `<tr><td colspan="6" class="muted">Backend sync error: ${esc(e.message)}</td></tr>`;
  }
}

// Live CAM / NNN Reconciliation (@factlot/calc)
async function runCamReconciliation() {
  const payload = {
    year: 2026,
    pro_rata_share: Number($("cam-share")?.value || 34) / 100,
    actual_occupancy: Number($("cam-occ")?.value || 88) / 100,
    cap_rate: Number($("cam-cap")?.value || 5) / 100,
    estimates_paid: Number($("cam-est")?.value || 92000),
  };
  try {
    const r = await fetch("/api/v1/owner/cam/reconcile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const j = await r.json();
    const res = j.result || {};
    if ($("cam-formula-tag") && j.formula) $("cam-formula-tag").textContent = j.formula;
    const dueColor = Number(res.balance_due) >= 0 ? "#34d399" : "#fbbf24";
    const dueLabel = Number(res.balance_due) >= 0 ? "Tenant Owes True-Up" : "Credit Due Tenant";

    $("cam-kpis").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-lbl">Tenant Annual CAM</div><div class="mini-stat-val">${fmtUsd(res.tenant_charge)}</div><div class="mini-stat-sub">Grossed up to 95% occ</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Net Reconciliation</div><div class="mini-stat-val" style="color:${dueColor}">${fmtUsd(Math.abs(res.balance_due || 0))}</div><div class="mini-stat-sub">${dueLabel}</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Controllable Cap Savings</div><div class="mini-stat-val" style="color:var(--gold-bright)">${fmtUsd(res.cap_reduction)}</div><div class="mini-stat-sub">YoY controllable limit</div></div>
      <div class="mini-stat"><div class="mini-stat-lbl">Admin Fee (10%)</div><div class="mini-stat-val">${fmtUsd(res.admin_fee)}</div><div class="mini-stat-sub">Applied after cap</div></div>
    `;
    $("cam-steps-raw").textContent = JSON.stringify(j.steps || j, null, 2);
  } catch (e) {
    if ($("cam-steps-raw")) $("cam-steps-raw").textContent = `CAM error: ${e.message}`;
  }
}

$("btn-cam-run")?.addEventListener("click", runCamReconciliation);
$("btn-owner-refresh")?.addEventListener("click", async () => {
  await loadOwnerWorkspace();
  showToast("✓ Synced live HCAD appraisal rolls & CRE Platform workspace");
});

// Certify Merkle Package Button
$("btn-ow-certify")?.addEventListener("click", async () => {
  const property_id = $("ow-cert-prop")?.value;
  const kind = $("ow-cert-kind")?.value || "rent_roll";
  try {
    const r = await fetch("/api/v1/owner/exchanges/certify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ property_id, kind, counterparty: "Lender / Acquisition Diligence Desk" }),
    });
    const j = await r.json();
    if (j.ok && j.workspace) {
      renderOwnerWorkspace(j.workspace);
      window.FactLotStakeholders?.refreshAll?.();
      showToast(`✓ Certified RFC 6962 Merkle package (${j.custody_package.id}) — live on Tenant & Lender Desks!`);
    }
  } catch (e) {
    showToast(`Certification error: ${e.message}`);
  }
});

// Claim Parcel Modal
$("btn-open-claim-modal")?.addEventListener("click", () => $("claim-parcel-modal").classList.add("open"));
$("btn-close-claim-modal")?.addEventListener("click", () => $("claim-parcel-modal").classList.remove("open"));
$("btn-cancel-claim")?.addEventListener("click", () => $("claim-parcel-modal").classList.remove("open"));
document.querySelectorAll(".claim-preset").forEach((b) => {
  b.addEventListener("click", () => {
    $("claim-rid-input").value = b.dataset.rid;
    $("claim-name-input").value = b.dataset.name;
  });
});
$("claim-parcel-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const r = await fetch("/api/v1/owner/workspace/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record_id: fd.get("record_id"), name: fd.get("name") || undefined }),
  });
  const j = await r.json();
  if (j.ok && j.workspace) {
    renderOwnerWorkspace(j.workspace);
    $("claim-parcel-modal").classList.remove("open");
    e.target.reset();
    showToast(`✓ Claimed ${j.claimed_property?.parcel_record_id || "parcel"} with live HCAD roll`);
  }
});

// Add Tenant Lease Modal
$("btn-open-lease-modal")?.addEventListener("click", () => $("add-lease-modal").classList.add("open"));
$("btn-close-lease-modal")?.addEventListener("click", () => $("add-lease-modal").classList.remove("open"));
$("btn-cancel-lease")?.addEventListener("click", () => $("add-lease-modal").classList.remove("open"));
$("add-lease-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const r = await fetch("/api/v1/owner/workspace/leases", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      property_id: fd.get("property_id"),
      tenant_name: fd.get("tenant_name"),
      suite_label: fd.get("suite_label"),
      rentable_sf: Number(fd.get("rentable_sf")),
      monthly_rent_dollars: Number(fd.get("monthly_rent_dollars")),
      lease_type: fd.get("lease_type"),
      expiration_on: fd.get("expiration_on"),
    }),
  });
  const j = await r.json();
  if (j.ok && j.workspace) {
    renderOwnerWorkspace(j.workspace);
    $("add-lease-modal").classList.remove("open");
    e.target.reset();
    showToast(`✓ Minted ${j.lease?.lease_record_id} & recalculated portfolio WALT`);
  }
});

// Texas Tax Code §41.44 Statutory Protest & Tax Exposure Check
async function computeTxDeadline() {
  const tax_year = Number($("tx-year")?.value || 2026);
  const notice_delivered_date = $("tx-notice-date")?.value || "2026-04-28";
  const activeProp =
    ownerWorkspace?.properties?.find((p) => p.id === selectedOwnerPropId) || ownerWorkspace?.properties?.[0];
  const assessed_value = activeProp
    ? activeProp.hcad_live?.latest_value || Math.round(activeProp.market_value_cents / 100)
    : 16800000;
  const effective_tax_rate_pct = activeProp?.tax_rate_pct || 2.34;

  try {
    const r = await fetch("/api/v1/owner/tax/protest-check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tax_year, notice_delivered_date, assessed_value, effective_tax_rate_pct }),
    });
    const j = await r.json();
    const dVal = j.deadline?.value || j.deadline || {};
    const deadline = dVal.deadline || dVal.protest_deadline || "2026-05-28";
    const rawRule = dVal.rule || dVal.governing_rule;
    const rule =
      typeof rawRule === "string"
        ? rawRule
        : rawRule && typeof rawRule === "object"
          ? rawRule.summary || rawRule.description || rawRule.text || rawRule.citation || "Texas Tax Code §41.44(a) — Later of May 15 or 30 days after appraisal notice delivery"
          : "Texas Tax Code §41.44(a) — Later of May 15 or 30 days after appraisal notice delivery";

    $("tx-deadline-visual").innerHTML = `
      <div class="deadline-banner">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
          <span class="tag gold">Tex. Tax Code &sect;41.44</span>
          <span class="muted" style="font-size:0.74rem">${esc(activeProp?.name || "Portfolio Basis")} (${effective_tax_rate_pct}% rate)</span>
        </div>
        <div class="deadline-date">${esc(deadline)}</div>
        <div style="font-size:0.82rem;color:var(--text-soft);margin-bottom:0.6rem">${esc(rule)}</div>
        <div style="display:flex;justify-content:space-between;padding-top:0.55rem;border-top:1px solid var(--border);font-size:0.8rem">
          <span class="muted">Est. Annual Property Tax</span>
          <strong class="num" style="color:var(--gold-bright)">${fmtUsd(j.estimated_annual_tax)} / yr</strong>
        </div>
        <details class="proof-json">
          <summary>View Statutory Notice &amp; Rule Proof</summary>
          <pre>${esc(JSON.stringify(j, null, 2))}</pre>
        </details>
      </div>`;
  } catch (e) {
    if ($("tx-deadline-visual")) $("tx-deadline-visual").innerHTML = `<div class="muted">Deadline error: ${esc(e.message)}</div>`;
  }
}

$("btn-tx-deadline")?.addEventListener("click", computeTxDeadline);
$("btn-owner-tax-pdf")?.addEventListener("click", async () => {
  const r = await fetch(`${API_BASE}/tools/report_create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "tx_protest_deadline",
      format: "pdf",
      arguments: {
        tax_year: Number($("tx-year")?.value || 2026),
        notice_delivered_date: $("tx-notice-date")?.value || "2026-04-28",
      },
    }),
  });
  const j = await r.json();
  if (j.ok && j.result?.base64) {
    const link = document.createElement("a");
    link.href = `data:application/pdf;base64,${j.result.base64}`;
    link.download = j.result.filename || "tx-protest-deadline.pdf";
    link.click();
    showToast(`✓ Downloaded SHA-256 verified ${j.result.filename}`);
  }
});

// =============================================================
// 5B. A+ WORKFLOWS: CRM CONTACTS, 10-MIN BPO BUILDER & RENT-ROLL CSV IMPORT
// =============================================================
if ($("ai-endpoint-mcp")) $("ai-endpoint-mcp").textContent = `${window.location.origin}/mcp`;
if ($("ai-endpoint-a2a")) $("ai-endpoint-a2a").textContent = `${window.location.origin}/.well-known/agent.json`;
if ($("ai-endpoint-openapi")) $("ai-endpoint-openapi").textContent = `${window.location.origin}/openapi.json`;

$("bk-add-contact-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const fd = new FormData(ev.currentTarget);
  const r = await fetch("/api/v1/broker/workspace/contacts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(Object.fromEntries(fd.entries())),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) {
    showToast(j.error || "Live demo is read-only — sign in to add CRM contacts.");
    return;
  }
  ev.currentTarget.reset();
  await loadBrokerAdmin();
  showToast(`✓ Added ${j.contact.name} (${j.contact.company}) to CRM`);
});

async function runTenMinuteBpoBuilder(formObj) {
  const outEl = $("bk-bpo-output");
  if (!outEl) return;
  try {
    const r = await fetch("/api/v1/broker/bpo/build", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(formObj || {}),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      outEl.innerHTML = `<span style="color:#fb7185">${esc(j.error || "BPO calculation error")}</span>`;
      return;
    }
    outEl.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.5rem;margin-bottom:0.55rem">
        <div class="mini-stat">
          <div class="mini-stat-lbl">Indicated As-Is BPO</div>
          <div class="mini-stat-val" style="color:var(--gold-bright)">${fmtUsd(j.as_is.indicated_as_is_value_dollars)}</div>
          <div class="mini-stat-sub">$${esc(j.as_is.indicated_as_is_psf_dollars)}/SF (${esc(j.subject.in_place_occupancy_pct)}% occ.)</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-lbl">Lease-Up Deductions</div>
          <div class="mini-stat-val" style="color:#fb7185">-${fmtUsd(j.lease_up_costs.total_lease_up_deduction_dollars)}</div>
          <div class="mini-stat-sub">Downtime ${fmtUsd(j.lease_up_costs.downtime_rent_loss_dollars, true)} · TI ${fmtUsd(j.lease_up_costs.ti_cost_dollars, true)} · LC ${fmtUsd(j.lease_up_costs.leasing_commission_dollars, true)}</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-lbl">Stabilized BPO</div>
          <div class="mini-stat-val" style="color:#34d399">${fmtUsd(j.stabilized.indicated_stabilized_value_dollars)}</div>
          <div class="mini-stat-sub">$${esc(j.stabilized.indicated_stabilized_psf_dollars)}/SF &middot; ${esc(j.comparables_summary.comp_count)} Comps</div>
        </div>
      </div>
      <div class="muted" style="font-size:0.72rem;padding:0.45rem 0.6rem;border-radius:7px;background:var(--surface-2);border:1px solid var(--border)">
        <strong>22 TAC §535.17(c):</strong> ${esc(j.trec_bpo_disclosure)}
      </div>`;
  } catch {
    // Non-blocking
  }
}

$("bk-bpo-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const fd = new FormData(ev.currentTarget);
  const body = {};
  for (const [k, v] of fd.entries()) {
    body[k] = ["property_name", "parcel_record_id"].includes(k) ? String(v) : Number(v);
  }
  await runTenMinuteBpoBuilder(body);
  showToast("✓ Recomputed deterministic As-Is & Stabilized BPO (`calc.direct_cap@1`)");
});

$("btn-bk-load-sample-listings-csv")?.addEventListener("click", () => {
  const inp = $("bk-listing-csv-input");
  if (!inp) return;
  inp.value = [
    "Name,Submarket,Address,Record ID,Asset Class,Listing Type,SF,Asking Price",
    "Greenspoint Rail Distribution II,North Beltway 8 / Port,16420 Hardy Rd Houston TX 77060,par_BDHND3J3CFSFE,Industrial,for_lease,84500,$10.25/SF/yr NNN",
    "Katy Freeway Corporate Center,Energy Corridor,15995 N Barkers Landing Rd Houston TX 77079,par_FJ8GKHHG6WZ2G,Office,for_sale,113299,$19850000",
  ].join("\n");
  showToast("Loaded sample Houston CRE listings CSV — click Import Draft Listings.");
});

$("bk-listing-import-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const fd = new FormData(ev.currentTarget);
  const r = await fetch("/api/v1/broker/workspace/listings/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ csv_text: fd.get("csv_text") }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) {
    showToast(j.error || "Live demo is read-only — sign in to bulk-import draft listings.");
    return;
  }
  await loadBrokerAdmin();
  showToast(`✓ Imported ${j.imported_count} draft listings (§1101.806 agreement required before public publish)`);
});

$("btn-ow-load-sample-csv")?.addEventListener("click", () => {
  const inp = $("ow-rentroll-csv-input");
  if (!inp) return;
  inp.value = [
    "Property,Suite,Tenant,Rentable SF,Monthly Base Rent,Lease Start,Lease End,Option Notice,Security Deposit,Lease Type",
    "Portway Logistics Center,Suite 100,Sabine River Industrial Supply Inc.,68400,56145,2022-07-01,2031-06-30,2030-09-30,62500,NNN",
    "Portway Logistics Center,Suite 200,Gulf Coast Cold Logistics LLC,93888,80196,2027-04-01,2034-03-31,2033-06-30,85000,NNN",
  ].join("\n");
  showToast("Loaded sample Yardi Commercial CSV rent roll — click Import & Reconcile.");
});

$("ow-rentroll-import-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const fd = new FormData(ev.currentTarget);
  const r = await fetch("/api/v1/owner/workspace/import-rent-roll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      source_system: fd.get("source_system"),
      csv_text: fd.get("csv_text"),
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) {
    showToast(j.error || "Live demo is read-only — sign in to import Yardi/AppFolio rent rolls.");
    return;
  }
  if (j.workspace) renderOwnerWorkspace(j.workspace);
  showToast(`✓ Imported ${j.imported_count} leases (${j.source_system}) — Occupancy, WALT & NOI reconciled!`);
});

// =============================================================
// 6. LIVE BACKBONE & CUSTODY STATS
// =============================================================
async function loadStats() {
  try {
    const r = await fetch(`${API_BASE}/app?op=stats`);
    const j = await r.json();
    const s = j.result || j;
    if (s.parcels) $("kpi-nat-parcels").textContent = `${(Number(s.parcels) / 1e6).toFixed(2)}M`;
    if (s.packages !== undefined) $("ex-packages").textContent = fmtNum(s.packages);
    if (s.reliances !== undefined) {
      $("kpi-reliances").textContent = `${fmtNum(s.reliances)} live`;
      $("kpi-demo-rel").textContent = `${fmtNum(s.demo_reliances ?? 0)} demo · cre-custody-pg HA`;
    }
    if (s.packages_disputed !== undefined) $("ex-disputed").textContent = fmtNum(s.packages_disputed);
    if (s.corrections !== undefined) $("ex-corrections").textContent = fmtNum(s.corrections);
  } catch {
    // Non-blocking
  }
}

$("btn-ex-stats")?.addEventListener("click", loadStats);

// =============================================================
// BOOT & URL PARAMETER HYDRATION
// =============================================================
const urlParams = new URLSearchParams(window.location.search);
// Only honor URL rebranding parameters for signed-in users (prevents unauthenticated arbitrary firm rebranding)
if (window.FactLotAuth?.isSignedIn?.()) {
  if (urlParams.get("firm")) $("dom-firm").value = urlParams.get("firm");
  if (urlParams.get("domain")) $("dom-host").value = urlParams.get("domain");
}
if (urlParams.get("theme")) $("dom-theme").value = urlParams.get("theme");

const initialHash = window.location.hash.replace("#", "");
if (initialHash && $(`view-${initialHash}`)) {
  switchView(initialHash);
}

window.addEventListener("factlot:workspace-changed", () => {
  const role = window.FactLotAuth?.getActiveRole?.();
  const isDemo = !window.FactLotAuth?.isSignedIn?.();
  if (isDemo || ["broker", "agent", "assistant"].includes(role)) loadBrokerAdmin();
  if (isDemo || ["owner", "pm"].includes(role)) loadOwnerWorkspace();
});

window.switchView = switchView;
window.showToast = showToast;
syncStudioBranding();
renderKanban();
renderDrafts();
{
  const bootRole = window.FactLotAuth?.getActiveRole?.();
  const bootIsDemo = !window.FactLotAuth?.isSignedIn?.();
  if (bootIsDemo || ["broker", "agent", "assistant"].includes(bootRole)) {
    loadBrokerAdmin();
  }
  if (bootIsDemo) {
    runTenMinuteBpoBuilder();
  }
  calcCommission();
  runDebtCalc(false);
  if (bootIsDemo || ["owner", "pm"].includes(bootRole)) {
    loadOwnerWorkspace();
    runCamReconciliation();
  }
}
loadStats();
if (initialHash === "houston") {
  window._houSearched = true;
  searchHouston();
}

// =============================================================
// 7. BROKER FACTLOT DATABASE WORKFLOW DRAWER & DAY-1 LAUNCHPAD
// =============================================================
let bkDbRowsCache = [];
let selectedBkDbParcel = null;

function countyCodeToSubmarket(county) {
  const map = {
    "201": "Houston / Harris County",
    "157": "Sugar Land / Fort Bend",
    "339": "The Woodlands / Montgomery",
    "167": "Galveston Corridor",
    "039": "Pearland / Brazoria",
  };
  return map[county] || "Greater Houston";
}

function normalizeBrokerAssetClass(rawType) {
  const t = String(rawType || "industrial").toLowerCase();
  if (t.includes("office")) return "office";
  if (t.includes("retail")) return "retail";
  if (t.includes("multi")) return "multifamily";
  return "industrial";
}

async function searchBrokerFactLotDb() {
  const tbody = $("bk-db-rows");
  if (!tbody) return;
  const county = $("bk-db-county")?.value || "201";
  const type = $("bk-db-type")?.value || "";
  const q = $("bk-db-q")?.value.trim() || "";
  const sp = new URLSearchParams({ op: "search", state: "48", county, limit: "18" });
  if (type) sp.set("type", type);
  if (q) sp.set("q", q);

  tbody.innerHTML = `<tr><td colspan="5" class="muted">Querying live FactLot Public-Record Database (cre-record-pg)…</td></tr>`;
  try {
    const res = await fetch(`${API_BASE}/app?${sp.toString()}`);
    const j = await res.json();
    const rows = j.result?.rows ?? [];
    bkDbRowsCache = rows;
    if ($("bk-db-count-pill")) $("bk-db-count-pill").textContent = `${rows.length} Live Parcels`;
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="muted">No matching parcels found — try broadening your keyword or switching county.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows
      .map(
        (r, idx) => `<tr class="clickable ${idx === 0 ? "selected-row" : ""}" data-bkdb-idx="${idx}">
          <td>
            <strong>${esc(r.address || r.apn || "Commercial Parcel")}</strong><br />
            <code class="muted" style="font-size:0.73rem">${esc(r.record_id)} &middot; APN ${esc(r.apn || "—")}${r.city ? ` &middot; ${esc(r.city)}` : ""}</code>
          </td>
          <td><span class="tag gold">${esc(r.property_type || "commercial")}</span></td>
          <td class="num">${r.building_area_sf ? `${fmtNum(r.building_area_sf)} SF` : "Land / Site"}</td>
          <td class="num"><strong>${fmtUsd(r.latest_value)}</strong></td>
          <td><button type="button" class="btn btn-gold btn-sm" data-bkdb-pick="${idx}">Select &rarr;</button></td>
        </tr>`,
      )
      .join("");

    selectBrokerDbParcel(rows[0], county);
    tbody.querySelectorAll("[data-bkdb-idx]").forEach((tr) => {
      tr.addEventListener("click", () => {
        tbody.querySelectorAll("tr").forEach((x) => x.classList.remove("selected-row"));
        tr.classList.add("selected-row");
        const p = bkDbRowsCache[Number(tr.dataset.bkdbIdx)];
        if (p) selectBrokerDbParcel(p, county);
      });
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">Database search error: ${esc(err.message)}</td></tr>`;
  }
}

function selectBrokerDbParcel(p, countyCode) {
  if (!p) return;
  selectedBkDbParcel = { ...p, county_code: countyCode || $("bk-db-county")?.value || "201" };
  const panel = $("bk-db-selected-panel");
  if (!panel) return;
  panel.style.display = "block";
  $("bk-db-sel-tag").textContent = `${(p.property_type || "commercial").toUpperCase()} · APN ${p.apn || "—"}`;
  $("bk-db-sel-title").textContent = `${p.address || p.apn}${p.city ? `, ${p.city}, TX` : ""}`;
  $("bk-db-sel-rid").textContent = p.record_id;
  $("bk-db-sel-meta").textContent = `Building Area: ${p.building_area_sf ? `${fmtNum(p.building_area_sf)} SF` : "Land Parcel"} · County Certified Roll: ${fmtUsd(p.latest_value)} · Choose any 1-click workflow below:`;
}

$("bk-db-search-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  searchBrokerFactLotDb();
});

$("btn-toggle-broker-db-drawer")?.addEventListener("click", () => {
  const card = $("broker-db-workflow-card");
  const body = $("bk-db-drawer-body");
  if (!card || !body) return;
  body.style.display = "block";
  if ($("btn-collapse-bk-db")) $("btn-collapse-bk-db").textContent = "Hide";
  card.scrollIntoView({ behavior: "smooth", block: "start" });
  if (!bkDbRowsCache.length) searchBrokerFactLotDb();
});

$("btn-collapse-bk-db")?.addEventListener("click", () => {
  const body = $("bk-db-drawer-body");
  if (!body) return;
  const hidden = body.style.display === "none";
  body.style.display = hidden ? "block" : "none";
  $("btn-collapse-bk-db").textContent = hidden ? "Hide" : "Expand";
  if (hidden && !bkDbRowsCache.length) searchBrokerFactLotDb();
});

// Day-1 Launchpad quick triggers
$("btn-day1-open-db")?.addEventListener("click", () => {
  $("btn-toggle-broker-db-drawer")?.click();
});
$("btn-day1-add-listing")?.addEventListener("click", () => {
  $("btn-quick-add-listing")?.click();
});
$("btn-day1-open-packets")?.addEventListener("click", () => {
  if (selectedBkDbParcel && window.FactLotPackets?.openComposerWithParcel) {
    window.FactLotPackets.openComposerWithParcel(selectedBkDbParcel);
  } else {
    switchView("exchange");
  }
});
$("btn-day1-invite-agent")?.addEventListener("click", () => {
  switchView("admin");
  setTimeout(() => $("btn-generate-invite")?.scrollIntoView({ behavior: "smooth", block: "center" }), 120);
});

// Workflow 1: Build Property Page & 4-Page Flyer from Selected Parcel
$("btn-bkdb-to-listing")?.addEventListener("click", async () => {
  const p = selectedBkDbParcel;
  if (!p) return;
  const submarket = countyCodeToSubmarket(p.county_code);
  const cls = normalizeBrokerAssetClass(p.property_type);
  const cleanCls = cls === "multifamily" ? "retail" : cls;
  const title = p.address ? `${p.address}${p.city ? ` (${p.city})` : ""}` : `Parcel ${p.apn || p.record_id}`;

  $("add-listing-form")?.reset();
  if ($("listing-edit-id")) $("listing-edit-id").value = "";
  if ($("listing-modal-title")) $("listing-modal-title").textContent = `Build Property Page & 4-Page Flyer — ${title}`;
  if ($("lst-in-name")) $("lst-in-name").value = title;
  if ($("lst-in-submarket")) $("lst-in-submarket").value = submarket;
  if ($("lst-in-address")) $("lst-in-address").value = `${p.address || p.apn}, ${p.city || "Houston"}, TX`;
  if ($("lst-in-record")) $("lst-in-record").value = p.record_id;
  if ($("lst-in-class")) $("lst-in-class").value = cleanCls;
  if ($("lst-in-pagemode")) $("lst-in-pagemode").value = "flagship";
  if ($("lst-in-price")) {
    $("lst-in-price").value =
      cleanCls === "office" ? "$32.50 / SF / yr FSG" : cleanCls === "retail" ? "$46.00 / SF / yr NNN" : "$11.25 / SF / yr NNN";
  }
  $("add-listing-modal")?.classList.add("open");
  $("btn-hydrate-listing")?.click();
});

// Workflow 2: Add Deal to Pipeline from Selected Parcel
$("btn-bkdb-to-deal")?.addEventListener("click", () => {
  const p = selectedBkDbParcel;
  if (!p) return;
  const form = $("new-deal-form");
  if (!form) return;
  const submarket = countyCodeToSubmarket(p.county_code);
  const cls = normalizeBrokerAssetClass(p.property_type);
  const dealCls = cls === "office" ? "Office" : cls === "retail" ? "Retail" : "Industrial";
  const vol = Number(p.latest_value) > 0 ? Math.round(Number(p.latest_value)) : 6500000;
  form.querySelector('input[name="title"]').value = `${p.address || p.apn}${p.building_area_sf ? ` — ${fmtNum(p.building_area_sf)} SF` : ""}`;
  form.querySelector('input[name="submarket"]').value = submarket;
  form.querySelector('select[name="assetClass"]').value = dealCls;
  form.querySelector('input[name="volume"]').value = String(vol);
  form.querySelector('input[name="fee"]').value = String(Math.round(vol * 0.03));
  form.querySelector('input[name="recordId"]').value = p.record_id;
  $("new-deal-modal")?.classList.add("open");
});

// Workflow 3: Load Parcel into 10-Min As-Is & Stabilized BPO Builder
$("btn-bkdb-to-bpo")?.addEventListener("click", () => {
  const p = selectedBkDbParcel;
  const form = $("bk-bpo-form");
  if (!p || !form) return;
  const bldgSf = Number(p.building_area_sf) > 0 ? Math.round(Number(p.building_area_sf)) : 45000;
  const rollVal = Number(p.latest_value) > 0 ? Number(p.latest_value) : bldgSf * 125;
  const stabNoi = Math.round(rollVal * 0.068);
  const inPlaceOcc = Math.round(bldgSf * 0.82);
  const inPlaceNoi = Math.round(stabNoi * 0.82);

  form.querySelector('input[name="property_name"]').value = `${p.address || p.apn}${p.city ? ` (${p.city})` : ""}`;
  form.querySelector('input[name="parcel_record_id"]').value = p.record_id;
  form.querySelector('input[name="building_sf"]').value = String(bldgSf);
  form.querySelector('input[name="in_place_occupied_sf"]').value = String(inPlaceOcc);
  form.querySelector('input[name="in_place_noi_dollars"]').value = String(inPlaceNoi);
  form.querySelector('input[name="stabilized_noi_dollars"]').value = String(stabNoi);
  form.scrollIntoView({ behavior: "smooth", block: "center" });
  runTenMinuteBpoBuilder();
  showToast(`✓ Loaded ${p.record_id} (${fmtNum(bldgSf)} SF) into 10-Minute BPO Builder`);
});

// Workflow 4: Open Sealed Listing Pitch / Offering Packet Composer with Parcel Facts
$("btn-bkdb-to-packet")?.addEventListener("click", () => {
  if (!selectedBkDbParcel) return;
  window.FactLotPackets?.openComposerWithParcel?.(selectedBkDbParcel, { packet_type: "listing_pitch" });
});

// Workflow 5: Pre-Fill Verified Comp in Houston Comparables Vault
$("btn-bkdb-to-comp")?.addEventListener("click", () => {
  const p = selectedBkDbParcel;
  const form = $("hou-add-comp-form");
  if (!p || !form) return;
  const cls = normalizeBrokerAssetClass(p.property_type);
  form.querySelector('input[name="property_name"]').value = p.address || p.apn || p.record_id;
  form.querySelector('input[name="submarket"]').value = countyCodeToSubmarket(p.county_code);
  form.querySelector('input[name="address"]').value = `${p.address || p.apn}, ${p.city || "Houston"}, TX`;
  form.querySelector('select[name="asset_class"]').value = cls;
  if (p.building_area_sf) form.querySelector('input[name="area_sf"]').value = String(Math.round(Number(p.building_area_sf)));
  form.scrollIntoView({ behavior: "smooth", block: "center" });
  showToast(`✓ Pre-filled ${p.address || p.record_id} in Comparables Vault — enter your verified comp terms`);
});

// Auto-load initial live Harris County parcels into Broker DB Drawer
searchBrokerFactLotDb();
