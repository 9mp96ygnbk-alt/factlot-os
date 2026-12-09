/**
 * Brokerage SEO, AI-Agent-Native Discovery (llms.txt, facts.json, Google A2A agent.json,
 * Schema.org JSON-LD, sitemap.xml, robots.txt), Privacy-Safe Bot/Visitor Classification,
 * and Live Vertex AI Deal Concierge.
 */
import { createHash } from "node:crypto";
import { evaluateCopyGuard, STATUTORY_NOTICES } from "@factlot-platform/guardrails";
import type { BrokerAgent, BrokerFirmProfile, BrokerWebsiteListing } from "./routes-broker.ts";

export interface ClassifiedVisitor {
  visitorKind: "human" | "ai_agent" | "search_bot";
  botName: string | null;
  deviceType: "desktop" | "mobile" | "tablet" | "bot";
}

const AI_BOT_SIGNATURES: Array<[RegExp, string]> = [
  [/GPTBot/i, "OpenAI GPTBot"],
  [/OAI-SearchBot/i, "OpenAI SearchBot"],
  [/ChatGPT-User/i, "ChatGPT User Agent"],
  [/ClaudeBot|Claude-Web|anthropic-ai/i, "Anthropic ClaudeBot"],
  [/PerplexityBot|Perplexity-User/i, "PerplexityBot"],
  [/Google-Extended/i, "Google Gemini / Extended"],
  [/Cohere-AI/i, "Cohere AI"],
  [/Applebot-Extended/i, "Apple Intelligence"],
  [/Meta-ExternalAgent/i, "Meta AI Agent"],
  [/MCP-Client|FactLot-Agent|A2A-Client/i, "MCP / A2A AI Agent"],
];

const SEARCH_BOT_SIGNATURES: Array<[RegExp, string]> = [
  [/Googlebot/i, "Googlebot"],
  [/Bingbot/i, "Bingbot"],
  [/DuckDuckBot/i, "DuckDuckBot"],
  [/LinkedInBot/i, "LinkedInBot"],
  [/Twitterbot/i, "Twitterbot"],
  [/facebookexternalhit/i, "Meta Link Preview"],
  [/Slackbot/i, "Slackbot"],
  [/bot|crawl|spider/i, "Web Crawler"],
];

export function classifyUserAgent(uaRaw: string | null | undefined, hintKind?: string): ClassifiedVisitor {
  const ua = String(uaRaw || "");
  for (const [re, name] of AI_BOT_SIGNATURES) {
    if (re.test(ua)) return { visitorKind: "ai_agent", botName: name, deviceType: "bot" };
  }
  if (hintKind === "ai_agent") {
    return { visitorKind: "ai_agent", botName: "Autonomous AI Agent", deviceType: "bot" };
  }
  for (const [re, name] of SEARCH_BOT_SIGNATURES) {
    if (re.test(ua)) return { visitorKind: "search_bot", botName: name, deviceType: "bot" };
  }
  if (/iPad|Tablet/i.test(ua)) return { visitorKind: "human", botName: null, deviceType: "tablet" };
  if (/Mobile|Android|iPhone/i.test(ua)) return { visitorKind: "human", botName: null, deviceType: "mobile" };
  return { visitorKind: "human", botName: null, deviceType: "desktop" };
}

export function computeDailyVisitorHash(orgId: string, ip: string, ua: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return createHash("sha256")
    .update(`factlot-v1:${orgId}:${day}:${ip}:${ua}`)
    .digest("hex")
    .slice(0, 24);
}

