/**
 * Multi-vendor AI connector & MCP conformance utilities for FactLot Unified OS MCP Server.
 *
 * Ensures 100% compatibility across:
 *  - Anthropic (Claude Desktop, claude.ai, Claude Code, Claude API) — tool titles + readOnlyHint/destructiveHint
 *  - OpenAI (ChatGPT Developer Mode, Deep Research search/fetch + outputSchema + structuredContent,
 *            Custom GPT Actions OpenAPI 3.0 <=30 ops, Responses API Remote MCP)
 *  - Google (Gemini API functionDeclarations, Gemini CLI <=63-char names, Vertex AI, Google A2A)
 *  - Microsoft (Copilot Studio — zero numeric exclusiveMinimum/Maximum, zero $ref, single type; VS Code <=128 tools)
 *  - Amazon (Bedrock Converse toolConfig; Bedrock Agents OpenAPI 3.0.0 ?profile=bedrock, zero enum, <=11 default ops)
 *  - xAI, Mistral, Meta Llama, DeepSeek, Groq (OpenAI-compatible tools + Streamable HTTP MCP)
 */

export type Json = Record<string, unknown>;

export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ConformantMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  outputSchema?: Json;
  annotations: McpToolAnnotations;
}

export const SUPPORTED_MCP_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const DEFAULT_MCP_VERSION = "2025-11-25";

export function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === "string" &&
    (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_VERSION;
}

function mapSchema(s: unknown, fn: (node: Json) => Json): unknown {
  if (Array.isArray(s)) return s.map((x) => mapSchema(x, fn));
  if (!s || typeof s !== "object") return s;
  const node: Json = {};
  for (const [k, v] of Object.entries(s as Json)) {
    if (k === "properties" && v && typeof v === "object") {
      node[k] = Object.fromEntries(
        Object.entries(v as Json).map(([pk, pv]) => [pk, mapSchema(pv, fn)]),
      );
    } else if (
      k === "items" ||
      k === "anyOf" ||
      k === "oneOf" ||
      k === "allOf" ||
      k === "additionalProperties"
    ) {
      node[k] = mapSchema(v, fn);
    } else {
      node[k] = v;
    }
  }
  return fn(node);
}

/**
 * Portable JSON Schema for MCP tools/list:
 * - Removes numeric `exclusiveMinimum`/`exclusiveMaximum` (Microsoft Copilot Studio throws System.FormatException)
 * - Removes `$ref` / `$defs` (Copilot Studio drops tools with `$ref`)
 * - Collapses array `type` to a single type (Copilot Studio truncates type arrays)
 * - Strips meaningless MAX_SAFE_INTEGER / MIN_SAFE_INTEGER bounds
 */
export function portableInputSchema(schema: unknown): Json {
  return mapSchema(schema, (n) => {
    const out: Json = { ...n };
    delete out.$ref;
    delete out.$defs;
    const notes: string[] = [];
    const integer = out.type === "integer";

    if (Array.isArray(out.type)) {
      const origLen = out.type.length;
      const nonNull = (out.type as string[]).filter((t) => t !== "null");
      out.type = nonNull[0] ?? "string";
      if (nonNull.length < origLen) {
        notes.push("Nullable.");
      }
    }

    if (typeof out.exclusiveMinimum === "number") {
      const bound = out.exclusiveMinimum;
      delete out.exclusiveMinimum;
      const min = integer ? Math.floor(bound) + 1 : bound;
      if (typeof out.minimum !== "number" || out.minimum < min) out.minimum = min;
      if (!integer && out.minimum === bound) notes.push(`Must be greater than ${bound}.`);
    }
    if (typeof out.exclusiveMaximum === "number") {
      const bound = out.exclusiveMaximum;
      delete out.exclusiveMaximum;
      const max = integer ? Math.ceil(bound) - 1 : bound;
      if (typeof out.maximum !== "number" || out.maximum > max) out.maximum = max;
      if (!integer && out.maximum === bound) notes.push(`Must be less than ${bound}.`);
    }
    if (integer && out.maximum === Number.MAX_SAFE_INTEGER) delete out.maximum;
    if (integer && out.minimum === Number.MIN_SAFE_INTEGER) delete out.minimum;

    if (notes.length) {
      const d = typeof out.description === "string" ? out.description : "";
      const missing = notes.filter((s) => !d.includes(s));
      if (missing.length) out.description = [d, ...missing].filter(Boolean).join(" ");
    }
    return out;
  }) as Json;
}

