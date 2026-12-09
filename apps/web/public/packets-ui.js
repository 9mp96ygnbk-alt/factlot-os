/**
 * Unified FactLot Packets Workspace (`view-exchange`) + Houston CRE Broker Transaction & Comparables UI (`view-broker`).
 *
 * Delivers:
 *  1. Packet Composer (all 10 packet types, Houston CRE presets, 6 honest provenance labels,
 *     live @factlot/calc Direct Cap runner, TREC 22 TAC §535.17(c) BPO notice, Draft vs Seal)
 *  2. Sent Packet Threads & Version Diff Inspector (Approve, Mint Zero-Account Link, Seal v(n+1) Update,
 *     Answer Fact Questions, Recall with Audited Reason)
 *  3. Cross-Firm Packet Inbox + Verified Email Packet Claiming
 *  4. Houston CRE Broker Comparables Vault (Texas non-disclosure honest labels) &
 *     TXR-1801 Feasibility / TREC Intermediary / Title GF# / Houston Diligence / 1031 Closing Tracker
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (v) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function toast(msg) {
    const t = $("toast-banner");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(window.__flToastTimer);
    window.__flToastTimer = setTimeout(() => t.classList.remove("show"), 4500);
  }

  const PACKET_PRESETS = {
    listing_pitch: {
      packet_type: "listing_pitch",
      title: "Portway Logistics Center — Bldg A · Exclusive Disposition Pitch & $23.04M BPO",
      subject_id: "fl:parcel:us-tx-48201-1286270010001",
      parcel_record_id: "par_BDHND3J3CFSFE",
      note: "Prepared for ownership review. Separates certified HCAD 2026 roll values from broker-reported Houston North Beltway comps and direct-capitalization math.",
      noi: "1440000",
      cap_rate: "0.0625",
      facts: [
        {
          label: "HCAD 2026 Appraised Roll Value",
          value: "20222072",
          unit: "USD",
          honest_label: "public_record",
          source_citation: "HCAD 2026 Certified Commercial Roll · APN 1286270010001 (par_BDHND3J3CFSFE)",
        },
        {
          label: "Tilt-Wall Industrial Building Area (2023 Build · 32' Clear)",
          value: "162288",
          unit: "sf",
          honest_label: "public_record",
          source_citation: "HCAD Commercial Improvement Card · 500 N Sam Houston Pkwy W",
        },
        {
          label: "Stabilized Net Cash Flow After $32,000 Annual Reserve",
          value: "1440000",
          unit: "USD",
          honest_label: "reported",
          source_citation: "Owner T-12 Operating Statement + Suite 200 Lease-Up Schedule",
        },
        {
          label: "Selected Market Cap Rate (Broker Opinion — 6.25%)",
          value: "6.25%",
          unit: "",
          honest_label: "inferred",
          source_citation: "Broker reconciliation of Q3 2026 North Beltway industrial comps (6.15%–6.35%)",
        },
      ],
    },
    offering_package: {
      packet_type: "offering_package",
      title: "Portway Logistics Center — Confidential Acquisition Offering Packet",
      subject_id: "fl:parcel:us-tx-48201-1286270010001",
      parcel_record_id: "par_BDHND3J3CFSFE",
      note: "Confidential Offering Packet gated by mandatory NDA acceptance. Prospective buyers submit version-pinned LOIs directly from the unlocked packet.",
      noi: "1440000",
      cap_rate: "0.0625",
      facts: [
        {
          label: "HCAD 2026 Appraised Roll Value",
          value: "20222072",
          unit: "USD",
          honest_label: "public_record",
          source_citation: "HCAD 2026 Certified Commercial Roll · APN 1286270010001",
        },
        {
          label: "Suite 100 In-Place Leased Area (Sabine River Industrial Supply)",
          value: "68400",
          unit: "sf",
          honest_label: "checked_by_person",
          source_citation: "Executed Industrial Net Lease §§1.1–1.3 & Tenant Estoppel v2",
        },
        {
          label: "Asking Price (Fee Simple Disposition)",
          value: "23040000",
          unit: "USD",
          honest_label: "reported",
          source_citation: "Exclusive Seller Listing Agreement (Texas non-disclosure)",
        },
      ],
    },
    estoppel: {
      packet_type: "estoppel",
      title: "Suite 100 Tenant Lease Estoppel — Sabine River Industrial Supply, Inc.",
      subject_id: "fl:lease:us-tx-portway-suite-100",
      parcel_record_id: "par_BDHND3J3CFSFE",
      note: "Scoped strictly to Suite 100 (zero co-tenant rent figures included).",
      noi: "",
      cap_rate: "",
      facts: [
        {
          label: "Tenant Entity & Leased Suite",
          value: "Sabine River Industrial Supply, Inc. — Suite 100 (68,400 Rentable SF)",
          unit: "",
          honest_label: "checked_by_person",
          source_citation: "Industrial Net Lease Agreement dated 2022-05-18, §1.1",
        },
        {
          label: "Monthly Base Rent & Expiration Date",
          value: "$54,150.00 / mo ($9.50/SF/yr NNN) through 2031-06-30",
          unit: "",
          honest_label: "checked_by_person",
          source_citation: "First Amendment to Lease §3 (2024-09-01)",
        },
        {
          label: "Cash Security Deposit Held by Landlord",
          value: "62500",
          unit: "USD",
          honest_label: "checked_by_person",
          source_citation: "First Amendment §4 Deposit Receipt",
        },
      ],
    },
    owner_review_tax: {
      packet_type: "owner_review_tax",
      title: "1510 W Loop S — 2026 §42.26 Judicial Tax Appeal & 2027 Roll Review",
      subject_id: "fl:parcel:us-tx-48201-1360760010004",
      parcel_record_id: "par_FJ8GKHHG6WZ2G",
      note: "Prepared for Ch. 42 §42.26(a)(3) pretrial settlement authority & 2027 ARB protest baseline.",
      noi: "",
      cap_rate: "",
      facts: [
        {
          label: "HCAD 2026 Certified Appraised Value",
          value: "19995281",
          unit: "USD",
          honest_label: "public_record",
          source_citation: "HCAD 2026 Certified Commercial Roll · APN 1360760010004 (par_FJ8GKHHG6WZ2G)",
        },
        {
          label: "Tex. Tax Code §42.26(a)(3) Median Adjusted Comparable Benchmark",
          value: "14699796",
          unit: "USD",
          honest_label: "calculated",
          source_citation: "Deterministic @factlot/calc txUnequalAppraisal across 5 real Harris County office peers",
        },
      ],
    },
  };

  let composerFacts = JSON.parse(JSON.stringify(PACKET_PRESETS.listing_pitch.facts));
  let activeThreadDetail = null;
  let cachedBrokerDeals = [];

  function renderComposerFacts() {
    const mount = $("pkt-composer-facts-rows");
    if (!mount) return;
    mount.innerHTML = composerFacts
      .map(
        (f, i) => `
      <div style="display:grid;grid-template-columns:1.5fr 1.1fr 0.7fr 1.1fr 1.5fr auto;gap:0.45rem;align-items:center;margin-bottom:0.45rem">
        <input data-cf-idx="${i}" data-cf-key="label" value="${esc(f.label)}" placeholder="Fact label (required)" />
        <input data-cf-idx="${i}" data-cf-key="value" value="${esc(f.value)}" placeholder="Explicit value (no defaults)" />
        <input data-cf-idx="${i}" data-cf-key="unit" value="${esc(f.unit || "")}" placeholder="USD / sf" />
        <select data-cf-idx="${i}" data-cf-key="honest_label">
          <option value="public_record" ${f.honest_label === "public_record" ? "selected" : ""}>Public record</option>
          <option value="checked_by_person" ${f.honest_label === "checked_by_person" ? "selected" : ""}>Checked by a person</option>
          <option value="calculated" ${f.honest_label === "calculated" ? "selected" : ""}>Calculated</option>
          <option value="extracted" ${f.honest_label === "extracted" ? "selected" : ""}>Extracted</option>
          <option value="reported" ${f.honest_label === "reported" ? "selected" : ""}>Reported</option>
          <option value="inferred" ${f.honest_label === "inferred" ? "selected" : ""}>Inferred</option>
        </select>
        <input data-cf-idx="${i}" data-cf-key="source_citation" value="${esc(f.source_citation)}" placeholder="Source document / roll citation *" />
        <button type="button" class="btn btn-secondary btn-sm" data-cf-del="${i}" title="Remove row">&times;</button>
      </div>`,
      )
      .join("");

    mount.querySelectorAll("[data-cf-idx]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.getAttribute("data-cf-idx"));
        const key = inp.getAttribute("data-cf-key");
        if (composerFacts[idx] && key) composerFacts[idx][key] = inp.value;
      });
    });
    mount.querySelectorAll("[data-cf-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-cf-del"));
        if (composerFacts.length <= 1) return;
        composerFacts.splice(idx, 1);
        renderComposerFacts();
      });
    });
  }

  function applyComposerPreset(key) {
    const p = PACKET_PRESETS[key];
    if (!p) return;
    if ($("pkt-c-type")) $("pkt-c-type").value = p.packet_type;
    if ($("pkt-c-title")) $("pkt-c-title").value = p.title;
    if ($("pkt-c-subject")) $("pkt-c-subject").value = p.subject_id;
    if ($("pkt-c-parcel")) $("pkt-c-parcel").value = p.parcel_record_id || "";
    if ($("pkt-c-note")) $("pkt-c-note").value = p.note || "";
    if ($("pkt-c-noi")) $("pkt-c-noi").value = p.noi || "";
    if ($("pkt-c-cap")) $("pkt-c-cap").value = p.cap_rate || "";
    composerFacts = JSON.parse(JSON.stringify(p.facts));
    renderComposerFacts();
    syncBpoNoticeBanner();
  }

  function syncBpoNoticeBanner() {
    const typeEl = $("pkt-c-type");
    const banner = $("pkt-c-trec-bpo-banner");
    if (!typeEl || !banner) return;
    banner.style.display = typeEl.value === "listing_pitch" ? "block" : "none";
  }

  async function refreshPacketsWorkspace() {
    const mount = $("packets-workspace-mount");
    if (!mount) return;
    try {
      const [sentRes, inboxRes] = await Promise.all([
        fetch("/api/v1/packets"),
        fetch("/api/v1/packets/inbox"),
      ]);
      const sentJson = sentRes.ok ? await sentRes.json() : { packets: [] };
      const inboxJson = inboxRes.ok ? await inboxRes.json() : { inbox: [] };

      const packets = sentJson.packets || [];
      const inbox = inboxJson.inbox || [];

      if ($("ex-packages")) $("ex-packages").textContent = String(packets.length);
      if ($("kpi-reliances")) $("kpi-reliances").textContent = String(inbox.length);

      const sentTbody = $("pkt-sent-tbody");
      if (sentTbody) {
        sentTbody.innerHTML = packets.length
          ? packets
              .map(
                (p) => `
              <tr>
                <td>
                  <div style="font-weight:600">${esc(p.title)}</div>
                  <div class="muted" style="font-size:0.74rem">${esc(p.packet_type)} &middot; <code>${esc(p.subject_id)}</code></div>
                </td>
                <td class="num"><span class="tag gold">v${Number(p.current_version || 0)}</span></td>
                <td><span class="tag ${p.status === "recalled" || p.status === "disputed" ? "warn" : "green"}">${esc(p.status)}</span></td>
                <td class="mono" style="font-size:0.72rem">${p.merkle_root ? esc(String(p.merkle_root).slice(0, 14) + "…") : "draft"}</td>
                <td>
                  <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
                    <button class="btn btn-secondary btn-sm" data-open-thread="${esc(p.id)}">Inspect Thread</button>
                    ${
                      p.demo_share_url
                        ? `<a class="btn btn-gold btn-sm" href="${esc(p.demo_share_url)}" target="_blank">Open Sealed Link &#8599;</a>`
                        : ""
                    }
                  </div>
                </td>
              </tr>`,
              )
              .join("")
          : `<tr><td colspan="5" class="muted">No packets yet — compose and seal your first FactLot Packet above.</td></tr>`;

        sentTbody.querySelectorAll("[data-open-thread]").forEach((btn) => {
          btn.addEventListener("click", () => loadThreadDetail(btn.getAttribute("data-open-thread")));
        });
      }

      const inboxTbody = $("pkt-inbox-tbody");
      if (inboxTbody) {
        inboxTbody.innerHTML = inbox.length
          ? inbox
              .map(
                (item) => `
              <tr>
                <td>
                  <div style="font-weight:600">${esc(item.title)}</div>
                  <div class="muted" style="font-size:0.74rem">From <strong>${esc(item.sender_org_name)}</strong> &middot; ${esc(item.packet_type)}</div>
                </td>
                <td class="num"><span class="tag gold">v${Number(item.current_version || 1)}</span></td>
                <td>
                  <span class="tag ${item.reliance_superseded ? "warn" : "green"}">${esc(item.recipient_status || item.packet_status)}</span>
                  ${item.reliance_superseded ? `<div style="color:#fbbf24;font-size:0.7rem">Reliance superseded</div>` : ""}
                </td>
                <td class="mono" style="font-size:0.72rem">${item.merkle_root ? esc(String(item.merkle_root).slice(0, 14) + "…") : "—"}</td>
                <td>
                  ${
                    item.demo_open_url
                      ? `<a class="btn btn-gold btn-sm" href="${esc(item.demo_open_url)}" target="_blank">Open &amp; Verify &#8599;</a>`
                      : `<span class="muted" style="font-size:0.74rem">Claimed in workspace</span>`
                  }
                </td>
              </tr>`,
              )
              .join("")
          : `<tr><td colspan="5" class="muted">No received packets in your firm inbox yet. Click "Claim Verified Email Packets" to pull packets sent to your email.</td></tr>`;
      }
    } catch {
      // ignore transient network errors
    }
  }

  async function loadThreadDetail(packetId) {
    const drawer = $("pkt-thread-drawer");
    if (!drawer || !packetId) return;
    drawer.style.display = "block";
    drawer.innerHTML = `<div class="muted">Loading packet thread ${esc(packetId)}...</div>`;
    const res = await fetch(`/api/v1/packets/${encodeURIComponent(packetId)}`);
    const j = await res.json();
    if (!res.ok || !j.ok) {
      drawer.innerHTML = `<div style="color:#fb7185">${esc(j.error || "Unable to load packet thread")}</div>`;
      return;
    }
    activeThreadDetail = j;
    const p = j.packet;
    const vers = j.versions || [];
    const latest = vers[vers.length - 1];
    const rcps = j.recipients || [];
    const evts = j.events || [];

    drawer.innerHTML = `
      <div class="card-head">
        <div>
          <div class="page-kicker">Packet Thread &amp; Version Diff Timeline &middot; <code>${esc(p.id)}</code></div>
          <h2 style="margin-top:0.2rem">${esc(p.title)} <span class="tag gold">v${esc(p.current_version)}</span> <span class="tag green">${esc(p.status)}</span></h2>
          <div class="muted">Subject: <code>${esc(p.subject_id)}</code> ${latest ? `&middot; Merkle Root: <code>${esc(latest.merkle_root.slice(0, 22))}…</code>` : ""}</div>
        </div>
        <div style="display:flex;gap:0.45rem;flex-wrap:wrap">
          ${p.requires_approval ? `<button class="btn btn-emerald btn-sm" id="btn-pkt-approve">Approve for Release</button>` : ""}
          ${!j.is_demo_showcase && p.status !== "recalled" ? `<button class="btn btn-secondary btn-sm" id="btn-pkt-recall">Recall Packet</button>` : ""}
          <button type="button" class="btn btn-secondary btn-sm" id="btn-pkt-close-drawer">Close</button>
        </div>
      </div>

      ${
        latest && latest.change_summary_json
          ? `<div class="notice" style="margin-bottom:0.85rem;border-color:rgba(201,168,106,0.5)">
               <strong>Latest Revision Diff:</strong> ${esc(latest.change_summary_json.summary_text)}
             </div>`
          : ""
      }

      <div class="grid-2-eq" style="margin-top:0.75rem">
        <!-- Mint Zero-Account Recipient Link -->
        <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:0.9rem">
          <h3 style="margin:0 0 0.35rem;font-size:0.92rem">Send Zero-Account Recipient Link</h3>
          <div class="muted" style="font-size:0.76rem;margin-bottom:0.6rem">
            Mints a 256-bit per-recipient token (stored only as SHA-256 hash). ${p.packet_type === "offering_package" ? "Offering Packets enforce mandatory NDA acceptance automatically." : ""}
          </div>
          <form id="pkt-send-form" class="form-stack" style="margin:0">
            <div class="form-row-2">
              <div class="field"><label>Recipient Name *</label><input name="recipient_name" placeholder="e.g. David Chen" required /></div>
              <div class="field"><label>Recipient Email *</label><input name="recipient_email" type="email" placeholder="dchen@lender.example" required /></div>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label>Stakeholder Role</label>
                <select name="recipient_role">
                  <option value="owner">Owner</option>
                  <option value="investor">Investor / Buyer</option>
                  <option value="tenant">Tenant</option>
                  <option value="lender">Lender</option>
                  <option value="attorney">Attorney</option>
                  <option value="tax_consultant">Tax Consultant</option>
                  <option value="pm">Property Manager</option>
                </select>
              </div>
              <div class="field"><label>Firm</label><input name="recipient_firm" placeholder="Recipient Firm" /></div>
            </div>
            <button type="submit" class="btn btn-gold btn-sm">Mint &amp; Copy Zero-Account Link</button>
          </form>
          <div id="pkt-send-out" style="margin-top:0.55rem;font-size:0.78rem"></div>

          <div style="margin-top:0.75rem">
            <div style="font-size:0.74rem;color:var(--text-dim);font-weight:600;margin-bottom:0.35rem">Recipients (${rcps.length})</div>
            ${
              rcps
                .map(
                  (r) => `<div style="font-size:0.76rem;padding:0.35rem 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between">
                    <span><strong>${esc(r.recipient_name)}</strong> (${esc(r.recipient_role)})</span>
                    <span class="tag ${r.status === "disputed" ? "warn" : "green"}">${esc(r.status)}${r.confirmed_version ? ` v${r.confirmed_version}` : ""}${r.relied_version ? ` relied v${r.relied_version}` : ""}</span>
                  </div>`,
                )
                .join("") || `<div class="muted" style="font-size:0.75rem">No recipients minted yet.</div>`
            }
          </div>
        </div>

        <!-- Seal v(N+1) Revision Update (Never Mutates Prior Version) -->
        <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:0.9rem">
          <h3 style="margin:0 0 0.35rem;font-size:0.92rem">Seal Revision v${Number(p.current_version) + 1} (Immutable Diff)</h3>
          <div class="muted" style="font-size:0.76rem;margin-bottom:0.6rem">
            Prior sealed versions are permanently locked and verifiable forever. Edit any fact JSON below to seal v${Number(p.current_version) + 1} with an automatic revision diff banner.
          </div>
          <textarea id="pkt-next-facts-json" rows="6" style="width:100%;font-family:var(--mono);font-size:0.72rem;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:0.5rem">${esc(
            JSON.stringify(
              (latest?.fact_labels_json || []).map((f) => ({
                label: f.label,
                value: f.value,
                unit: f.unit || undefined,
                honest_label: f.honest_label,
                source_citation: f.source_citation,
              })),
              null,
              2,
            ),
          )}</textarea>
          <input id="pkt-next-note" placeholder="Revision note explaining what changed in v${Number(p.current_version) + 1}" style="width:100%;margin-top:0.45rem" />
          <button type="button" class="btn btn-emerald btn-sm" id="btn-pkt-seal-next" style="margin-top:0.5rem">Seal Immutable v${Number(p.current_version) + 1}</button>
        </div>
      </div>

      <!-- Append-Only Event Log & Q&A -->
      <div style="margin-top:0.85rem">
        <div style="font-size:0.78rem;font-weight:600;margin-bottom:0.4rem">Append-Only Packet Audit Log (${evts.length} events)</div>
        <div style="max-height:210px;overflow-y:auto;display:grid;gap:0.35rem">
          ${evts
            .map(
              (e) => `<div style="padding:0.45rem 0.65rem;border-radius:8px;background:var(--surface-2);border:1px solid var(--border);font-size:0.76rem;display:flex;justify-content:space-between;gap:0.5rem;flex-wrap:wrap">
                <div>
                  <code style="color:var(--gold-bright)">${esc(e.event_kind)}</code>
                  ${e.version ? `<span class="muted">(v${esc(e.version)})</span>` : ""}
                  &middot; <strong>${esc(e.actor_name)}</strong>
                  ${e.detail_json?.question ? `<span style="color:#fbbf24"> — Q: "${esc(e.detail_json.question)}"</span> <button class="btn btn-secondary btn-sm" data-ans-rcp="${esc(e.recipient_id || "")}" data-ans-fi="${esc(e.fact_index ?? "")}">Reply</button>` : ""}
                  ${e.detail_json?.reason ? `<span style="color:#fb7185"> — "${esc(e.detail_json.reason)}"</span>` : ""}
                  ${e.detail_json?.change_summary ? `<span class="muted"> — ${esc(e.detail_json.change_summary)}</span>` : ""}
                </div>
                <span class="muted mono">${esc(new Date(e.created_at).toLocaleString())}</span>
              </div>`,
            )
            .join("")}
        </div>
      </div>
    `;

    const closeDrawerBtn = $("btn-pkt-close-drawer");
    if (closeDrawerBtn) {
      closeDrawerBtn.addEventListener("click", () => {
        drawer.style.display = "none";
      });
    }

    const approveBtn = $("btn-pkt-approve");
    if (approveBtn) {
      approveBtn.addEventListener("click", async () => {
        const r = await fetch(`/api/v1/packets/${encodeURIComponent(p.id)}/approve`, { method: "POST" });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Approval failed");
        toast(`Approved Packet ${p.id} for release.`);
        await loadThreadDetail(p.id);
        await refreshPacketsWorkspace();
      });
    }

    const recallBtn = $("btn-pkt-recall");
    if (recallBtn) {
      recallBtn.addEventListener("click", async () => {
        const reason = window.prompt("Enter mandatory recall reason (logged permanently in audit trail):");
        if (!reason) return;
        const r = await fetch(`/api/v1/packets/${encodeURIComponent(p.id)}/recall`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason }),
        });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Recall failed");
        toast(`Recalled Packet ${p.id}.`);
        await loadThreadDetail(p.id);
        await refreshPacketsWorkspace();
      });
    }

    const sendForm = $("pkt-send-form");
    if (sendForm) {
      sendForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(sendForm);
        const r = await fetch(`/api/v1/packets/${encodeURIComponent(p.id)}/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recipients: [Object.fromEntries(fd.entries())] }),
        });
        const out = await r.json();
        const slot = $("pkt-send-out");
        if (!r.ok || !out.ok) {
          if (slot) slot.innerHTML = `<span style="color:#fb7185">${esc(out.error || "Send failed")}</span>`;
          return;
        }
        const link = out.recipients?.[0]?.share_url || "";
        if (slot) {
          slot.innerHTML = `<div style="color:#34d399">Link minted: <a href="${esc(link)}" target="_blank" style="color:#fff;text-decoration:underline">${esc(link)}</a></div>`;
        }
        navigator.clipboard?.writeText(link).catch(() => {});
        toast("Zero-account recipient link minted & copied!");
        await refreshPacketsWorkspace();
      });
    }

    const sealNextBtn = $("btn-pkt-seal-next");
    if (sealNextBtn) {
      sealNextBtn.addEventListener("click", async () => {
        let parsedFacts;
        try {
          parsedFacts = JSON.parse($("pkt-next-facts-json").value);
        } catch {
          return toast("Invalid JSON in revision facts.");
        }
        const note = $("pkt-next-note").value.trim();
        const r = await fetch(`/api/v1/packets/${encodeURIComponent(p.id)}/seal`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ facts: parsedFacts, note }),
        });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Could not seal revision");
        toast(`Sealed immutable v${out.version.version}!`);
        await loadThreadDetail(p.id);
        await refreshPacketsWorkspace();
      });
    }

    drawer.querySelectorAll("[data-ans-rcp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const answer = window.prompt("Enter reply to recipient's fact question:");
        if (!answer) return;
        const rcpId = btn.getAttribute("data-ans-rcp") || undefined;
        const fiRaw = btn.getAttribute("data-ans-fi");
        const r = await fetch(`/api/v1/packets/${encodeURIComponent(p.id)}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipient_id: rcpId,
            fact_index: fiRaw !== "" ? Number(fiRaw) : undefined,
            answer,
          }),
        });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Reply failed");
        toast("Posted answer to recipient thread.");
        await loadThreadDetail(p.id);
      });
    });
  }

  // =========================================================================
  // HOUSTON CRE BROKER COMPARABLES VAULT & CLOSING / DILIGENCE TRACKER
  // =========================================================================
  async function refreshHoustonBrokerWorkflows() {
    const compBody = $("hou-comps-tbody");
    const dealSel = $("hou-closing-deal-select");
    if (!compBody && !dealSel) return;

    try {
      const [compRes, wsRes] = await Promise.all([
        fetch("/api/v1/broker/workspace/comparables"),
        fetch("/api/v1/broker/workspace"),
      ]);
      if (compRes.ok && compBody) {
        const cj = await compRes.json();
        const list = cj.comparables || [];
        compBody.innerHTML = list.length
          ? list
              .map(
                (c) => `
              <tr>
                <td>
                  <div style="font-weight:600">${esc(c.property_name)}</div>
                  <div class="muted" style="font-size:0.73rem">${esc(c.submarket)} &middot; ${esc(c.asset_class)} ${c.area_sf ? `&middot; ${Number(c.area_sf).toLocaleString()} SF (${esc(c.area_basis || "gross")})` : ""}</div>
                </td>
                <td><span class="tag ${c.comp_kind === "sale" ? "gold" : "green"}">${esc(c.comp_kind.toUpperCase())}</span></td>
                <td class="num mono">
                  ${
                    c.comp_kind === "sale"
                      ? c.sale_price_dollars
                        ? `$${Number(c.sale_price_dollars).toLocaleString()}${c.price_psf_dollars ? ` ($${c.price_psf_dollars}/SF)` : ""}${c.cap_rate_pct ? ` · ${c.cap_rate_pct}%` : ""}`
                        : "—"
                      : c.annual_rent_psf_dollars
                        ? `$${Number(c.annual_rent_psf_dollars).toFixed(2)}/SF/yr ${esc(String(c.rent_basis || "NNN").replace(/^\$?\/?SF\/yr\s*/i, "") || "NNN")}`
                        : "—"
                  }
                </td>
                <td><span class="tag warn">${esc(c.provenance_label === "checked_by_person" ? "Checked by a person" : c.provenance_label === "extracted" ? "Extracted" : "Reported")}</span></td>
                <td class="muted" style="font-size:0.74rem">${esc(c.source_citation)}</td>
              </tr>`,
              )
              .join("")
          : `<tr><td colspan="5" class="muted">No reported comparables logged yet.</td></tr>`;
      }

      if (wsRes.ok && dealSel) {
        const wj = await wsRes.json();
        cachedBrokerDeals = wj.deals || [];
        const prev = dealSel.value;
        dealSel.innerHTML = cachedBrokerDeals
          .map((d) => `<option value="${esc(d.id)}">${esc(d.title)} (${esc(d.stage)})</option>`)
          .join("");
        if (prev && cachedBrokerDeals.some((d) => d.id === prev)) dealSel.value = prev;
        populateClosingFormFromSelectedDeal();
      }
    } catch {
      // ignore
    }
  }

  function populateClosingFormFromSelectedDeal() {
    const dealSel = $("hou-closing-deal-select");
    const form = $("hou-closing-form");
    if (!dealSel || !form) return;
    const d = cachedBrokerDeals.find((x) => x.id === dealSel.value);
    if (!d) return;
    form.elements.stage.value = d.stage || "prospecting";
    form.elements.rep_signed.checked = Boolean(d.representation_agreement?.signed);
    form.elements.intermediary_active.checked = Boolean(d.intermediary?.active);
    form.elements.coop_firm.value = d.cooperating_broker?.firm_name || d.cooperating_broker?.firm || "";
    form.elements.coop_license.value = d.cooperating_broker?.trec_license || "";
    form.elements.effective_on.value = d.contract_dates?.effective_on || "";
    form.elements.feasibility_days.value = d.contract_dates?.feasibility_days ?? "";
    form.elements.closing_on.value = d.contract_dates?.target_close_on || d.contract_dates?.closing_on || "";
    form.elements.title_company.value = d.escrow_party?.title_company || "";
    form.elements.gf_number.value = d.escrow_party?.gf_number || "";
    form.elements.deed_restrictions.value =
      d.houston_diligence?.deed_restrictions_status ||
      (d.houston_diligence?.deed_restrictions_checked ? "cleared" : "pending");
    form.elements.flood_zone.value = d.houston_diligence?.fema_flood_zone || d.houston_diligence?.flood_zone_checked || "";
    form.elements.mud_pid.value =
      d.houston_diligence?.mud_pid_district ||
      (d.houston_diligence?.mud_pid_tirz_disclosed ? "Disclosed" : "");
    form.elements.relinquished_close.value = d.exchange_1031?.relinquished_close_on || "";

    const summary = $("hou-closing-computed-summary");
    if (summary) {
      const bits = [];
      if (d.contract_dates?.feasibility_ends_on) bits.push(`TXR-1801 Feasibility Ends: <strong>${esc(d.contract_dates.feasibility_ends_on)}</strong>`);
      if (d.exchange_1031?.identification_45_day_due_on) {
        bits.push(`1031 45-Day ID: <strong>${esc(d.exchange_1031.identification_45_day_due_on)}</strong> &middot; 180-Day Close: <strong>${esc(d.exchange_1031.completion_180_day_due_on)}</strong>`);
      }
      const ch62Due = d.commission_schedule?.ch62_lien_notice_due_on || d.commission_schedule?.ch62_lien_notice_deadline_on;
      if (ch62Due) {
        bits.push(`TX Ch. 62 Broker Lien Window: <strong>${esc(ch62Due)}</strong>`);
      }
      summary.innerHTML = bits.length ? bits.join(" &nbsp;|&nbsp; ") : "Save contract dates or 1031 relinquished close date to compute statutory TXR-1801 &amp; IRC §1031 deadlines.";
    }
  }

  function initPacketsAndHoustonUi() {
    // 1. Wire Packet Composer presets & form
    document.querySelectorAll("[data-pkt-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyComposerPreset(btn.getAttribute("data-pkt-preset")));
    });
    if ($("pkt-c-type")) {
      $("pkt-c-type").addEventListener("change", syncBpoNoticeBanner);
      syncBpoNoticeBanner();
    }
    if ($("btn-pkt-add-fact")) {
      $("btn-pkt-add-fact").addEventListener("click", () => {
        composerFacts.push({
          label: "",
          value: "",
          unit: "",
          honest_label: "reported",
          source_citation: "",
        });
        renderComposerFacts();
      });
    }
    renderComposerFacts();

    const compForm = $("pkt-composer-form");
    if (compForm) {
      compForm.querySelectorAll("[data-seal-mode]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const sealNow = btn.getAttribute("data-seal-mode") === "seal";
          const msg = $("pkt-composer-msg");
          if (msg) msg.textContent = sealNow ? "Validating provenance & sealing Ed25519 FactLot Packet..." : "Saving draft packet...";

          const noi = Number($("pkt-c-noi")?.value || 0);
          const cap = Number($("pkt-c-cap")?.value || 0);
          const calcInput =
            noi > 0 && cap > 0 && cap < 1
              ? { inputs_honest_label: "reported", direct_cap: { noi, cap_rate: cap } }
              : undefined;

          const cleanFacts = composerFacts.map((f) => {
            const numVal = Number(String(f.value).replace(/,/g, ""));
            const useNum =
              String(f.value).trim() !== "" &&
              /^-?\d+(\.\d+)?$/.test(String(f.value).replace(/,/g, "")) &&
              Number.isFinite(numVal);
            return {
              label: f.label,
              value: useNum ? numVal : f.value,
              ...(f.unit ? { unit: f.unit } : {}),
              honest_label: f.honest_label,
              source_citation: f.source_citation,
            };
          });

          const body = {
            packet_type: $("pkt-c-type").value,
            title: $("pkt-c-title").value,
            subject_id: $("pkt-c-subject").value,
            parcel_record_id: $("pkt-c-parcel").value || undefined,
            note: $("pkt-c-note").value,
            facts: cleanFacts,
            calc_input: calcInput,
            seal_now: sealNow,
          };

          const r = await fetch("/api/v1/packets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          const out = await r.json();
          if (!r.ok || !out.ok) {
            if (msg) msg.innerHTML = `<span style="color:#fb7185">${esc(out.error || "Packet creation failed")}</span>`;
            return;
          }
          if (msg) {
            msg.innerHTML = `<span style="color:#34d399">✓ ${sealNow ? `Sealed Packet ${esc(out.packet.id)} (Merkle Root ${esc(out.version?.merkle_root?.slice(0, 16) || "")}…)` : `Saved Draft ${esc(out.packet.id)}`}</span>`;
          }
          await refreshPacketsWorkspace();
          await loadThreadDetail(out.packet.id);
        });
      });
    }

    if ($("btn-pkt-claim-inbox")) {
      $("btn-pkt-claim-inbox").addEventListener("click", async () => {
        const r = await fetch("/api/v1/packets/inbox/claim", { method: "POST" });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Sign in to claim packets.");
        toast(`Claimed ${out.claimed_count} packet(s) addressed to ${out.email}.`);
        await refreshPacketsWorkspace();
      });
    }

    if ($("btn-ex-stats")) {
      $("btn-ex-stats").addEventListener("click", refreshPacketsWorkspace);
    }

    // 2. Wire Houston Comparables form
    const addCompForm = $("hou-add-comp-form");
    if (addCompForm) {
      addCompForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(addCompForm);
        const payload = {
          comp_kind: fd.get("comp_kind"),
          property_name: fd.get("property_name"),
          address: fd.get("address"),
          submarket: fd.get("submarket"),
          asset_class: fd.get("asset_class"),
          area_sf: fd.get("area_sf") ? Number(fd.get("area_sf")) : undefined,
          sale_price_dollars: fd.get("sale_price_dollars") ? Number(fd.get("sale_price_dollars")) : undefined,
          cap_rate_pct: fd.get("cap_rate_pct") ? Number(fd.get("cap_rate_pct")) : undefined,
          annual_rent_psf_dollars: fd.get("annual_rent_psf_dollars") ? Number(fd.get("annual_rent_psf_dollars")) : undefined,
          provenance_label: fd.get("provenance_label"),
          source_citation: fd.get("source_citation"),
        };
        const r = await fetch("/api/v1/broker/workspace/comparables", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Could not log comparable");
        toast(`Logged ${out.comparable.property_name} into Houston Comparables Vault.`);
        addCompForm.reset();
        await refreshHoustonBrokerWorkflows();
      });
    }

    // 3. Wire Houston Deal Closing & Diligence form
    const dealSel = $("hou-closing-deal-select");
    if (dealSel) dealSel.addEventListener("change", populateClosingFormFromSelectedDeal);

    const closingForm = $("hou-closing-form");
    if (closingForm) {
      closingForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const dealId = dealSel?.value;
        if (!dealId) return;
        const fd = new FormData(closingForm);
        const body = {
          stage: fd.get("stage"),
          representation_agreement: { signed: fd.get("rep_signed") === "on" },
          intermediary: { active: fd.get("intermediary_active") === "on" },
          cooperating_broker: fd.get("coop_firm")
            ? { firm_name: String(fd.get("coop_firm")), trec_license: String(fd.get("coop_license") || "") }
            : undefined,
          contract_dates: {
            ...(fd.get("effective_on") ? { effective_on: String(fd.get("effective_on")) } : {}),
            ...(fd.get("feasibility_days") !== "" ? { feasibility_days: Number(fd.get("feasibility_days")) } : {}),
            ...(fd.get("closing_on") ? { target_close_on: String(fd.get("closing_on")) } : {}),
          },
          escrow_party: {
            ...(fd.get("title_company") ? { title_company: String(fd.get("title_company")) } : {}),
            ...(fd.get("gf_number") ? { gf_number: String(fd.get("gf_number")) } : {}),
          },
          houston_diligence: {
            deed_restrictions_checked: String(fd.get("deed_restrictions") || "pending") !== "pending",
            deed_restrictions_status: String(fd.get("deed_restrictions") || "pending"),
            fema_flood_zone: String(fd.get("flood_zone") || "") || null,
            mud_pid_tirz_disclosed: Boolean(String(fd.get("mud_pid") || "").trim()),
            mud_pid_district: String(fd.get("mud_pid") || ""),
          },
          ...(fd.get("relinquished_close")
            ? { exchange_1031_relinquished_close_on: String(fd.get("relinquished_close")) }
            : {}),
        };
        const r = await fetch(`/api/v1/broker/workspace/deals/${encodeURIComponent(dealId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const out = await r.json();
        if (!r.ok || !out.ok) return toast(out.error || "Could not save Houston closing terms");
        toast(`Updated closing & TXR-1801 diligence tracker for "${out.deal.title}".`);
        await refreshHoustonBrokerWorkflows();
      });
    }

    refreshPacketsWorkspace();
    refreshHoustonBrokerWorkflows();
    window.addEventListener("factlot:workspace-changed", () => {
      refreshPacketsWorkspace();
      refreshHoustonBrokerWorkflows();
    });
  }

  function openComposerWithParcel(p, opts = {}) {
    if (!p || !p.record_id) return;
    const pktType = opts.packet_type || "listing_pitch";
    const countyFips = p.county_fips || "48201";
    const addr = p.address || p.apn || p.record_id;
    const city = p.city ? `, ${p.city}, TX` : ", TX";
    const bldgSf = Number(p.building_area_sf || 0);
    const rollVal = Number(p.latest_value || 0);
    const taxYr = p.latest_tax_year || 2026;
    const estNoi = opts.noi_dollars || (rollVal > 0 ? Math.round(rollVal * 0.068) : "");
    const capRate = opts.cap_rate || "0.0650";

    if ($("pkt-c-type")) $("pkt-c-type").value = pktType;
    if ($("pkt-c-title")) {
      $("pkt-c-title").value =
        pktType === "offering_package"
          ? `${addr} — Confidential Commercial Offering Packet`
          : `${addr} — Exclusive Listing Pitch & BPO (${p.record_id})`;
    }
    if ($("pkt-c-subject")) $("pkt-c-subject").value = `fl:parcel:us-tx-${countyFips}-${p.apn || p.record_id}`;
    if ($("pkt-c-parcel")) $("pkt-c-parcel").value = p.record_id;
    if ($("pkt-c-note")) {
      $("pkt-c-note").value = `Hydrated directly from FactLot Public-Record Registry (${p.record_id}${p.apn ? ` · APN ${p.apn}` : ""}${city}). Separates county tax-roll facts from broker-reported underwriting assumptions.`;
    }
    if ($("pkt-c-noi")) $("pkt-c-noi").value = estNoi ? String(estNoi) : "";
    if ($("pkt-c-cap")) $("pkt-c-cap").value = String(capRate);

    const nextFacts = [];
    if (rollVal > 0) {
      nextFacts.push({
        label: `${taxYr} County Certified Appraised Roll Value`,
        value: String(Math.round(rollVal)),
        unit: "USD",
        honest_label: "public_record",
        source_citation: `FactLot Public-Record Registry · ${p.record_id}${p.apn ? ` · APN ${p.apn}` : ""}`,
      });
    }
    if (bldgSf > 0) {
      nextFacts.push({
        label: `County Improvement Building Area${p.year_built ? ` (${p.year_built} Vintage)` : ""}`,
        value: String(Math.round(bldgSf)),
        unit: "sf",
        honest_label: "public_record",
        source_citation: `County Commercial Appraisal Card · ${addr}${city}`,
      });
    }
    if (estNoi) {
      nextFacts.push({
        label: "Projected Stabilized Net Operating Income (Underwriting Basis)",
        value: String(estNoi),
        unit: "USD",
        honest_label: "reported",
        source_citation: "Broker Underwriting Pro-Forma / Owner Operating Schedule",
      });
    }
    if (!nextFacts.length) {
      nextFacts.push({
        label: "Subject Parcel Record Identifier",
        value: p.record_id,
        unit: "",
        honest_label: "public_record",
        source_citation: `FactLot Public-Record Registry · ${addr}`,
      });
    }

    composerFacts = nextFacts;
    renderComposerFacts();
    syncBpoNoticeBanner();

    if (typeof window.switchView === "function") {
      window.switchView("exchange");
    }
    toast(`✓ Loaded ${addr} (${p.record_id}) into Sealed Packet Composer`);
  }

  window.FactLotPackets = {
    refresh: () => {
      refreshPacketsWorkspace();
      refreshHoustonBrokerWorkflows();
    },
    openComposerWithParcel,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initPacketsAndHoustonUi);
  } else {
    initPacketsAndHoustonUi();
  }
})();