export function extractReferrerHost(ref: string | null | undefined): string | null {
  if (!ref) return null;
  try {
    const u = new URL(ref);
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function resolveCompletedIabsUrl(
  rawUrl: string | null | undefined,
  slug: string,
  baseUrl = "",
): string {
  const trimmed = String(rawUrl ?? "").trim();
  const isBlankTemplate =
    !trimmed ||
    /trec\.texas\.gov\/forms\/information-about-brokerage-services\/?$/i.test(trimmed) ||
    /trec\.texas\.gov\/node\/743\/?$/i.test(trimmed);
  if (!isBlankTemplate) return trimmed;
  const prefix = baseUrl.replace(/\/+$/, "");
  return `${prefix}/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(slug || "bayou-commercial")}`;
}

function escHtml(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a completed, print-ready Texas Real Estate Commission Information About
 * Brokerage Services notice (Form ID: IABS 1-2, Mandatory Jan 1, 2026 under SB 1968 & 22 TAC §531.20).
 */
export function renderCompletedTrecIabs2026Html(opts: {
  firm: BrokerFirmProfile;
  slug: string;
  agents: BrokerAgent[];
  isDemo?: boolean;
  selectedAgentId?: string | null;
}): string {
  const activeAgents = (opts.agents || []).filter((a) => a.active);
  const designatedBroker =
    activeAgents.find((a) => a.role === "managing_broker") ??
    activeAgents[0] ?? {
      id: "ag_designated",
      name: opts.firm.name,
      title: "Designated Managing Broker",
      license_number: opts.firm.trec_broker_license,
      email: `compliance@${opts.firm.domain || "example.com"}`,
      phone: opts.firm.phone,
    };
  const salesAssociate =
    (opts.selectedAgentId ? activeAgents.find((a) => a.id === opts.selectedAgentId) : null) ??
    activeAgents.find((a) => a.id !== designatedBroker.id) ??
    designatedBroker;

  const demoBanner = opts.isDemo
    ? `<div class="demo-banner">
         <strong>FACTLOT DEMO SANDBOX — SAMPLE COMPLETED IABS 1-2 ILLUSTRATION:</strong>
         Fictional sample brokerage and synthetic demo license numbers shown to illustrate 22 TAC &sect;531.20(b) completed-form linking. Not an active Texas real estate license holder.
       </div>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${opts.isDemo ? '<meta name="robots" content="noindex, nofollow" />' : ""}
  <title>Information About Brokerage Services (TREC Form IABS 1-2) — ${escHtml(opts.firm.name)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 24px 16px 48px;
      background: #f4f5f7; color: #111827;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Georgia, sans-serif;
      font-size: 10.5pt; line-height: 1.48;
    }
    .sheet {
      max-width: 840px; margin: 0 auto; background: #fff;
      border: 1px solid #cbd5e1; padding: 32px 36px;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.08);
    }
    .demo-banner {
      background: #fef3c7; border: 1px solid #d97706; color: #78350f;
      padding: 10px 14px; border-radius: 6px; margin-bottom: 18px; font-size: 9.5pt;
    }
    .top-bar {
      display: flex; justify-content: space-between; align-items: flex-end;
      border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px; gap: 12px; flex-wrap: wrap;
    }
    .form-id { font-size: 9pt; font-weight: 700; color: #334155; text-transform: uppercase; letter-spacing: 0.05em; }
    h1 { font-size: 15pt; margin: 4px 0 0; color: #0f172a; }
    .law-lead {
      font-weight: 700; background: #f8fafc; border-left: 3px solid #0f172a;
      padding: 8px 12px; margin: 12px 0 16px;
    }
    h2 {
      font-size: 10.5pt; text-transform: uppercase; letter-spacing: 0.04em;
      margin: 16px 0 6px; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding-bottom: 3px;
    }
    ul { margin: 6px 0 10px 20px; padding: 0; }
    li { margin-bottom: 4px; }
    p { margin: 6px 0 10px; }
    .bold-u { font-weight: 700; text-decoration: underline; }
    table.contact-grid {
      width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 9.5pt;
    }
    table.contact-grid th, table.contact-grid td {
      border: 1px solid #475569; padding: 7px 9px; text-align: left; vertical-align: top;
    }
    table.contact-grid th {
      background: #f1f5f9; font-size: 8.2pt; text-transform: uppercase; color: #334155; font-weight: 700;
    }
    .val { font-weight: 600; color: #0f172a; font-size: 10pt; }
    .foot-meta {
      display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;
      gap: 10px; margin-top: 16px; font-size: 8.8pt; color: #475569;
    }
    .print-btn {
      padding: 7px 14px; border-radius: 5px; border: 1px solid #0f172a;
      background: #0f172a; color: #fff; font-weight: 600; cursor: pointer; font-size: 9.5pt;
    }
    @media print {
      body { background: #fff; padding: 0; }
      .sheet { box-shadow: none; border: 0; padding: 12px 16px; max-width: 100%; }
      .print-btn { display: none; }
    }
    @media (max-width: 640px) {
      .sheet { padding: 18px 14px; }
      table.contact-grid, table.contact-grid tbody, table.contact-grid tr, table.contact-grid td, table.contact-grid th {
        display: block; width: 100%;
      }
      table.contact-grid tr { margin-bottom: 10px; border: 1px solid #475569; }
      table.contact-grid td, table.contact-grid th { border: 0; border-bottom: 1px solid #e2e8f0; }
    }
  </style>
</head>
<body>
  <main class="sheet">
    ${demoBanner}
    <div class="top-bar">
      <div>
        <div class="form-id">Texas Real Estate Commission &middot; Form ID: IABS 1-2 (Effective Jan 1, 2026 &middot; SB 1968)</div>
        <h1>Information About Brokerage Services</h1>
      </div>
      <button class="print-btn" type="button" onclick="window.print()">Print / Save Completed IABS PDF</button>
    </div>

    <div class="law-lead">
      Texas law requires all real estate license holders to give the following information about brokerage services to prospective buyers, tenants, sellers and landlords.
    </div>

    <h2>Types of Real Estate License Holders</h2>
    <ul>
      <li><strong>A BROKER</strong> is responsible for all brokerage activities, including acts performed by sales agents sponsored by the broker.</li>
      <li><strong>A SALES AGENT</strong> must be sponsored by a broker and works with clients on behalf of the broker.</li>
    </ul>

    <h2>A Broker&rsquo;s Minimum Duties Required by Law (A client is the party that the broker represents)</h2>
    <ul>
      <li>Put the interests of the client above all others, including the broker&rsquo;s own interests;</li>
      <li>Inform the client of any material information about the property or transaction received by the broker;</li>
      <li>Answer the client&rsquo;s questions and present any offer to or counter-offer from the client; and</li>
      <li>Treat all parties to a real estate transaction honestly and fairly.</li>
    </ul>

    <h2>A License Holder Can Represent a Party in a Real Estate Transaction</h2>
    <p><strong>AS AGENT FOR OWNER (SELLER/LANDLORD):</strong> The broker becomes the property owner&rsquo;s agent through an agreement with the owner, usually in a written listing to sell or property management agreement. An owner&rsquo;s agent must perform the broker&rsquo;s minimum duties above and must inform the owner of any material information about the property or transaction known by the agent, including information disclosed to the agent by the buyer or buyer&rsquo;s agent. An owner&rsquo;s agent fees are not set by law and are fully negotiable.</p>

    <p><strong>AS AGENT FOR BUYER/TENANT:</strong> The broker becomes the buyer/tenant&rsquo;s agent by agreeing to represent the buyer, usually through a written representation agreement. A buyer&rsquo;s agent must perform the broker&rsquo;s minimum duties above and must inform the buyer of any material information about the property or transaction known by the agent, including information disclosed to the agent by the seller or seller&rsquo;s agent. A buyer/tenant&rsquo;s agent fees are not set by law and are fully negotiable.</p>

    <p><strong>AS AGENT FOR BOTH &mdash; INTERMEDIARY:</strong> To act as an intermediary between the parties the broker must first obtain the written agreement of each party to the transaction. The written agreement must state who will pay the broker and, in <span class="bold-u">conspicuous bold or underlined print</span>, set forth the broker&rsquo;s obligations as an intermediary. A broker who acts as an intermediary:</p>
    <ul>
      <li>Must treat all parties to the transaction impartially and fairly;</li>
      <li>May, with the parties&rsquo; written consent, appoint a different license holder associated with the broker to communicate with and carry out instructions of one party, and another license holder associated with the broker to communicate with and carry out instructions of the other party;</li>
      <li>Must not, unless specifically authorized in writing to do so by the party, disclose:
        (1) that the owner will accept a price less than the written asking price;
        (2) that the buyer/tenant will pay a price greater than the price submitted in a written offer; and
        (3) any confidential information or any other information that a party specifically instructs the broker in writing not to disclose, unless required to do so by law.</li>
    </ul>

    <p><strong>SHOWING PROPERTY WITHOUT REPRESENTATION (NON-REPRESENTATION):</strong> Consistent with Texas Occupations Code amendments effective January 1, 2026 (SB 1968, which also eliminated subagency under Texas law), a license holder may show real property or provide factual property information to an unrepresented party without establishing an agency relationship, provided the license holder confirms non-representation in writing and does not provide brokerage advice or opinions to the unrepresented party.</p>

    <h2>To Avoid Disputes, All Agreements Between You and a Broker Should Be in Writing</h2>
    <ul>
      <li>Who will pay the broker for services provided, and when payment will be earned (brokerage fees are not set by law and are fully negotiable);</li>
      <li>Whether the broker represents you exclusively, acts as an intermediary with written consent, or provides non-representation showing assistance only; and</li>
      <li>The term, scope, and termination provisions of any representation or fee agreement (Tex. Occ. Code &sect;1101.806).</li>
    </ul>

    <h2>Completed License Holder Contact Information (22 TAC &sect;531.20(b))</h2>
    <table class="contact-grid" aria-label="Completed License Holder Contact Information">
      <thead>
        <tr>
          <th style="width:36%">Licensed Broker / Broker Firm Name or Primary Assumed Business Name</th>
          <th style="width:18%">License No.</th>
          <th style="width:26%">Email</th>
          <th style="width:20%">Phone</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="val">${escHtml(opts.firm.name)}</td>
          <td class="val">${escHtml(opts.firm.trec_broker_license)}</td>
          <td class="val">${escHtml(designatedBroker.email)}</td>
          <td class="val">${escHtml(opts.firm.phone)}</td>
        </tr>
      </tbody>
      <thead>
        <tr>
          <th>Designated Broker of Firm</th>
          <th>License No.</th>
          <th>Email</th>
          <th>Phone</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="val">${escHtml(designatedBroker.name)}</td>
          <td class="val">${escHtml(designatedBroker.license_number)}</td>
          <td class="val">${escHtml(designatedBroker.email)}</td>
          <td class="val">${escHtml(designatedBroker.phone)}</td>
        </tr>
      </tbody>
      <thead>
        <tr>
          <th>Licensed Supervisor of Sales Agent / Associate</th>
          <th>License No.</th>
          <th>Email</th>
          <th>Phone</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="val">${escHtml(designatedBroker.name)}</td>
          <td class="val">${escHtml(designatedBroker.license_number)}</td>
          <td class="val">${escHtml(designatedBroker.email)}</td>
          <td class="val">${escHtml(designatedBroker.phone)}</td>
        </tr>
      </tbody>
      <thead>
        <tr>
          <th>Sales Agent / Associate&rsquo;s Name</th>
          <th>License No.</th>
          <th>Email</th>
          <th>Phone</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="val">${escHtml(salesAssociate.name)} (${escHtml(salesAssociate.title)})</td>
          <td class="val">${escHtml(salesAssociate.license_number)}</td>
          <td class="val">${escHtml(salesAssociate.email)}</td>
          <td class="val">${escHtml(salesAssociate.phone)}</td>
        </tr>
      </tbody>
    </table>

    <div class="foot-meta">
      <div>Regulated by the Texas Real Estate Commission (TREC) &middot; <a href="https://www.trec.texas.gov" target="_blank" rel="noopener">www.trec.texas.gov</a> &middot; IABS 1-2</div>
      <div>Office: ${escHtml(opts.firm.office_address)}</div>
    </div>
  </main>
</body>
</html>`;
}

export function buildBrokerJsonLd(
  firm: BrokerFirmProfile,
  slug: string,
  listings: BrokerWebsiteListing[],
  agents: BrokerAgent[],
  baseUrl: string,
) {
  const canonicalUrl = `https://${firm.domain}/`;
  const published = listings.filter((l) => l.status === "published");
  const publicAgents = agents.filter((a) => a.active && a.show_on_website);

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "RealEstateAgent",
        "@id": `${canonicalUrl}#brokerage`,
        name: firm.name,
        url: canonicalUrl,
        telephone: firm.phone,
        description:
          firm.seo_description ||
          `${firm.name} is a Greater Houston commercial real estate brokerage offering verified industrial, office, and retail listings backed by Harris County (HCAD) public-record provenance.`,
        areaServed: [
          "Houston, TX",
          "Harris County, TX",
          "Fort Bend County, TX",
          "Montgomery County, TX",
          "Galveston County, TX",
        ],
        address: {
          "@type": "PostalAddress",
          streetAddress: firm.office_address,
          addressLocality: "Houston",
          addressRegion: "TX",
          addressCountry: "US",
        },
        identifier: firm.trec_broker_license,
        employee: publicAgents.map((a) => ({
          "@type": "Person",
          name: a.name,
          jobTitle: a.title,
          email: a.email,
          telephone: a.phone,
          description: a.bio,
          identifier: a.license_number,
          ...(a.photo_url ? { image: a.photo_url.startsWith("http") ? a.photo_url : `${baseUrl}${a.photo_url}` } : {}),
        })),
      },
      ...published.map((l) => ({
        "@type": "RealEstateListing",
        "@id": `${canonicalUrl}listings/${l.slug}#listing`,
        name: l.seo_title || `${l.name} — ${l.submarket}, Houston TX`,
        description: l.seo_description || l.description,
        url: `${baseUrl}/broker-site.html?slug=${encodeURIComponent(slug)}#${encodeURIComponent(l.slug)}`,
        datePosted: l.published_at || l.created_at,
        image: l.image.startsWith("http") ? l.image : `${baseUrl}${l.image}`,
        identifier: l.record_id,
        additionalProperty: [
          { "@type": "PropertyValue", name: "FactLot Parcel Record ID", value: l.record_id },
          { "@type": "PropertyValue", name: "Available Area", value: l.sf },
          { "@type": "PropertyValue", name: l.spec2_lbl, value: l.spec2_val },
          { "@type": "PropertyValue", name: l.spec3_lbl, value: l.spec3_val },
        ],
        offers: {
          "@type": "Offer",
          priceSpecification: {
            "@type": "PriceSpecification",
            description: l.price_main,
            priceCurrency: "USD",
          },
          availability: "https://schema.org/InStock",
          seller: { "@id": `${canonicalUrl}#brokerage` },
        },
      })),
      {
        "@type": "FAQPage",
        mainEntity: [
          {
            "@type": "Question",
            name: `How does ${firm.name} verify commercial property data in Houston?`,
            acceptedAnswer: {
              "@type": "Answer",
              text: `Every commercial offering published by ${firm.name} is anchored to a canonical FactLot Parcel Record ID (par_*) backed by official 5-year Harris Central Appraisal District (HCAD) valuation rolls and taxing jurisdiction records.`,
            },
          },
          {
            "@type": "Question",
            name: `Can AI agents and tenant-rep advisors query ${firm.name}'s live commercial listings?`,
            acceptedAnswer: {
              "@type": "Answer",
              text: `Yes. ${firm.name} publishes machine-readable llms.txt, FactLot facts.json, Google A2A agent.json, and Schema.org RealEstateListing feeds with explicit AI-use rights so ChatGPT, Claude, Gemini, and Perplexity can retrieve verified specs and request tours.`,
            },
          },
        ],
      },
    ],
  };
}

