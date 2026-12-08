/**
 * FactLot Dual-Funnel Growth, Developer API Metering & Product-Led Sales (PLS) Command Center UI
 * Connects live to `/api/v1/growth/*` (PostgreSQL 17 FORCE RLS).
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
      if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
      if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
    }
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(v);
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
    window._toastTimer = setTimeout(() => el.classList.remove("show"), 4500);
  }

  function safeHref(u, fallback = "/broker-site.html") {
    const s = String(u ?? "").trim();
    if (!s) return fallback;
    if (s.startsWith("/") && !s.startsWith("//")) return s;
    try {
      const parsed = new URL(s);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return s;
    } catch {
      // ignore invalid URL
    }
    return fallback;
  }

  function updateRoiCalculator() {
    const seats = Math.max(1, Number($("gr-roi-seats")?.value || 10));
    const costarPerSeat = 7200; // $600/mo avg CoStar seat
    const buildoutPerSeat = 1200; // CRM + OM + marketing
    const legacyAnnual = seats * (costarPerSeat + buildoutPerSeat) + 6000; // + hosting/website upkeep
    const annualSavings = Math.max(12000, Math.round(legacyAnnual * 0.68));
    if ($("gr-roi-legacy")) $("gr-roi-legacy").textContent = `${fmtUsd(legacyAnnual)} / yr`;
    if ($("gr-roi-savings")) $("gr-roi-savings").textContent = `${fmtUsd(annualSavings)} / yr`;
    if ($("gr-roi-sub")) $("gr-roi-sub").textContent = `Based on ${seats} commercial brokers replacing legacy CoStar + Buildout + agency site overhead`;
  }

  async function loadGrowthSummary() {
    try {
      const r = await fetch("/api/v1/growth/summary");
      const j = await r.json();
      if (!j.ok) return;

      const s = j.usage_summary || {};
      if ($("gr-kpi-keys")) $("gr-kpi-keys").textContent = String(s.active_keys ?? 0);
      if ($("gr-kpi-calls")) $("gr-kpi-calls").textContent = Number(s.total_calls ?? 0).toLocaleString();
      if ($("gr-kpi-pqls")) $("gr-kpi-pqls").textContent = String(s.hot_pql_count ?? 0);
      if ($("gr-kpi-briefings")) $("gr-kpi-briefings").textContent = String(s.open_briefings ?? 0);

      // Render Public Pricing Ladder + Stripe Checkout buttons (Solo Pro $149/mo, Dev API $49-$199/mo)
      const plansGrid = $("gr-plans-grid");
      if (plansGrid && Array.isArray(j.plans)) {
        plansGrid.innerHTML = j.plans
          .map(
            (p) => `
            <div class="lead-card" style="display:flex;flex-direction:column;justify-content:space-between;border-color:${p.id === "institutional_private" ? "rgba(201,168,106,0.55)" : "var(--border)"}">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;flex-wrap:wrap">
                  <strong style="font-size:0.95rem">${esc(p.name)}</strong>
                  <span class="tag ${p.id === "institutional_private" ? "gold" : p.price_label.startsWith("$0") ? "green" : ""}">${esc(p.price_label)}</span>
                </div>
                <div class="muted" style="font-size:0.74rem;margin:0.25rem 0 0.55rem">${esc(p.audience)}</div>
                <ul style="margin:0;padding-left:1.05rem;font-size:0.77rem;color:var(--text-soft);display:grid;gap:0.25rem">
                  ${(p.highlights || []).map((h) => `<li>${esc(h)}</li>`).join("")}
                </ul>
              </div>
              <div style="margin-top:0.7rem;display:grid;gap:0.45rem">
                <div style="font-size:0.72rem;color:var(--text-dim)" class="mono">Quota: ${Number(p.monthly_calls || 0).toLocaleString()} metered calls/mo</div>
                ${
                  p.checkout_plan_code
                    ? `<button type="button" class="btn btn-gold btn-sm" data-stripe-plan="${esc(p.checkout_plan_code)}">Upgrade via Stripe (${esc(p.price_label)}) &rarr;</button>`
                    : ""
                }
              </div>
            </div>`,
          )
          .join("");

        plansGrid.querySelectorAll("[data-stripe-plan]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const planCode = btn.dataset.stripePlan;
            const firstKey = (j.api_keys || [])[0];
            const email = firstKey?.owner_email || window.prompt("Enter your billing email for Stripe Checkout:") || "";
            if (!email.includes("@")) return;
            const rCo = await fetch("/api/v1/growth/billing/checkout", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                plan_code: planCode,
                api_key_id: firstKey?.id || undefined,
                customer_email: email.trim(),
              }),
            });
            const co = await rCo.json();
            if (!rCo.ok || !co.ok) {
              toast(`⛔ ${co.error || "Stripe Checkout error"}`);
              return;
            }
            if (co.mode !== "preview_mode" && co.checkout_url) {
              window.open(safeHref(co.checkout_url, "/#growth"), "_blank", "noopener,noreferrer");
              toast(`✓ Stripe Checkout opened for ${planCode}.`);
              return;
            }
            const box = $("gr-checkout-result");
            if (box) {
              box.style.display = "block";
              box.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap">
                  <div>
                    <strong style="color:var(--gold-bright)">Stripe Checkout Session Created (${esc(co.subscription?.plan_name || planCode)})</strong>
                    <div class="muted" style="font-size:0.77rem;margin-top:0.2rem">${esc(co.setup_note || "")} Session: <code class="mono">${esc(co.session_id)}</code></div>
                  </div>
                  <button type="button" class="btn btn-emerald btn-sm" id="gr-btn-sim-upgrade" data-session="${esc(co.session_id)}">&#10003; Simulate Paid Upgrade &amp; Lift Quota</button>
                </div>`;
              $("gr-btn-sim-upgrade")?.addEventListener("click", async (ev) => {
                const sid = ev.currentTarget.dataset.session;
                const rc = await fetch("/api/v1/growth/billing/complete-demo-checkout", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ session_id: sid }),
                });
                const cj = await rc.json();
                if (rc.ok && cj.ok) {
                  toast(`✓ ${cj.message}`);
                  box.style.display = "none";
                  await loadGrowthSummary();
                } else {
                  toast(`⛔ ${cj.error || "Upgrade failed"}`);
                }
              });
            }
            await loadGrowthSummary();
          });
        });
      }

      // Render Automated 2+ Domain Founder PQL Alerts
      const alertsList = $("gr-founder-alerts-list");
      const alertsPill = $("gr-unread-alerts-pill");
      const alerts = j.founder_alerts || [];
      const unreadCount = alerts.filter((a) => a.status === "unread").length;
      if (alertsPill) {
        alertsPill.textContent = unreadCount > 0 ? `${unreadCount} Unread 2+ Agent Alert${unreadCount === 1 ? "" : "s"}` : "All Alerts Reviewed";
        alertsPill.className = `tag ${unreadCount > 0 ? "warn" : "green"}`;
      }
      if (alertsList) {
        alertsList.innerHTML =
          alerts
            .map((a) => {
              const demoHref = safeHref(
                a.rebranded_demo_url || `/broker-site.html?mockup=1&firm=${encodeURIComponent(a.firm_name)}&domain=${encodeURIComponent(a.corporate_domain)}`,
              );
              const emails = Array.isArray(a.agent_emails) ? a.agent_emails : [];
              return `
                <div class="lead-card" style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;border-color:${a.status === "unread" ? "rgba(251,191,36,0.55)" : "var(--border)"}">
                  <div>
                    <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap">
                      <span class="tag ${a.status === "unread" ? "warn" : "green"}">${a.status === "unread" ? "🔥 2+ Agents Detected" : esc(a.status)}</span>
                      <strong>${esc(a.firm_name)}</strong>
                      <span class="muted mono" style="font-size:0.73rem">@${esc(a.corporate_domain)} · ${a.active_free_agents} agents</span>
                    </div>
                    <div style="font-size:0.8rem;margin-top:0.25rem;color:var(--text-soft)">${esc(a.headline)}</div>
                    <div class="muted" style="font-size:0.73rem;margin-top:0.2rem">Signups: ${emails.map((e) => esc(e)).join(", ")} · Est. Legacy Spend: <strong>${fmtUsd(Number(a.estimated_legacy_spend_cents || 0) / 100)}/yr</strong></div>
                  </div>
                  <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
                    <a class="btn btn-gold btn-sm" href="${esc(demoHref)}" target="_blank" rel="noopener noreferrer">Open Pre-Branded Demo &#8599;</a>
                    ${a.status === "unread" ? `<button type="button" class="btn btn-secondary btn-sm" data-ack-alert="${esc(a.id)}">&#10003; Acknowledge</button>` : ""}
                  </div>
                </div>`;
            })
            .join("") || `<div class="muted">No 2+ agent same-domain brokerage alerts yet. Mint 2 free keys on any corporate domain above to watch the alert fire live!</div>`;

        alertsList.querySelectorAll("[data-ack-alert]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.ackAlert;
            const ra = await fetch(`/api/v1/growth/alerts/${encodeURIComponent(id)}/ack`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ status: "acknowledged" }),
            });
            if (ra.ok) {
              toast("✓ Founder PQL alert acknowledged.");
              await loadGrowthSummary();
            }
          });
        });
      }

      // Render Active API Keys Table
      const kBody = $("gr-api-keys-rows");
      if (kBody) {
        const keys = j.api_keys || [];
        kBody.innerHTML =
          keys
            .map((k) => {
              const pct = Math.min(100, Math.round((Number(k.calls_this_month || 0) / Math.max(1, Number(k.monthly_call_limit || 1))) * 100));
              return `
                <tr>
                  <td><strong>${esc(k.label)}</strong><div class="muted mono" style="font-size:0.72rem">${esc(k.key_prefix)}… · ${esc(k.owner_email)}</div></td>
                  <td><span class="tag">${esc(k.tier)}</span></td>
                  <td>
                    <div class="mono" style="font-size:0.75rem">${k.calls_this_month} / ${k.monthly_call_limit} (${pct}%)</div>
                    <div style="height:5px;background:var(--bg);border-radius:999px;overflow:hidden;margin-top:0.25rem">
                      <div style="height:100%;width:${pct}%;background:${k.circuit_breaker_tripped ? "#fb7185" : "#34d399"}"></div>
                    </div>
                  </td>
                  <td><span class="tag ${k.circuit_breaker_tripped ? "warn" : "green"}">${k.circuit_breaker_tripped ? "429 Tripped" : "Active"}</span></td>
                  <td>
                    <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                      <button class="btn btn-secondary btn-sm" data-gr-meter="${esc(k.id)}">Meter +1</button>
                      <button class="btn btn-secondary btn-sm" data-gr-revoke="${esc(k.id)}" style="color:#fb7185">Revoke</button>
                    </div>
                  </td>
                </tr>`;
            })
            .join("") || `<tr><td colspan="5" class="muted">No API keys minted yet — mint your first free key above in 5 seconds!</td></tr>`;

        kBody.querySelectorAll("[data-gr-meter]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.grMeter;
            const r = await fetch("/api/v1/growth/meter", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ api_key_id: id, event_kind: "mcp_tool_call", tool_name: "cre_search_parcels", cost_units: 1 }),
            });
            const out = await r.json();
            if (!r.ok) {
              toast(`⛔ ${out.error || "Quota limit reached"}`);
            } else {
              toast(`✓ Metered 1 MCP call — ${out.remaining_calls} calls remaining this month.`);
            }
            await loadGrowthSummary();
          });
        });

        kBody.querySelectorAll("[data-gr-revoke]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.grRevoke;
            const r = await fetch(`/api/v1/growth/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
            if (r.ok) {
              toast("Revoked API key.");
              await loadGrowthSummary();
            }
          });
        });
      }

      // Render Hot Brokerage PQL Account Graph (Product-Led Sales)
      const pBody = $("gr-pql-rows");
      if (pBody) {
        const nextStageMap = {
          detected: "hot_pql",
          hot_pql: "demo_built",
          demo_built: "briefing_scheduled",
          briefing_scheduled: "proposal_sent",
          proposal_sent: "closed_flagship",
        };
        pBody.innerHTML =
          (j.pql_accounts || [])
            .map((p) => {
              const nextSt = nextStageMap[p.stage];
              const demoHref = safeHref(
                p.rebranded_demo_url || `/broker-site.html?mockup=1&firm=${encodeURIComponent(p.firm_name)}&domain=${encodeURIComponent(p.corporate_domain)}`,
              );
              return `
                <tr>
                  <td>
                    <strong>${esc(p.firm_name)}</strong>
                    <div class="muted mono" style="font-size:0.72rem">@${esc(p.corporate_domain)} · ${esc(p.metro)}</div>
                  </td>
                  <td class="num"><strong>${p.active_free_agents} agents</strong><div class="muted" style="font-size:0.72rem">${p.monthly_tool_calls} MCP calls</div></td>
                  <td class="num"><span class="tag ${p.pql_score >= 80 ? "warn" : "gold"}">${p.pql_score}/100</span></td>
                  <td class="num">${fmtUsd(Number(p.estimated_legacy_spend_cents || 0) / 100)}/yr</td>
                  <td><span class="tag ${p.stage === "closed_flagship" ? "green" : p.stage === "hot_pql" ? "warn" : "gold"}">${esc(p.stage.replace(/_/g, " "))}</span></td>
                  <td>
                    <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                      <a class="btn btn-gold btn-sm" href="${esc(demoHref)}" target="_blank" rel="noopener noreferrer">Live Firm Demo &#8599;</a>
                      ${nextSt ? `<button class="btn btn-secondary btn-sm" data-pql-adv="${esc(p.id)}" data-next="${esc(nextSt)}">Advance &rarr;</button>` : ""}
                    </div>
                  </td>
                </tr>`;
            })
            .join("") || `<tr><td colspan="6" class="muted">No corporate brokerage domains clustered yet.</td></tr>`;

        pBody.querySelectorAll("[data-pql-adv]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.pqlAdv;
            const stage = btn.dataset.next;
            const r = await fetch(`/api/v1/growth/pqls/${encodeURIComponent(id)}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ stage }),
            });
            if (r.ok) {
              toast(`✓ PQL account moved to "${stage.replace(/_/g, " ")}"`);
              await loadGrowthSummary();
            }
          });
        });
      }

      // Render Private Institutional Briefings Queue
      const bBox = $("gr-briefings-list");
      if (bBox) {
        bBox.innerHTML =
          (j.briefings || [])
            .map(
              (b) => `
              <div class="lead-card" style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap">
                <div>
                  <span class="tag gold" style="margin-right:0.35rem">${esc(b.stakeholder_type)}</span>
                  <strong>${esc(b.firm_name)}</strong> <span class="muted">(${b.team_size} seats · ${esc(b.metro)})</span>
                  <div class="muted" style="font-size:0.75rem;margin-top:0.15rem">${esc(b.contact_name)} · ${esc(b.contact_email)} · Est. Legacy Savings: <strong style="color:#34d399">${fmtUsd(Number(b.estimated_annual_savings_cents || 0) / 100)}/yr</strong></div>
                </div>
                <a class="btn btn-emerald btn-sm" href="${esc(safeHref(b.rebranded_demo_url, "/broker-site.html"))}" target="_blank" rel="noopener noreferrer">Open Custom Firm Preview &#8599;</a>
              </div>`,
            )
            .join("") || `<div class="muted">No private briefing requests yet.</div>`;
      }
    } catch {
      // non-blocking
    }
  }

  function bindGrowthEvents() {
    $("gr-roi-seats")?.addEventListener("input", updateRoiCalculator);

    $("gr-mint-key-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const outBox = $("gr-mint-key-result");
      const r = await fetch("/api/v1/growth/api-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          label: fd.get("label"),
          owner_email: fd.get("owner_email"),
          tier: fd.get("tier"),
          firm_name: fd.get("firm_name"),
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        toast(`⛔ ${j.error || "Unable to mint API key"}`);
        return;
      }
      if (outBox) {
        outBox.style.display = "block";
        outBox.innerHTML = `
          <div style="margin-bottom:0.45rem"><strong style="color:#34d399">&#10003; Live API Key Minted (shown once — stored as SHA-256 hash only):</strong></div>
          <code class="mono" style="display:block;padding:0.5rem;background:var(--bg);border:1px solid var(--border);border-radius:6px;user-select:all;margin-bottom:0.6rem">${esc(j.plaintext_key_once)}</code>
          <div style="font-size:0.76rem;color:var(--text-soft);margin-bottom:0.35rem">Paste into Claude Desktop / Cursor MCP config:</div>
          <pre style="margin:0;padding:0.6rem;background:var(--bg);border:1px solid var(--border);border-radius:6px;font-size:0.72rem;overflow:auto">${esc(JSON.stringify(j.mcp_snippet, null, 2))}</pre>
          ${j.pql_account ? `<div class="muted" style="font-size:0.75rem;margin-top:0.5rem">Auto-clustered into PQL Account Graph: <strong>${esc(j.pql_account.firm_name)}</strong> (${j.pql_account.active_free_agents} active agent(s), Score ${j.pql_account.pql_score}/100)</div>` : ""}
          ${j.founder_alert ? `<div style="margin-top:0.45rem;padding:0.45rem 0.6rem;border-radius:6px;background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.45);font-size:0.77rem"><strong>🔥 Founder PQL Alert Fired:</strong> ${esc(j.founder_alert.headline)}</div>` : ""}
        `;
      }
      e.target.reset();
      toast(j.founder_alert ? `🔥 Founder PQL Alert fired for @${j.founder_alert.corporate_domain} (${j.founder_alert.active_free_agents} agents)!` : "✓ Minted live FactLot MCP/API key & updated PQL Account Graph!");
      await loadGrowthSummary();
    });

    $("gr-briefing-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await fetch("/api/v1/growth/briefings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contact_name: fd.get("contact_name"),
          contact_email: fd.get("contact_email"),
          firm_name: fd.get("firm_name"),
          custom_domain: fd.get("custom_domain"),
          stakeholder_type: fd.get("stakeholder_type"),
          metro: fd.get("metro"),
          team_size: Number(fd.get("team_size") || 10),
          current_stack: fd.get("current_stack"),
        }),
      });
      const j = await r.json();
      if (j.ok) {
        e.target.reset();
        toast(`✓ Private Briefing booked for ${j.briefing.firm_name} — Live Custom Preview ready!`);
        await loadGrowthSummary();
      }
    });
  }

  window.FactLotGrowth = { loadGrowthSummary };

  document.addEventListener("DOMContentLoaded", () => {
    updateRoiCalculator();
    bindGrowthEvents();
    loadGrowthSummary();
  });
})();
