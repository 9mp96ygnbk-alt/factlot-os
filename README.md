# FactLot OS — AI-Agent-Native Commercial Real Estate Operating System

[![License: FSL 1.1-Apache-2.0](https://img.shields.io/badge/License-FSL_1.1--Apache--2.0-gold.svg)](./LICENSE)

**FactLot OS** is Layer 2 of the FactLot open-core CRE architecture: a complete, multi-tenant, PostgreSQL 17 Row-Level Security (`FORCE RLS`) Commercial Real Estate Operating System engineered from the ground up for **AI agents and all 10 CRE stakeholders**.

## What Is Included

- **Broker Deal OS & Public Website CMS:** Kanban deal pipeline, 0058 commission cap engine, TREC compliance guardrails, team/agent directory, live visitor & AI-crawler analytics (`GPTBot`, `ClaudeBot`, `PerplexityBot`), and per-brokerage AI-native feeds (`llms.txt`, `facts.json`, Schema.org JSON-LD, Google A2A `agent.json`, XML sitemap).
- **Owner Executive Hub ("Served Dinner"):** Authorized signers, dual-signer approvals (`>$50K`), 4 live cross-stakeholder trackers (Refinance, Quarterly Reporting, Expense Dispute, TX Tax Season), 1-click "Into the Weeds" source proof drawer, package recall with mandatory reason, and downloadable `.ics` / `.csv` exports.
- **10-Stakeholder Interconnected Workflows:** Strictly isolated single-tenant portal, PM vendor COI hard-gate, finding-by-finding CAM disputes + estoppel waiver safeguard (`HTTP 409`), Tenant → Broker space requirements, Broker Confidential OM NDA & `>$10M` approval gates, Texas Tax Code §41.43/§42.26 unequal appraisal workbench, and RFC 6962 Merkle custody verification.
- **API Key Metering, Stripe Billing & 2+ Domain PQL Founder Alerts:** SHA-256 `fl_live_*` API keys, atomic Postgres metering with hard `HTTP 429` circuit breakers, Stripe Checkout & HMAC-SHA256 webhooks (`Solo Pro $149/mo`, `Developer API $49–$199/mo`), and automatic Founder PQL alerts whenever 2+ emails from the same brokerage domain join.
- **Unified MCP & Executable Google A2A Server (`services/ai-mcp`):** 68 live operational & deterministic CRE tools + natural-language `POST /a2a` routing.

## Quickstart (Local Docker or Node 22+)

```bash
cp .env.example .env
pnpm install
pnpm build
pnpm test

# Spin up PostgreSQL 17 + platform-api + ai-mcp locally
docker compose up --build
```

## License & Architecture

- **Layer 1 (`factlot-core`, Apache 2.0):** Canonical `fl:*` IDs, deterministic CRE calculators, RFC 6962 proofs, zero-LLM reports, and `@factlot/mcp` — https://github.com/9mp96ygnbk-alt/factlot-core
- **Layer 2 (`factlot-os`, FSL 1.1-Apache-2.0 — this repo):** Free to self-host, modify, and run inside your own brokerage or real estate portfolio; automatically converts to Apache 2.0 two years after each release; restricts competing hosted SaaS resale. See [LICENSE](./LICENSE).
- **Layer 3 (FactLot Cloud — Private):** Proprietary national public-record ingestion pipelines, hosted multi-county appraisal backbone, custody network, and managed cloud infrastructure — https://factlot.com