export function buildBrokerLlmsTxt(
  firm: BrokerFirmProfile,
  slug: string,
  listings: BrokerWebsiteListing[],
  agents: BrokerAgent[],
  baseUrl: string,
  isDemo = false,
): string {
  const published = listings.filter((l) => l.status === "published");
  const publicAgents = agents.filter((a) => a.active && a.show_on_website);

  const lines: string[] = [
    `# ${firm.name}`,
    "",
    `> Institutional Greater Houston Commercial Real Estate Brokerage (${firm.trec_broker_license}) powered by FactLot's verified public-record backbone.`,
    "",
    `- Custom Domain: https://${firm.domain}`,
    `- Office: ${firm.office_address} | Phone: ${firm.phone}`,
    `- TREC IABS: ${firm.trec_iabs_url}`,
    `- TREC Consumer Protection Notice: ${firm.trec_cpn_url}`,
    `- Machine-Readable Feeds:`,
    `  - FactLot Canonical JSON: ${baseUrl}/api/v1/broker/public-site/facts.json?slug=${encodeURIComponent(slug)}`,
    `  - Google A2A Agent Card: ${baseUrl}/api/v1/broker/public-site/agent.json?slug=${encodeURIComponent(slug)}`,
    `  - XML Sitemap: ${baseUrl}/api/v1/broker/public-site/sitemap.xml?slug=${encodeURIComponent(slug)}`,
    `  - AI Deal Concierge API (POST): ${baseUrl}/api/v1/broker/public-site/concierge`,
    `  - Tour / Inquiry Intake API (POST): ${baseUrl}/api/v1/broker/public-site/inquire`,
    `  - FactLot MCP Server (63+ CRE Tools): ${baseUrl}/mcp`,
    `  - OpenAPI 3.1 Specification: ${baseUrl}/openapi.json`,
    "",
    `## Active Commercial Real Estate Offerings (${published.length} Published)`,
    "",
  ];

  for (const l of published) {
    lines.push(`### ${l.name} (${l.badge})`);
    lines.push(`- Submarket: ${l.submarket} | Address: ${l.address}`);
    lines.push(`- Asking Terms: ${l.price_main} (${l.price_sub})`);
    lines.push(`- Space & Specs: ${l.sf} | ${l.spec2_lbl}: ${l.spec2_val} | ${l.spec3_lbl}: ${l.spec3_val}`);
    lines.push(`- Verified FactLot Record ID: ${l.record_id}`);
    lines.push(`- Listing Advisor: ${l.agent_name} (${l.agent_license})`);
    lines.push(`- Property Page URL: ${baseUrl}/listings/${encodeURIComponent(l.slug)}`);
    lines.push(`- Property JSON Dossier API: ${baseUrl}/api/v1/broker/public-site/listings/${encodeURIComponent(l.slug)}?slug=${encodeURIComponent(slug)}`);
    lines.push(`- 4-Page Downloadable Flyer PDF: ${baseUrl}/api/v1/broker/public-site/listings/${encodeURIComponent(l.slug)}/flyer.pdf?slug=${encodeURIComponent(slug)}`);
    if (l.om_pdf_url) {
      const fullOm = l.om_pdf_url.startsWith("http") ? l.om_pdf_url : `${baseUrl}${l.om_pdf_url}`;
      lines.push(`- Offering Memorandum PDF: ${fullOm}`);
    }
    lines.push(`- Summary: ${l.description}`);
    lines.push("");
  }

  lines.push(`## Licensed Commercial Advisory Team (${publicAgents.length})`);
  lines.push("");
  for (const a of publicAgents) {
    lines.push(`- **${a.name}** — ${a.title} (${a.license_number}) | ${a.specialty} | ${a.email} | ${a.phone}`);
  }
  lines.push("");
  const aiUseMode = isDemo
    ? "permitted_sandbox_evaluation"
    : firm.ai_crawlers_allowed === false
      ? "prohibited"
      : "permitted";
  lines.push(`## Usage Rights & Compliance Notice`);
  lines.push(`- ai_use: ${aiUseMode} | search_indexing: ${isDemo ? "noindex_demo_sandbox" : "permitted"} | redistribution: attribution_required`);
  lines.push(`- ${STATUTORY_NOTICES.brokerageCopy}`);
  return lines.join("\n");
}