/** Convert JSON Schema 2020-12 to OpenAPI 3.0.0 Schema Object (and cap param descriptions <=700 chars). */
export function toOpenApi30Schema(schema: unknown): Json {
  return mapSchema(schema, (n) => {
    const out: Json = { ...n };
    delete out.$schema;
    delete out.propertyNames;
    delete out.$defs;
    delete out.$ref;
    if (typeof out.exclusiveMinimum === "number") {
      out.minimum = out.exclusiveMinimum;
      out.exclusiveMinimum = true;
    }
    if (typeof out.exclusiveMaximum === "number") {
      out.maximum = out.exclusiveMaximum;
      out.exclusiveMaximum = true;
    }
    if ("const" in out) {
      out.enum = [out.const];
      delete out.const;
    }
    if (Array.isArray(out.type)) {
      const types = (out.type as string[]).filter((x) => x !== "null");
      if (types.length !== (out.type as string[]).length) out.nullable = true;
      if (types.length === 1) {
        out.type = types[0];
      } else {
        delete out.type;
        out.anyOf = types.map((type) => ({ type }));
      }
    }
    if (
      out.additionalProperties &&
      typeof out.additionalProperties === "object" &&
      Object.keys(out.additionalProperties as Json).length === 0
    ) {
      out.additionalProperties = true;
    }
    if (typeof out.description === "string" && out.description.length > 700) {
      out.description = shortenDescription(out.description, 700);
    }
    return out;
  }) as Json;
}

/** Amazon Bedrock Agents OpenAPI 3.0.0 schema: strips all `enum`, folds values into `description`. */
export function toBedrockSchema(schema: unknown): Json {
  return mapSchema(toOpenApi30Schema(schema), (n) => {
    if (!Array.isArray(n.enum)) return n;
    const out: Json = { ...n };
    const values = (n.enum as unknown[])
      .map((v) => (typeof v === "string" ? v : JSON.stringify(v)))
      .join(", ");
    const note = `One of: ${values}.`;
    const rawDesc = typeof out.description === "string" ? out.description : "";
    if (!rawDesc.includes(note)) {
      const budget = Math.max(0, 700 - note.length - (rawDesc ? 1 : 0));
      const trimmedBase = rawDesc.length > budget ? shortenDescription(rawDesc, budget) : rawDesc;
      out.description = [trimmedBase, note].filter(Boolean).join(" ");
    } else if (rawDesc.length > 700) {
      out.description = shortenDescription(rawDesc, 700);
    }
    delete out.enum;
    return out;
  }) as Json;
}

const ABBREVIATION = /\b(e\.g|i\.e|etc|vs|Treas|Reg|Sec|No|Inc|Co|St)$/;

export function shortenDescription(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  let sentence = -1;
  for (const m of text.slice(0, max + 1).matchAll(/[.!?](?=\s|$)/g)) {
    if (m.index < max && !ABBREVIATION.test(text.slice(0, m.index))) sentence = m.index;
  }
  if (sentence >= max / 3) return head.slice(0, sentence + 1);
  const word = head.slice(0, max - 1).lastIndexOf(" ");
  return `${head.slice(0, word > 0 ? word : max - 1).replace(/[\s,;:]+$/, "")}…`;
}

