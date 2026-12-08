/**
 * FactLot Brokerage Admin Pro — Live Visitor & AI-Agent Analytics,
 * SEO & AI-Agent-Native Command Center, GCS Agent Portrait Uploads,
 * and Inline Team Invite Workflows.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  let currentDays = 30;
  let lastAnalytics = null;

  function toast(msg) {
    const t = $("toast-banner");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(window.__flToastTimer);
    window.__flToastTimer = setTimeout(() => t.classList.remove("show"), 4200);
  }

  function renderAnalytics(data) {
    lastAnalytics = data;
    const s = data.summary || {};
    if ($("an-views")) $("an-views").textContent = (Number(s.pageviews || 0) + Number(s.listing_views || 0)).toLocaleString();
    if ($("an-unique")) $("an-unique").textContent = Number(s.unique_visitors || 0).toLocaleString();
    if ($("an-ai-hits")) $("an-ai-hits").textContent = Number(s.ai_agent_hits || 0).toLocaleString();
    if ($("an-concierge")) $("an-concierge").textContent = Number(s.concierge_chats || 0).toLocaleString();
    if ($("an-om")) $("an-om").textContent = Number(s.om_downloads || 0).toLocaleString();
    if ($("an-conv")) $("an-conv").textContent = `${Number(s.conversion_rate_pct || 0).toFixed(1)}%`;
    if ($("an-conv-sub")) $("an-conv-sub").textContent = `${s.lead_conversions || 0} leads · ${s.search_bot_hits || 0} search bots`;

    // 14-day stacked traffic bar chart
    const chart = $("an-daily-chart");
    if (chart) {
      const series = data.daily_series || [];
      const maxDay = Math.max(1, ...series.map((d) => d.human + d.ai_agent + d.search_bot));
      chart.innerHTML = series
        .map((d) => {
          const total = d.human + d.ai_agent + d.search_bot;
          const hHuman = Math.round((d.human / maxDay) * 100);
          const hAi = Math.round((d.ai_agent / maxDay) * 100);
          const hBot = Math.round((d.search_bot / maxDay) * 100);
          const label = d.date.slice(5);
          return `
            <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:0.25rem;min-width:22px" title="${d.date}: ${d.human} human, ${d.ai_agent} AI agents, ${d.search_bot} search bots, ${d.leads} leads">
              <div style="font-size:0.65rem;color:var(--text-dim);font-family:var(--mono)">${total || ""}</div>
              <div style="width:100%;height:110px;display:flex;flex-direction:column;justify-content:flex-end;gap:1px;background:rgba(255,255,255,0.03);border-radius:4px;overflow:hidden;padding:2px">
                ${hBot > 0 ? `<div style="height:${Math.max(4, hBot)}%;background:#60a5fa;border-radius:2px"></div>` : ""}
                ${hAi > 0 ? `<div style="height:${Math.max(4, hAi)}%;background:#34d399;border-radius:2px"></div>` : ""}
                ${hHuman > 0 ? `<div style="height:${Math.max(4, hHuman)}%;background:var(--gold-bright);border-radius:2px"></div>` : ""}
              </div>
              <div style="font-size:0.62rem;color:var(--text-dim);font-family:var(--mono)">${label}</div>
            </div>`;
        })
        .join("");
    }

    // Top Viewed Properties
    const topEl = $("an-top-listings");
    if (topEl) {
      topEl.innerHTML =
        (data.top_listings || [])
          .map(
            (l) => `
          <tr>
            <td><strong>${esc(l.name)}</strong><br /><code class="muted" style="font-size:0.68rem">/${esc(l.slug)}</code></td>
            <td class="num"><strong>${l.views}</strong></td>
            <td class="num">${l.om_downloads}</td>
            <td class="num" style="color:#34d399"><strong>${l.leads}</strong></td>
          </tr>`,
          )
          .join("") || `<tr><td colspan="4" class="muted">Visit your public homepage to record live property views.</td></tr>`;
    }

    // Traffic Sources & Referrers
    const srcEl = $("an-sources-list");
    if (srcEl) {
      srcEl.innerHTML =
        (data.traffic_sources || [])
          .map((src) => {
            const pill =
              src.kind === "ai_agent"
                ? `<span class="tag green">AI Agent</span>`
                : src.kind === "search_bot"
                  ? `<span class="tag gold">Search Bot</span>`
                  : `<span class="tag">Human</span>`;
            return `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:0.48rem 0.65rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
                <div style="display:flex;align-items:center;gap:0.45rem;min-width:0">
                  ${pill}
                  <span style="font-size:0.8rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(src.source)}</span>
                </div>
                <strong class="num" style="font-size:0.82rem;color:var(--gold-bright)">${src.hits}</strong>
              </div>`;
          })
          .join("") || `<div class="muted" style="font-size:0.8rem">No traffic sources recorded yet.</div>`;
    }

    // AI Agents & Search Crawlers Feed
    const botsEl = $("an-ai-crawlers");
    if (botsEl) {
      const botRows = (data.ai_crawlers || [])
        .map(
          (b) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.48rem 0.65rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
            <div>
              <strong style="font-size:0.8rem;color:${b.kind === "ai_agent" ? "#34d399" : "var(--gold-bright)"}">${esc(b.bot)}</strong>
              <div class="muted" style="font-size:0.68rem">Last seen: ${esc(String(b.last_seen || "").slice(0, 16).replace("T", " "))} UTC</div>
            </div>
            <span class="tag ${b.kind === "ai_agent" ? "green" : "gold"}">${b.hits} hits</span>
          </div>`,
        )
        .join("");

      const recentRows = (data.recent_events || [])
        .slice(0, 6)
        .map((ev) => {
          const evBadge =
            ev.visitor_kind === "ai_agent"
              ? "green"
              : ev.event_type === "lead_submit"
                ? "gold"
                : "";
          return `<div style="display:flex;justify-content:space-between;gap:0.5rem;font-size:0.74rem;padding:0.32rem 0;border-bottom:1px solid var(--border)">
            <span><span class="tag ${evBadge}" style="font-size:0.64rem;padding:0.08rem 0.38rem">${esc(ev.event_type)}</span> ${esc(ev.listing_name || ev.path)}</span>
            <span class="muted num">${esc(String(ev.created_at || "").slice(11, 16))}</span>
          </div>`;
        })
        .join("");

      botsEl.innerHTML =
        (botRows || `<div class="muted" style="font-size:0.78rem;margin-bottom:0.5rem">Click <code>llms.txt</code> or <code>facts.json</code> below to simulate an AI agent lookup live!</div>`) +
        (recentRows ? `<div style="margin-top:0.65rem"><div class="muted" style="font-size:0.68rem;text-transform:uppercase;letter-spacing:0.12em;margin-bottom:0.3rem">Live Event Stream</div>${recentRows}</div>` : "");
    }

    // SEO & AI-Agent-Native Readiness Scores + Checklist
    const audit = data.seo_ai_audit;
    if (audit) {
      if ($("seo-score-val")) $("seo-score-val").textContent = `${audit.seo_score}/100`;
      if ($("ai-score-val")) $("ai-score-val").textContent = `${audit.ai_score}/100`;
      const checklistEl = $("seo-ai-checklist");
      if (checklistEl) {
        checklistEl.innerHTML = (audit.checks || [])
          .map(
            (ch) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.6rem;padding:0.45rem 0.65rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
            <div style="display:flex;align-items:center;gap:0.5rem">
              <span style="color:${ch.passed ? "#34d399" : "#fb7185"};font-weight:700">${ch.passed ? "&#10003;" : "!"}</span>
              <div>
                <div style="font-size:0.8rem;font-weight:600">${esc(ch.label)}</div>
                <div class="muted" style="font-size:0.72rem">${esc(ch.detail)}</div>
              </div>
            </div>
            <span class="tag ${ch.category === "ai" ? "green" : "gold"}">${ch.category === "ai" ? "AI-Native" : "SEO"}</span>
          </div>`,
          )
          .join("");
      }
    }

    // Machine-Readable AI & SEO Endpoint Links
    const ep = data.machine_endpoints || {};
    const epEl = $("seo-ai-endpoints");
    if (epEl) {
      const items = [
        { label: "llms.txt (AI Manifest)", url: ep.llms_txt },
        { label: "facts.json (FactLot Feed)", url: ep.facts_json },
        { label: "agent.json (Google A2A)", url: ep.agent_card },
        { label: "sitemap.xml (SEO Sitemap)", url: ep.sitemap_xml },
        { label: "robots.txt (AI & Search)", url: ep.robots_txt },
      ].filter((x) => x.url);
      epEl.innerHTML = items
        .map(
          (x) => `<a class="btn btn-secondary btn-sm" href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)} &#8599;</a>`,
        )
        .join("");
    }
  }

  function updateSerpPreview() {
    const title = $("seo-firm-title")?.value?.trim() || $("adm-firm-name")?.value?.trim() || "Bayou Commercial Partners — Houston CRE";
    const desc =
      $("seo-firm-desc")?.value?.trim() ||
      "Institutional Greater Houston commercial real estate brokerage backed by 5-year HCAD public-record provenance.";
    const dom = $("adm-firm-domain")?.value?.trim() || "bayoucommercial.example";
    if ($("serp-preview-url")) $("serp-preview-url").textContent = `https://${dom}`;
    if ($("serp-preview-title")) $("serp-preview-title").textContent = title;
    if ($("serp-preview-desc")) $("serp-preview-desc").textContent = desc;
  }

  async function loadBrokerAnalytics(days = currentDays) {
    currentDays = days;
    try {
      const r = await fetch(`/api/v1/broker/workspace/analytics?days=${encodeURIComponent(days)}`);
      const j = await r.json();
      if (j.ok) renderAnalytics(j);
    } catch {
      // Non-blocking
    }
  }

  async function hydrateSeoForm() {
    try {
      const r = await fetch("/api/v1/broker/workspace");
      const j = await r.json();
      if (!j.ok || !j.firm) return;
      if ($("seo-firm-title")) $("seo-firm-title").value = j.firm.seo_title || `${j.firm.name} — Houston Commercial Real Estate`;
      if ($("seo-firm-desc")) $("seo-firm-desc").value = j.firm.seo_description || "";
      if ($("seo-firm-keywords")) $("seo-firm-keywords").value = j.firm.seo_keywords || "";
      if ($("seo-concierge-enabled")) $("seo-concierge-enabled").checked = j.firm.concierge_enabled !== false;
      if ($("seo-ai-crawlers-allowed")) $("seo-ai-crawlers-allowed").checked = j.firm.ai_crawlers_allowed !== false;
      updateSerpPreview();
    } catch {
      // Non-blocking
    }
  }

  function bindControls() {
    $("btn-refresh-analytics")?.addEventListener("click", () => {
      loadBrokerAnalytics(currentDays);
      toast("✓ Refreshed live visitor & AI-agent analytics");
    });

    document.querySelectorAll("[data-an-days]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const d = Number(btn.dataset.anDays || 30);
        document.querySelectorAll("[data-an-days]").forEach((b) => {
          b.classList.toggle("btn-gold", b === btn);
          b.classList.toggle("btn-secondary", b !== btn);
        });
        loadBrokerAnalytics(d);
      });
    });

    ["seo-firm-title", "seo-firm-desc", "adm-firm-domain"].forEach((id) => {
      $(id)?.addEventListener("input", updateSerpPreview);
    });

    $("admin-seo-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await fetch("/api/v1/broker/workspace/firm", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          seo_title: $("seo-firm-title")?.value?.trim() || "",
          seo_description: $("seo-firm-desc")?.value?.trim() || "",
          seo_keywords: $("seo-firm-keywords")?.value?.trim() || "",
          concierge_enabled: Boolean($("seo-concierge-enabled")?.checked),
          ai_crawlers_allowed: Boolean($("seo-ai-crawlers-allowed")?.checked),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (j.ok) {
        updateSerpPreview();
        await loadBrokerAnalytics(currentDays);
        toast("✓ Saved SEO metadata & AI-Agent settings!");
      } else {
        toast(j.error || "Live demo is read-only — sign in to save SEO settings.");
      }
    });

    // Cloud Storage Agent Headshot Portrait Upload inside Add/Edit Agent Modal
    $("agent-photo-upload")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const st = $("agent-photo-upload-status");
      if (st) st.textContent = `Uploading portrait ${file.name} to Cloud Storage...`;
      try {
        const fd = new FormData();
        fd.append("file", file);
        const r = await fetch("/api/v1/media/upload", { method: "POST", body: fd });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "Upload failed");
        if ($("agent-uploaded-photo-url")) $("agent-uploaded-photo-url").value = j.media.url;
        if (st) st.innerHTML = `<span style="color:#34d399">&#10003; Portrait uploaded: ${esc(j.media.filename)}</span>`;
        toast(`✓ Agent portrait saved to Cloud Storage`);
      } catch (err) {
        if (st) st.innerHTML = `<span style="color:#fb7185">${esc(err.message)}</span>`;
      }
    });

    // Reload analytics when switching orgs or signing in
    window.addEventListener("factlot:workspace-changed", () => {
      hydrateSeoForm();
      loadBrokerAnalytics(currentDays);
    });
  }

  window.FactLotAdminPro = {
    loadAnalytics: loadBrokerAnalytics,
    hydrateSeoForm,
    getLastAnalytics: () => lastAnalytics,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      bindControls();
      hydrateSeoForm();
      loadBrokerAnalytics(30);
    });
  } else {
    bindControls();
    hydrateSeoForm();
    loadBrokerAnalytics(30);
  }
})();