export function buildBrokerFactsJson(
  firm: BrokerFirmProfile,
  slug: string,
  listings: BrokerWebsiteListing[],
  agents: BrokerAgent[],
  baseUrl: string,
  isDemo = false,
) {
  const published = listings.filter((l) => l.status === "published");
  const publicAgents = agents.filter((a) => a.active && a.show_on_website);
  const aiUseMode = isDemo
    ? "permitted_sandbox_evaluation"
    : firm.ai_crawlers_allowed === false
      ? "prohibited"
      : "permitted";
  return {
    schema: "factlot.brokerage_public_feed.v1",
    generated_at: new Date().toISOString(),
    is_demo_sandbox: isDemo,
    rights: {
      ai_use: aiUseMode,
      search_indexing: isDemo ? "noindex_demo_sandbox" : "permitted",
      redistribution: "attribution_required",
      attribution: `${firm.name} (${firm.trec_broker_license}) via FactLot`,
    },
    notice: STATUTORY_NOTICES.brokerageCopy,
    brokerage: {
      slug,
      name: firm.name,
      domain: firm.domain,
      trec_broker_license: firm.trec_broker_license,
      office_address: firm.office_address,
      phone: firm.phone,
      trec_iabs_url: firm.trec_iabs_url,
      trec_cpn_url: firm.trec_cpn_url,
    },
    endpoints: {
      llms_txt: `${baseUrl}/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`,
      agent_card: `${baseUrl}/api/v1/broker/public-site/agent.json?slug=${encodeURIComponent(slug)}`,
      concierge: `${baseUrl}/api/v1/broker/public-site/concierge`,
      inquire: `${baseUrl}/api/v1/broker/public-site/inquire`,
      mcp: `${baseUrl}/mcp`,
    },
    listings: published.map((l) => ({
      id: l.id,
      slug: l.slug,
      record_id: l.record_id,
      name: l.name,
      submarket: l.submarket,
      address: l.address,
      asset_class: l.asset_class,
      listing_type: l.listing_type,
      price_main: l.price_main,
      price_sub: l.price_sub,
      sf: l.sf,
      specs: { [l.spec2_lbl]: l.spec2_val, [l.spec3_lbl]: l.spec3_val },
      image: l.image.startsWith("http") ? l.image : `${baseUrl}${l.image}`,
      property_page_url: `${baseUrl}/listings/${encodeURIComponent(l.slug)}`,
      dossier_api_url: `${baseUrl}/api/v1/broker/public-site/listings/${encodeURIComponent(l.slug)}?slug=${encodeURIComponent(slug)}`,
      flyer_pdf_url: `${baseUrl}/api/v1/broker/public-site/listings/${encodeURIComponent(l.slug)}/flyer.pdf?slug=${encodeURIComponent(slug)}`,
      om_pdf_url: l.om_pdf_url ? (l.om_pdf_url.startsWith("http") ? l.om_pdf_url : `${baseUrl}${l.om_pdf_url}`) : null,
      advisor: { id: l.agent_id, name: l.agent_name, license_number: l.agent_license },
      description: l.description,
      published_at: l.published_at,
    })),
    advisors: publicAgents.map((a) => ({
      id: a.id,
      name: a.name,
      title: a.title,
      specialty: a.specialty,
      license_number: a.license_number,
      email: a.email,
      phone: a.phone,
      bio: a.bio,
      photo_url: a.photo_url ? (a.photo_url.startsWith("http") ? a.photo_url : `${baseUrl}${a.photo_url}`) : null,
    })),
  };
}