/** Human-readable title from snake_case tool name when not explicitly provided. */
export function humanizeToolTitle(name: string): string {
  return name
    .replace(/^(cre|platform|calc|doc|id|fact|rules|lease)_/, (m) => {
      const prefix: Record<string, string> = {
        cre_: "CRE ",
        platform_: "Platform ",
        calc_: "Calculate ",
        doc_: "Document ",
        id_: "Canonical ID ",
        fact_: "Fact ",
        rules_: "Rules ",
        lease_: "Lease ",
      };
      return prefix[m] ?? m;
    })
    .split("_")
    .map((w) =>
      ["ner", "cam", "walt", "npv", "irr", "dcf", "loi", "tx", "asc842", "db", "mcp", "pql"].includes(
        w.toLowerCase(),
      )
        ? w.toUpperCase()
        : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(" ");
}

const WRITE_TOOLS = new Set([
  "report_create",
  "platform_create_deal_draft",
  "platform_custody_verify_rely",
  "platform_submit_loi",
]);

const OPEN_WORLD_TOOLS = new Set([
  "cre_coverage",
  "cre_search_parcels",
  "cre_get_parcel_dossier",
  "cre_find_comps",
  "cre_owner_portfolio",
  "cre_market_analytics",
  "cre_raw_source_row",
  "cre_verify_exchange_package",
  "platform_stakeholder_overview",
  "platform_broker_workspace",
  "platform_create_deal_draft",
  "platform_owner_portfolio",
  "platform_custody_list",
  "platform_custody_verify_rely",
  "platform_submit_loi",
  "platform_broker_analytics",
  "platform_owner_executive_hub",
  "platform_tenant_disputes",
  "platform_factlot_db_lookup",
  "platform_growth_summary",
  "platform_founder_alerts",
]);

export function annotateTool(raw: {
  name: string;
  title?: string;
  description: string;
  inputSchema: Json;
  outputSchema?: Json;
}): ConformantMcpTool {
  const title = raw.title?.trim() || humanizeToolTitle(raw.name);
  const isWrite = WRITE_TOOLS.has(raw.name);
  const openWorld = OPEN_WORLD_TOOLS.has(raw.name);
  return {
    name: raw.name,
    title,
    description: raw.description,
    inputSchema: portableInputSchema(raw.inputSchema),
    ...(raw.outputSchema ? { outputSchema: raw.outputSchema } : {}),
    annotations: {
      title,
      readOnlyHint: !isWrite,
      destructiveHint: false,
      idempotentHint: !isWrite,
      openWorldHint: openWorld,
    },
  };
}

export const SEARCH_TOOL_DEF: ConformantMcpTool = {
  name: "search",
  title: "Search FactLot CRE tools and documentation",
  description:
    "Search the FactLot Unified CRE OS tool catalog (calculators, public-record parcel queries, Texas tax protest rules, RFC 6962 custody, and 10-stakeholder OS tools). Returns citable tool IDs for use with fetch.",
  inputSchema: {
    type: "object",
    required: ["query"],
    properties: {
      query: {
        type: "string",
        description: "Keywords describing the CRE calculation, parcel lookup, or workflow.",
      },
    },
  },
  outputSchema: {
    type: "object",
    required: ["results"],
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "title", "url"],
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            url: { type: "string" },
          },
        },
      },
    },
  },
  annotations: {
    title: "Search FactLot CRE tools and documentation",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export const FETCH_TOOL_DEF: ConformantMcpTool = {
  name: "fetch",
  title: "Fetch a FactLot CRE tool specification",
  description:
    "Retrieve the complete specification, input schema, and usage guidance for a FactLot item returned by search (e.g. 'tool:calc_debt_sizing').",
  inputSchema: {
    type: "object",
    required: ["id"],
    properties: {
      id: {
        type: "string",
        description: "Item identifier returned by search (e.g. 'tool:calc_debt_sizing').",
      },
    },
  },
  outputSchema: {
    type: "object",
    required: ["id", "title", "text", "url"],
    properties: {
      id: { type: "string" },
      title: { type: "string" },
      text: { type: "string" },
      url: { type: "string" },
      metadata: { type: "object" },
    },
  },
  annotations: {
    title: "Fetch a FactLot CRE tool specification",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export function runSearchTool(
  allTools: readonly ConformantMcpTool[],
  query: string,
  baseUrl: string,
): { results: Array<{ id: string; title: string; url: string }> } {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
  const scored = allTools
    .filter((t) => t.name !== "search" && t.name !== "fetch")
    .map((t) => {
      const hay = `${t.name} ${t.title} ${t.description}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (t.name.toLowerCase().includes(tok)) score += 4;
        if (t.title.toLowerCase().includes(tok)) score += 3;
        if (hay.includes(tok)) score += 1;
      }
      return { tool: t, score };
    })
    .filter((x) => (tokens.length === 0 ? true : x.score > 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);

  const chosen = scored.length > 0 ? scored.map((s) => s.tool) : allTools.slice(0, 8);
  return {
    results: chosen.map((t) => ({
      id: `tool:${t.name}`,
      title: `${t.title} (${t.name})`,
      url: `https://factlot.com/connect/#${encodeURIComponent(t.name)}`,
    })),
  };
}

export function runFetchTool(
  allTools: readonly ConformantMcpTool[],
  rawId: string,
  baseUrl: string,
): { id: string; title: string; text: string; url: string; metadata: Json } {
  const cleanName = rawId.trim().replace(/^tool:/, "");
  const found = allTools.find((t) => t.name === cleanName);
  if (!found) {
    throw new StructuredToolError({
      error: "NotFound",
      message: `No FactLot tool found for id '${rawId}'. Call search first.`,
      issues: [{ path: "id", message: `Unknown item id: ${rawId}` }],
    });
  }
  const text = [
    `# ${found.title} (\`${found.name}\`)`,
    "",
    found.description,
    "",
    `REST endpoint: POST ${baseUrl}/tools/${found.name}`,
    `MCP endpoint: POST ${baseUrl}/mcp`,
    `Read-only: ${found.annotations.readOnlyHint}`,
    "",
    "## Input Schema",
    "```json",
    JSON.stringify(found.inputSchema, null, 2),
    "```",
  ].join("\n");
  return {
    id: `tool:${found.name}`,
    title: `${found.title} (${found.name})`,
    text,
    url: `https://factlot.com/connect/#${encodeURIComponent(found.name)}`,
    metadata: {
      tool: found.name,
      read_only: found.annotations.readOnlyHint,
      rest_path: `/tools/${found.name}`,
    },
  };
}

/** Curated <=30 tools for OpenAI Custom GPT Actions (excludes internal founder alert endpoint). */
export const OS_GPT_ACTIONS_TOOLS: readonly string[] = [
  "cre_search_parcels",
  "cre_get_parcel_dossier",
  "cre_find_comps",
  "cre_owner_portfolio",
  "cre_market_analytics",
  "platform_stakeholder_overview",
  "platform_owner_executive_hub",
  "platform_owner_portfolio",
  "platform_broker_workspace",
  "platform_broker_analytics",
  "platform_custody_list",
  "platform_tenant_disputes",
  "platform_packets_list",
  "platform_packet_open",
  "calc_rent_schedule",
  "calc_net_effective_rent",
  "calc_compare_proposals",
  "calc_cam_reconciliation",
  "calc_walt",
  "calc_debt_sizing",
  "calc_amortization_schedule",
  "calc_npv",
  "calc_irr",
  "calc_dcf_pro_forma",
  "calc_direct_cap",
  "calc_equity_waterfall",
  "calc_exchange_1031",
  "calc_tx_unequal_appraisal",
];

/** Curated <=11 tools for Amazon Bedrock Agents default quota. */
export const OS_BEDROCK_AGENT_TOOLS: readonly string[] = [
  "cre_search_parcels",
  "cre_get_parcel_dossier",
  "cre_find_comps",
  "platform_owner_executive_hub",
  "platform_broker_workspace",
  "calc_debt_sizing",
  "calc_rent_schedule",
  "calc_net_effective_rent",
  "calc_cam_reconciliation",
  "calc_irr",
  "rules_tx_property_tax_protest_deadline",
];

const AUTH_REQUIRED_TOOLS = new Set(["platform_founder_alerts"]);

export function buildTypedToolResultSchema(toolName: string): Json {
  if (toolName === "cre_search_parcels") {
    return {
      type: "object",
      required: ["count", "parcels"],
      properties: {
        count: { type: "integer", minimum: 0 },
        parcels: {
          type: "array",
          items: {
            type: "object",
            required: ["record_id", "state_fips", "county_fips", "owner_withheld"],
            properties: {
              record_id: { type: "string", description: "Stable par_* Crockford Record ID." },
              state_fips: { type: "string" },
              usps: { type: "string" },
              county_fips: { type: "string" },
              county_name: { type: "string" },
              apn: { type: "string" },
              address: { type: "string" },
              city: { type: "string" },
              zip: { type: "string" },
              property_type: { type: "string" },
              owner_name: { type: "string", description: "Entity owner name, or omitted/null when owner_withheld is true." },
              owner_withheld: { type: "boolean" },
              building_area_sf: { type: "number" },
              land_area_sf: { type: "number" },
              year_built: { type: "integer" },
              latest_value: { type: "number" },
              latest_value_type: { type: "string" },
              latest_value_year: { type: "integer" },
              value_per_sf: { type: "number" },
            },
          },
        },
      },
    };
  }
  if (toolName === "cre_get_parcel_dossier") {
    return {
      type: "object",
      required: ["found"],
      properties: {
        found: { type: "boolean" },
        record_id: { type: "string" },
        parcel: {
          type: "object",
          properties: {
            apn: { type: "string" },
            address: { type: "string" },
            city: { type: "string" },
            zip: { type: "string" },
            property_type: { type: "string" },
            building_area_sf: { type: "number" },
            land_area_sf: { type: "number" },
            year_built: { type: "integer" },
            latest_value: { type: "number" },
            owner_withheld: { type: "boolean" },
            owner_name: { type: "string" },
          },
        },
        values: {
          type: "array",
          items: {
            type: "object",
            properties: {
              tax_year: { type: "integer" },
              value_type: { type: "string" },
              land: { type: "number" },
              improvement: { type: "number" },
              total: { type: "number" },
            },
          },
        },
      },
    };
  }
  if (toolName === "cre_find_comps") {
    return {
      type: "object",
      required: ["subject", "benchmarks", "comps", "notice"],
      properties: {
        subject: {
          type: "object",
          required: ["record_id", "property_type", "building_area_sf"],
          properties: {
            record_id: { type: "string" },
            address: { type: "string" },
            city: { type: "string" },
            zip: { type: "string" },
            property_type: { type: "string" },
            building_area_sf: { type: "number" },
            year_built: { type: "integer" },
            latest_value: { type: "number" },
            value_per_sf: { type: "number" },
          },
        },
        benchmarks: {
          type: "object",
          required: ["comp_count", "median_per_sf"],
          properties: {
            comp_count: { type: "integer" },
            p25_per_sf: { type: "number" },
            median_per_sf: { type: "number" },
            p75_per_sf: { type: "number" },
            implied_value_at_median: { type: "number" },
            delta_vs_median: { type: "number" },
          },
        },
        comps: {
          type: "array",
          items: {
            type: "object",
            required: ["record_id", "building_area_sf", "latest_value", "value_per_sf"],
            properties: {
              record_id: { type: "string" },
              apn: { type: "string" },
              address: { type: "string" },
              city: { type: "string" },
              zip: { type: "string" },
              property_type: { type: "string" },
              building_area_sf: { type: "number" },
              year_built: { type: "integer" },
              latest_value: { type: "number" },
              value_per_sf: { type: "number" },
              similarity_score: { type: "number" },
              match_factors: { type: "object" },
            },
          },
        },
        data_scope_caveat: { type: "string" },
        notice: { type: "string" },
      },
    };
  }
  if (toolName === "cre_market_analytics") {
    return {
      type: "object",
      required: ["state_fips", "totals", "by_property_type"],
      properties: {
        state_fips: { type: "string" },
        county_fips: { type: "string" },
        totals: {
          type: "object",
          required: ["parcels", "total_value", "total_building_sf"],
          properties: {
            parcels: { type: "integer" },
            total_value: { type: "number" },
            total_building_sf: { type: "number" },
          },
        },
        by_property_type: {
          type: "array",
          items: {
            type: "object",
            required: ["property_type", "parcels", "total_value"],
            properties: {
              property_type: { type: "string" },
              parcels: { type: "integer" },
              total_value: { type: "number" },
              total_building_sf: { type: "number" },
              median_per_sf: { type: "number" },
            },
          },
        },
      },
    };
  }
  if (toolName === "cre_owner_portfolio") {
    return {
      type: "object",
      required: ["count", "total_value", "total_building_sf", "parcels"],
      properties: {
        count: { type: "integer" },
        total_value: { type: "number" },
        total_building_sf: { type: "number" },
        parcels: { type: "array", items: { type: "object" } },
      },
    };
  }
  if (toolName === "report_create") {
    return {
      type: "object",
      required: ["filename", "content_type", "bytes", "sha256", "base64", "deterministic"],
      properties: {
        filename: { type: "string" },
        content_type: { type: "string" },
        bytes: { type: "integer" },
        sha256: { type: "string" },
        base64: { type: "string" },
        deterministic: { type: "boolean" },
      },
    };
  }
  if (toolName.startsWith("calc_") || toolName.startsWith("rules_") || toolName.startsWith("lease_")) {
    return {
      type: "object",
      required: ["formula", "value", "warnings"],
      properties: {
        formula: { type: "string", description: "Versioned deterministic formula identifier (e.g. calc.debt_sizing@1)." },
        value: { type: "object", description: "Computed numerical figures and schedules." },
        warnings: { type: "array", items: { type: "string" } },
        steps: { type: "array", items: { type: "object" } },
      },
    };
  }
  if (toolName.startsWith("id_")) {
    return {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Canonical fl:* identifier or URN." },
        components: { type: "object" },
      },
    };
  }
  if (toolName === "platform_packet_open") {
    return {
      type: "object",
      required: ["ok", "packet", "version", "nda_locked"],
      properties: {
        ok: { type: "boolean" },
        signing_model: { type: "string" },
        sender_public_key: { type: "string" },
        nda_locked: { type: "boolean" },
        packet: {
          type: "object",
          required: ["id", "org_name", "packet_type", "title", "current_version"],
          properties: {
            id: { type: "string" },
            org_id: { type: "string" },
            org_name: { type: "string" },
            packet_type: { type: "string" },
            title: { type: "string" },
            current_version: { type: "integer" },
            status: { type: "string" },
          },
        },
        version: {
          type: "object",
          required: ["version", "merkle_root", "package_digest", "envelope_digest"],
          properties: {
            version: { type: "integer" },
            as_of_date: { type: "string" },
            purpose_text: { type: "string" },
            merkle_root: { type: "string" },
            package_digest: { type: "string" },
            envelope_digest: { type: "string" },
            fact_labels: { type: "array", items: { type: "object" } },
          },
        },
      },
    };
  }
  if (toolName.startsWith("platform_")) {
    return {
      type: "object",
      required: ["ok"],
      properties: {
        ok: { type: "boolean" },
      },
    };
  }
  return {
    type: "object",
    description: `Structured result payload for ${toolName}.`,
    properties: {
      valid: { type: "boolean" },
      format: { type: "string" },
    },
  };
}

