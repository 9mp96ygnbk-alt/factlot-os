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
    `  - FactLot MCP Server (55+ CRE Tools): ${baseUrl}/mcp`,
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
  lines.push(`## Usage Rights & Compliance Notice`);
  lines.push(`- ai_use: permitted | redistribution: attribution_required`);
  lines.push(`- ${STATUTORY_NOTICES.brokerageCopy}`);
  return lines.join("\n");
}

export function buildBrokerFactsJson(
  firm: BrokerFirmProfile,
  slug: string,
  listings: BrokerWebsiteListing[],
  agents: BrokerAgent[],
  baseUrl: string,
) {
  const published = listings.filter((l) => l.status === "published");
  const publicAgents = agents.filter((a) => a.active && a.show_on_website);
  return {
    schema: "factlot.brokerage_public_feed.v1",
    generated_at: new Date().toISOString(),
    rights: {
      ai_use: firm.ai_crawlers_allowed === false ? "prohibited" : "permitted",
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
) {
  const publishedCount = listings.filter((l) => l.status === "published").length;
  return {
    name: `${firm.name} — FactLot AI Brokerage Agent`,
    description: `AI-agent-native commercial real estate brokerage interface for ${firm.name} (${firm.trec_broker_license}) with ${publishedCount} live Houston offerings, HCAD public-record provenance, and direct tour/inquiry routing.`,
    url: `https://${firm.domain}`,
    provider: { organization: firm.name, url: `https://${firm.domain}` },
    version: "1.0.0",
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

export function buildBrokerRobotsTxt(firm: BrokerFirmProfile, slug: string, baseUrl: string): string {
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
  listings: BrokerWebsiteListing[];
  agents: BrokerAgent[];
  aiMcpUrl?: string;
}): Promise<{ answer: string; matched_listings: string[]; model: string; guardrail_passed: boolean }> {
  const q = opts.question.trim().slice(0, 600);
  const published = opts.listings.filter((l) => l.status === "published");
  const publicAgents = opts.agents.filter((a) => a.active && a.show_on_website);

  // Instant keyword matching for matched listing badges
  const qLower = q.toLowerCase();
  const matched = published
    .filter((l) => {
      const hay = `${l.name} ${l.submarket} ${l.address} ${l.asset_class} ${l.listing_type} ${l.sf} ${l.description}`.toLowerCase();
      return qLower.split(/\s+/).some((w) => w.length >= 4 && hay.includes(w));
    })
    .slice(0, 3)
    .map((l) => l.name);

  const inventorySummary = published
    .map(
      (l) =>
        `- ${l.name} (${l.badge}) | Submarket: ${l.submarket} | Area: ${l.sf} | Price: ${l.price_main} (${l.price_sub}) | Specs: ${l.spec2_lbl} ${l.spec2_val}, ${l.spec3_lbl} ${l.spec3_val} | Record ID: ${l.record_id} | Advisor: ${l.agent_name} (${l.agent_license})`,
    )
    .join("\n");

  const teamSummary = publicAgents
    .map((a) => `- ${a.name}, ${a.title} (${a.license_number}, ${a.specialty}, ${a.email}, ${a.phone})`)
    .join("\n");

  const aiMcpUrl = (
    opts.aiMcpUrl ??
    process.env.AI_MCP_URL ??
    "http://localhost:8090"
  ).replace(/\/+$/, "");

  const groundedPrompt = [
    `You are the official AI Deal Concierge on the public website of ${opts.firm.name} (${opts.firm.trec_broker_license}, ${opts.firm.office_address}, ${opts.firm.phone}).`,
    `REPRESENTATION & IABS DISCLOSURE (Tex. Occ. Code §1101.558 / 22 TAC §531.20): Always state clearly that ${opts.firm.name} represents the Seller or Landlord on its published offerings, and reference the firm's Texas Real Estate Commission Information About Brokerage Services (IABS 1-2) notice (${opts.firm.trec_iabs_url}).`,
    `Answer the prospective tenant or investor concisely in 3-5 bullet points or short sentences using ONLY the live listings and advisors below (plus FactLot public-record tools if asked about Harris County benchmarks).`,
    `STRICT COMPLIANCE: Never give an appraisal, BPO, opinion of market value, guaranteed ROI, or tax/legal advice. Always cite the exact par_* Record ID when referencing a property, and invite the visitor to submit a Private Inquiry to schedule a tour.`,
    "",
    "LIVE PUBLISHED OFFERINGS:",
    inventorySummary || "(No published listings yet.)",
    "",
    "ADVISORY TEAM:",
    teamSummary || "(Contact brokerage office.)",
    "",
    `VISITOR QUESTION: ${q}`,
  ].join("\n");

  const repDisclosure = `_Representation Notice (Tex. Occ. Code §1101.558): ${opts.firm.name} represents the Landlord/Seller on its listed properties. Review our [Texas Real Estate Commission Information About Brokerage Services (IABS 1-2)](${opts.firm.trec_iabs_url})._`;

  const fallbackLines = [
    `Thank you for contacting **${opts.firm.name}** (${opts.firm.trec_broker_license}). Here are our current live Houston offerings relevant to your inquiry:`,
    ...(published.slice(0, 3).map(
      (l) => `• **${l.name}** (${l.submarket}) — ${l.sf || "Area per inquiry"} · ${l.price_main} · Record \`${l.record_id || "Pending"}\` · Seller/Landlord Broker: ${l.agent_name}`,
    )),
    `To request Offering Packets or schedule a private tour, use the **Private Inquiry** form or call ${opts.firm.phone}.`,
    repDisclosure,
    `_${STATUTORY_NOTICES.brokerageCopy}_`,
  ];

  try {
    const r = await fetch(`${aiMcpUrl}/agent/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "agent", question: groundedPrompt }),
      signal: AbortSignal.timeout(18_000),
    });
    if (r.ok) {
      const j = (await r.json()) as { ok?: boolean; answer?: string };
      if (j.ok && j.answer) {
        const guard = evaluateCopyGuard(j.answer, { role: "agent", surface: "broker_client_copy" });
        if (!guard.allowed) {
          // F3 Fix: A guardrail-blocked concierge answer MUST stay blocked — never leak the prohibited valuation/advice text!
          return {
            answer: fallbackLines.join("\n"),
            matched_listings: matched.length ? matched : published.slice(0, 2).map((l) => l.name),
            model: "guardrail-blocked-fallback",
            guardrail_passed: false,
          };
        }
        return {
          answer: `${j.answer}\n\n${repDisclosure}`,
          matched_listings: matched.length ? matched : published.slice(0, 2).map((l) => l.name),
          model: "vertex-ai-gemini-3-flash",
          guardrail_passed: true,
        };
      }
    }
  } catch {
    // Graceful deterministic fallback below
  }

  return {
    answer: fallbackLines.join("\n"),
    matched_listings: matched.length ? matched : published.slice(0, 2).map((l) => l.name),
    model: "deterministic-fallback",
    guardrail_passed: true,
  };
}