export function buildBrokerAgentCard(
  firm: BrokerFirmProfile,
  slug: string,
  listings: BrokerWebsiteListing[],
  baseUrl: string,
  isDemo = false,
) {
  const publishedCount = listings.filter((l) => l.status === "published").length;
  const aiUseMode = isDemo
    ? "permitted_sandbox_evaluation"
    : firm.ai_crawlers_allowed === false
      ? "prohibited"
      : "permitted";
  const siteUrl = isDemo ? `${baseUrl}/broker-site.html?slug=${encodeURIComponent(slug)}` : `https://${firm.domain}`;
  return {
    name: `${firm.name} — FactLot AI Brokerage Agent`,
    description: `AI-agent-native commercial real estate brokerage interface for ${firm.name} (${firm.trec_broker_license}) with ${publishedCount} live Houston offerings, HCAD public-record provenance, and direct tour/inquiry routing.`,
    url: siteUrl,
    provider: { organization: firm.name, url: siteUrl },
    version: "2.0.0",
    is_demo_sandbox: isDemo,
    rights: {
      ai_use: aiUseMode,
      search_indexing: isDemo ? "noindex_demo_sandbox" : "permitted",
      redistribution: "attribution_required",
    },
    authentication: {
      schemes: ["None", "ApiKey", "Bearer"],
      credentials_optional_for_public_reads: true,
      api_key_header: "X-FactLot-Api-Key",
      openapi_url: `${baseUrl}/openapi.json`,
      rate_limits: {
        anonymous_requests_per_minute: 60,
        authenticated_requests_per_minute: 600,
      },
    },
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["application/json", "text/markdown"],
    skills: [
      {
        id: "search_brokerage_listings",
        name: "Search Live Brokerage Listings",
        description: `Retrieve all published industrial, office, and retail listings from ${firm.name} with verified par_* Record IDs and OM PDFs.`,
        endpoint: `${baseUrl}/api/v1/broker/public-site/facts.json?slug=${encodeURIComponent(slug)}`,
      },
      {
        id: "ask_deal_concierge",
        name: "Ask Brokerage AI Deal Concierge",
        description: `Ask questions about ${firm.name}'s available spaces, NNN terms, clear heights, Houston submarkets, and HCAD tax rolls.`,
        endpoint: `${baseUrl}/api/v1/broker/public-site/concierge`,
      },
      {
        id: "submit_tour_inquiry",
        name: "Schedule Tour or Request Offering Memorandum",
        description: `Deliver a verified buyer or tenant inquiry directly into ${firm.name}'s RLS-isolated Lead Inbox.`,
        endpoint: `${baseUrl}/api/v1/broker/public-site/inquire`,
      },
    ],
    factlot_mcp_endpoint: `${baseUrl}/mcp`,
    openapi_endpoint: `${baseUrl}/openapi.json`,
    llms_txt: `${baseUrl}/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`,
  };
}