export function buildOpenApiDocument(
  allTools: readonly ConformantMcpTool[],
  opts: {
    version: "3.0.0" | "3.1.0";
    serverUrl: string;
    profile?: "bedrock";
    operations?: "gpt_actions" | "bedrock" | "all";
  },
): Json {
  const isBedrock = opts.version === "3.0.0" && opts.profile === "bedrock";
  const mode = opts.operations ?? (isBedrock ? "bedrock" : opts.version === "3.0.0" ? "gpt_actions" : "all");
  const convert =
    opts.version === "3.0.0"
      ? isBedrock
        ? toBedrockSchema
        : toOpenApi30Schema
      : (s: unknown) => s as Json;

  const allowNames =
    mode === "gpt_actions"
      ? new Set(OS_GPT_ACTIONS_TOOLS)
      : mode === "bedrock"
        ? new Set(OS_BEDROCK_AGENT_TOOLS)
        : null;

  const selected = allTools.filter(
    (t) => t.name !== "search" && t.name !== "fetch" && (!allowNames || allowNames.has(t.name)),
  );

  const paths: Json = {};
  for (const t of selected) {
    const desc = mode === "gpt_actions" ? shortenDescription(t.description, 300) : t.description;
    const summary = shortenDescription(t.title, 300);
    const requiresAuth = AUTH_REQUIRED_TOOLS.has(t.name);
    const opSecurity = requiresAuth
      ? [{ FactLotApiKey: [] }, { BearerAuth: [] }]
      : [{}, { FactLotApiKey: [] }, { BearerAuth: [] }];
    const responseEnvelopeSchema = convert({
      type: "object",
      required: ["ok", "tool", "result"],
      properties: {
        ok: { type: "boolean" },
        tool: { type: "string" },
        result: buildTypedToolResultSchema(t.name),
      },
    });

    paths[`/tools/${t.name}`] = {
      post: {
        operationId: t.name,
        summary,
        description: desc || summary,
        "x-openai-isConsequential": !t.annotations.readOnlyHint,
        ...(isBedrock ? {} : { security: opSecurity }),
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: convert(t.inputSchema),
            },
          },
        },
        responses: {
          "200": {
            description: `Typed execution result for ${t.name}.`,
            content: {
              "application/json": {
                schema: responseEnvelopeSchema,
              },
            },
          },
          "400": {
            description: "Validation or tool execution error.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok", "error"],
                  properties: {
                    ok: { type: "boolean" },
                    tool: { type: "string" },
                    error: { type: "string" },
                    message: { type: "string" },
                  },
                },
              },
            },
          },
          "401": {
            description: "Authentication required or invalid API key / Bearer token.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok", "error"],
                  properties: {
                    ok: { type: "boolean" },
                    error: { type: "string" },
                    message: { type: "string" },
                  },
                },
              },
            },
          },
          "429": {
            description: "Rate limit or monthly API circuit-breaker quota exceeded.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok", "error"],
                  properties: {
                    ok: { type: "boolean" },
                    error: { type: "string" },
                    retry_after_seconds: { type: "integer" },
                  },
                },
              },
            },
          },
        },
      },
    };
  }

  return {
    openapi: opts.version,
    info: {
      title: "FactLot Unified CRE AI OS API",
      version: "2.0.0",
      description:
        `Agent-first Commercial Real Estate operating system exposing ${selected.length} typed operations over 1,099,275 verified US commercial parcels across 87 hosted counties (including 323,785 Texas parcels across 18 counties and 87,717 in Harris County HCAD), deterministic CRE calculators, sender-key Sealed FactLot Packets, and 10-stakeholder OS workflows.`,
    },
    servers: [{ url: opts.serverUrl }],
    ...(isBedrock
      ? {}
      : {
          components: {
            securitySchemes: {
              FactLotApiKey: {
                type: "apiKey",
                in: "header",
                name: "X-FactLot-Api-Key",
                description:
                  "FactLot API key (fl_live_*) for metered quota (5,000–50,000+ calls/mo) and authenticated workspace tools. Public calculators and AI-cleared public records also allow anonymous free-tier access (60 req/min/IP).",
              },
              BearerAuth: {
                type: "http",
                scheme: "bearer",
                bearerFormat: "JWT",
                description:
                  "Firebase RS256 ID token or OAuth 2.1 access token for multi-tenant RLS workspace operations.",
              },
            },
          },
          security: [{}, { FactLotApiKey: [] }, { BearerAuth: [] }],
        }),
    paths,
  };
}

export class StructuredToolError extends Error {
  readonly payload: { error: string; message: string; issues: Array<{ path: string; message: string }> };

  constructor(payload: { error?: string; message?: string; issues?: Array<{ path: string; message: string }> }) {
    super(payload.message ?? payload.error ?? "Tool error");
    this.name = "StructuredToolError";
    this.payload = {
      error: payload.error ?? "InputError",
      message: payload.message ?? "Invalid tool input",
      issues: Array.isArray(payload.issues)
        ? payload.issues
        : [{ path: "", message: payload.message ?? "Invalid tool input" }],
    };
  }
}