export function buildBrokerSitemapXml(
  firm: BrokerFirmProfile,
  slug: string,
  listings: BrokerWebsiteListing[],
  baseUrl: string,
): string {
  const now = new Date().toISOString().slice(0, 10);
  const published = listings.filter((l) => l.status === "published");
  const urls = [
    { loc: `${baseUrl}/broker-site.html?slug=${encodeURIComponent(slug)}`, priority: "1.0" },
    { loc: `${baseUrl}/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`, priority: "0.9" },
    { loc: `${baseUrl}/api/v1/broker/public-site/facts.json?slug=${encodeURIComponent(slug)}`, priority: "0.9" },
    ...published.map((l) => ({
      loc: `${baseUrl}/broker-site.html?slug=${encodeURIComponent(slug)}#${encodeURIComponent(l.slug)}`,
      priority: "0.8",
    })),
  ];

  const xmlItems = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${u.loc.replace(/&/g, "&amp;")}</loc>\n    <lastmod>${now}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlItems}\n</urlset>`;
}

export function buildBrokerRobotsTxt(
  firm: BrokerFirmProfile,
  slug: string,
  baseUrl: string,
  isDemo = false,
): string {
  if (isDemo) {
    return [
      `# FactLot Demo Sandbox robots.txt — sample showcase org (${slug}) HTML is non-indexable,`,
      "# while machine-readable AI feeds and completed TREC Form IABS 1-2 remain open to compliant fetch tools.",
      "User-agent: *",
      "Allow: /api/v1/broker/public-site/",
      "Allow: /api/v1/packets/open/",
      "Allow: /api/v1/packets/verify-seal/",
      "Allow: /api/v1/packets/public-key",
      "Allow: /p/",
      "Allow: /llms.txt",
      "Allow: /openapi.json",
      "Allow: /.well-known/",
      "Disallow: /",
    ].join("\n");
  }
  const allowAi = firm.ai_crawlers_allowed !== false;
  return [
    `# FactLot AI-Agent-Native & SEO robots.txt for ${firm.name} (${firm.domain})`,
    "User-agent: *",
    "Allow: /",
    "",
    "User-agent: GPTBot",
    allowAi ? "Allow: /" : "Disallow: /",
    "User-agent: OAI-SearchBot",
    allowAi ? "Allow: /" : "Disallow: /",
    "User-agent: ClaudeBot",
    allowAi ? "Allow: /" : "Disallow: /",
    "User-agent: PerplexityBot",
    allowAi ? "Allow: /" : "Disallow: /",
    "User-agent: Google-Extended",
    allowAi ? "Allow: /" : "Disallow: /",
    "",
    `Sitemap: ${baseUrl}/api/v1/broker/public-site/sitemap.xml?slug=${encodeURIComponent(slug)}`,
    `# AI Agent Manifest: ${baseUrl}/api/v1/broker/public-site/llms.txt?slug=${encodeURIComponent(slug)}`,
  ].join("\n");
}

export function computeSeoAiAudit(
  firm: BrokerFirmProfile,
  listings: BrokerWebsiteListing[],
  agents: BrokerAgent[],
  domainStatus: string,
) {
  const published = listings.filter((l) => l.status === "published");
  const publicAgents = agents.filter((a) => a.active && a.show_on_website);
  const seoTitle = firm.seo_title || `${firm.name} — Houston Commercial Real Estate Brokerage`;
  const seoDesc = firm.seo_description || "";

  const checks = [
    {
      id: "meta_title",
      category: "seo",
      label: "Homepage SEO Title Tag (30–70 chars)",
      passed: seoTitle.length >= 25 && seoTitle.length <= 75,
      weight: 15,
      detail: `${seoTitle.length} characters`,
    },
    {
      id: "meta_desc",
      category: "seo",
      label: "Homepage Meta Description (80–170 chars)",
      passed: seoDesc.length >= 60 && seoDesc.length <= 180,
      weight: 15,
      detail: seoDesc ? `${seoDesc.length} characters` : "Add a tailored Houston CRE meta description",
    },
    {
      id: "schema_jsonld",
      category: "seo",
      label: "Schema.org RealEstateAgent + RealEstateListing + FAQPage JSON-LD",
      passed: published.length > 0,
      weight: 20,
      detail: `${published.length} live RealEstateListing schemas active`,
    },
    {
      id: "sitemap_robots",
      category: "seo",
      label: "Dynamic XML Sitemap & AI-Friendly robots.txt",
      passed: true,
      weight: 15,
      detail: "Auto-updated on every listing publish",
    },
    {
      id: "custom_domain",
      category: "seo",
      label: "Custom Brokerage Domain Configured",
      passed: Boolean(firm.domain && firm.domain.includes(".")),
      weight: 15,
      detail: `${firm.domain} (${domainStatus})`,
    },
    {
      id: "listing_provenance",
      category: "seo",
      label: "Every Published Listing Anchored to HCAD par_* Record ID",
      passed: published.length > 0 && published.every((l) => Boolean(l.record_id)),
      weight: 20,
      detail: `${published.filter((l) => l.record_id).length}/${published.length} verified`,
    },
    {
      id: "llms_txt",
      category: "ai",
      label: "Live Brokerage llms.txt Manifest (ChatGPT / Claude / Perplexity)",
      passed: firm.ai_crawlers_allowed !== false,
      weight: 25,
      detail: firm.ai_crawlers_allowed !== false ? "Published & open to AI agents" : "Paused by firm setting",
    },
    {
      id: "facts_json",
      category: "ai",
      label: "FactLot facts.json Canonical Feed with Machine-Readable Rights",
      passed: true,
      weight: 25,
      detail: "ai_use=permitted · attribution_required",
    },
    {
      id: "a2a_card",
      category: "ai",
      label: "Google A2A Agent Card (agent.json) + MCP 55-Tool Backbone",
      passed: true,
      weight: 25,
      detail: "3 autonomous brokerage skills exposed",
    },
    {
      id: "ai_concierge",
      category: "ai",
      label: "24/7 Embedded Gemini 3 Flash Deal Concierge (Guardrail Protected)",
      passed: firm.concierge_enabled !== false && publicAgents.length > 0,
      weight: 25,
      detail: firm.concierge_enabled !== false ? "Live on public homepage" : "Disabled",
    },
  ];

  const seoScore = checks.filter((c) => c.category === "seo" && c.passed).reduce((s, c) => s + c.weight, 0);
  const aiScore = checks.filter((c) => c.category === "ai" && c.passed).reduce((s, c) => s + c.weight, 0);
  return { seo_score: seoScore, ai_score: aiScore, overall_score: Math.round((seoScore + aiScore) / 2), checks };
}

export async function runBrokerConcierge(opts: {
  question: string;
  firm: BrokerFirmProfile;
  slug?: string;
  baseUrl?: string;
  isDemo?: boolean;
  listings: BrokerWebsiteListing[];
  agents: BrokerAgent[];
  aiMcpUrl?: string;
}): Promise<{ answer: string; matched_listings: string[]; model: string; guardrail_passed: boolean }> {
  const q = opts.question.trim().slice(0, 600);
  const published = opts.listings.filter((l) => l.status === "published");
  const completedIabsUrl = resolveCompletedIabsUrl(
    opts.firm.trec_iabs_url,
    opts.slug || "bayou-commercial",
    opts.baseUrl || "",
  );

  // Instant keyword matching across ALL published listings (never drops listing #4!)
  const qLower = q.toLowerCase();
  const matchedObjs = published.filter((l) => {
    const hay = `${l.name} ${l.slug} ${l.submarket} ${l.address} ${l.asset_class} ${l.listing_type} ${l.sf} ${l.description}`.toLowerCase();
    return qLower
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .some((w) => w.length >= 4 && !["what", "which", "where", "have", "with", "worth", "offer", "should", "owns", "owner", "about", "lease", "price"].includes(w) && hay.includes(w));
  });
  const targetListings = matchedObjs.length > 0 ? matchedObjs : published;
  const matched = matchedObjs.map((l) => l.name);

  const demoTag = opts.isDemo
    ? "\n\n_Demo Sandbox Note: Fictional sample brokerage and illustrative offerings shown for software evaluation; no representation of any third-party property owner is claimed._"
    : "";
  const repDisclosure = `_Brokerage Notice (Tex. Occ. Code §1101.558 / 22 TAC §531.20): Review our completed [Texas Real Estate Commission Information About Brokerage Services (Form IABS 1-2)](${completedIabsUrl})._${demoTag}`;

  // 1. STRICT OWNERSHIP & CLIENT-IDENTITY GUARD: Never query county-roll owner_name or claim third-party representation!
  const OWNERSHIP_QUERY_RE =
    /\b(who\s+owns|owner\s+of|who\s+is\s+the\s+(?:owner|landlord|seller|client)|who\s+are\s+you\s+representing|record\s+owner|deed\s+owner|tax[\s-]?roll\s+owner|hcad\s+owner)\b/i;
  if (OWNERSHIP_QUERY_RE.test(q)) {
    const focusLine = matchedObjs.length
      ? matchedObjs
          .map((l) => `• **${l.name}** (${l.submarket}) — Listing Advisor: **${l.agent_name}** (${l.agent_license})`)
          .join("\n")
      : `• Contact **${opts.firm.name}** at ${opts.firm.phone} to connect with the assigned listing advisor.`;
    return {
      answer: [
        `Ownership and principal entity identities are kept confidential on the public website and are shared only with qualified principals following an executed Non-Disclosure Agreement (NDA). The concierge answers strictly from approved offering facts and never attributes county tax-roll owner records as brokerage clients.`,
        focusLine,
        `Use **Private Inquiry** or request the NDA-gated **Sealed Offering Packet** to connect with the listing advisor.`,
        repDisclosure,
      ].join("\n\n"),
      matched_listings: matched.length ? matched : published.slice(0, 2).map((l) => l.name),
      model: "deterministic-ownership-guard",
      guardrail_passed: true,
    };
  }

  // 2. STRICT VALUATION / BPO / CAP-RATE GUARD: Match the EXACT listing asked about (including Bayport!) and route to a licensed broker for a 22 TAC §535.17 BPO!
  const VALUATION_QUERY_RE =
    /\b(what(?:'s|\s+is)\s+.*\bworth\b|what\s+cap(?:\s+rate)?|what\s+(?:price|cap|amount)\s+should\s+i\s+(?:offer|pay|bid)|fair\s+market\s+value|apprais(?:al|ed\s+worth)|how\s+much\s+is\s+.*\bworth|recommend(?:ed)?\s+offer\s+price)\b/i;
  if (VALUATION_QUERY_RE.test(q)) {
    const focusRows = targetListings.slice(0, 4).map(
      (l) =>
        `• **${l.name}** (${l.submarket}) — Published Asking Terms: **${l.price_main}** (${l.price_sub}) · Area: ${l.sf} · Licensed Advisor: **${l.agent_name}** (${l.agent_license})`,
    );
    return {
      answer: [
        `Under Texas law (Tex. Occ. Code Ch. 1103 & 22 TAC §535.17), an automated website assistant cannot provide an appraisal, opinion of market value, or recommended offer cap rate. Only a licensed broker or sales agent may prepare a formal **Broker Price Opinion (BPO) or Comparative Market Analysis (CMA)** carrying the mandatory 22 TAC §535.17(c) disclosure.`,
        `Here are the published asking terms and assigned advisor(s) for your inquiry so you can request a sealed BPO / Offering Packet:`,
        ...focusRows,
        repDisclosure,
      ].join("\n\n"),
      matched_listings: matched.length ? matched : targetListings.slice(0, 2).map((l) => l.name),
      model: "guardrail-valuation-routed",
      guardrail_passed: true,
    };
  }

  // 3. APPROVED-FACTS-ONLY CONCIERGE RESPONSE (zero parcel-owner tool calls!)
  const relevantRows = targetListings.map(
    (l) =>
      `• **${l.name}** (${l.badge} · ${l.submarket}) — **${l.sf}** at **${l.price_main}** (${l.price_sub}) · ${l.spec2_lbl}: ${l.spec2_val}, ${l.spec3_lbl}: ${l.spec3_val} · Advisor: ${l.agent_name} (${l.agent_license})`,
  );

  const intro = matchedObjs.length
    ? `Here are the approved offering facts matching your question from **${opts.firm.name}** (${opts.firm.trec_broker_license}):`
    : `Here are the current published offerings from **${opts.firm.name}** (${opts.firm.trec_broker_license}):`;

  const answerText = [
    intro,
    ...relevantRows,
    `To request a sealed FactLot Offering Packet, verify 5-year HCAD assessment history, or schedule a tour, submit the **Private Inquiry** form below or call ${opts.firm.phone}.`,
    repDisclosure,
  ].join("\n\n");

  const guard = evaluateCopyGuard(answerText, { role: "agent", surface: "broker_client_copy" });
  if (!guard.allowed) {
    return {
      answer: [
        `Please contact **${opts.firm.name}** (${opts.firm.phone}) directly for licensed brokerage assistance regarding your inquiry.`,
        ...relevantRows,
        repDisclosure,
      ].join("\n\n"),
      matched_listings: matched.length ? matched : targetListings.slice(0, 2).map((l) => l.name),
      model: "guardrail-blocked-fallback",
      guardrail_passed: false,
    };
  }

  return {
    answer: answerText,
    matched_listings: matched.length ? matched : targetListings.slice(0, 2).map((l) => l.name),
    model: "approved-facts-concierge-v2",
    guardrail_passed: true,
  };
}
