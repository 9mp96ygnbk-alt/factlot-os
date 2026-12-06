/**
 * 10-Stakeholder CRE RBAC Matrix & Greater Houston MSA Constants.
 * Wave 1 focuses on Brokers/Agents/Assistants & Commercial Owners, while schema & RBAC
 * natively support all 10 CRE stakeholders from Day 1.
 */
export const STAKEHOLDER_ROLES = [
  "broker",
  "agent",
  "assistant",
  "owner",
  "pm",
  "tenant",
  "lender",
  "tax_consultant",
  "attorney",
  "investor",
] as const;

export type StakeholderRole = (typeof STAKEHOLDER_ROLES)[number];

export const ORG_KINDS = [
  "brokerage",
  "owner_operator",
  "property_manager",
  "tenant_org",
  "lender",
  "tax_firm",
  "law_firm",
  "investor_fund",
] as const;

export type OrgKind = (typeof ORG_KINDS)[number];

export type Permission =
  | "record.read"
  | "record.comps"
  | "crm.deals.read"
  | "crm.deals.write"
  | "crm.deals.fees_view"
  | "crm.deals.gate_override"
  | "crm.listings.draft"
  | "crm.listings.publish"
  | "crm.kits.edit"
  | "crm.kits.approve"
  | "crm.commissions.manage"
  | "crm.agent.draft"
  | "crm.agent.approve"
  | "crm.esign.prepare"
  | "crm.esign.send"
  | "crm.settings.manage"
  | "owner.portfolio.read"
  | "owner.portfolio.write"
  | "owner.rent_ledger.read"
  | "owner.rent_ledger.write"
  | "owner.rent_ledger.certify"
  | "owner.underwriting.calc"
  | "exchange.prepare"
  | "exchange.send"
  | "exchange.respond"
  | "exchange.rely";

export const ROLE_PERMISSIONS: Record<StakeholderRole, readonly Permission[]> = {
  broker: [
    "record.read",
    "record.comps",
    "crm.deals.read",
    "crm.deals.write",
    "crm.deals.fees_view",
    "crm.deals.gate_override",
    "crm.listings.draft",
    "crm.listings.publish",
    "crm.kits.edit",
    "crm.kits.approve",
    "crm.commissions.manage",
    "crm.agent.draft",
    "crm.agent.approve",
    "crm.esign.prepare",
    "crm.esign.send",
    "crm.settings.manage",
    "owner.portfolio.read",
    "owner.rent_ledger.read",
    "owner.underwriting.calc",
    "exchange.prepare",
    "exchange.send",
  ],
  agent: [
    "record.read",
    "record.comps",
    "crm.deals.read",
    "crm.deals.write",
    "crm.listings.draft",
    "crm.kits.edit",
    "crm.agent.draft",
    "crm.agent.approve",
    "crm.esign.prepare",
    "crm.esign.send",
    "owner.underwriting.calc",
    "exchange.prepare",
    "exchange.send",
  ],
  assistant: [
    "record.read",
    "record.comps",
    "crm.deals.read",
    "crm.listings.draft",
    "crm.kits.edit",
    "crm.agent.draft",
    "crm.esign.prepare",
    "exchange.prepare",
  ],
  owner: [
    "record.read",
    "record.comps",
    "owner.portfolio.read",
    "owner.portfolio.write",
    "owner.rent_ledger.read",
    "owner.rent_ledger.write",
    "owner.rent_ledger.certify",
    "owner.underwriting.calc",
    "crm.agent.draft",
    "crm.agent.approve",
    "exchange.prepare",
    "exchange.send",
    "exchange.rely",
  ],
  pm: [
    "record.read",
    "owner.portfolio.read",
    "owner.rent_ledger.read",
    "owner.rent_ledger.write",
    "crm.agent.draft",
    "exchange.prepare",
  ],
  tenant: ["record.read", "exchange.respond"],
  lender: ["record.read", "record.comps", "owner.underwriting.calc", "exchange.rely"],
  tax_consultant: ["record.read", "record.comps", "owner.underwriting.calc", "exchange.prepare"],
  attorney: ["record.read", "exchange.prepare", "exchange.rely"],
  investor: ["record.read", "record.comps", "owner.underwriting.calc", "exchange.rely"],
};

export function hasPermission(role: StakeholderRole, perm: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(perm);
}

export function isBrokerageStaff(role: StakeholderRole): boolean {
  return role === "broker" || role === "agent" || role === "assistant";
}

export function isOwnerDesk(role: StakeholderRole): boolean {
  return role === "owner" || role === "pm" || role === "investor";
}

/** Greater Houston–The Woodlands–Sugar Land 9-County MSA (TX state FIPS 48). */
export const HOUSTON_MSA_COUNTIES = [
  { stateFips: "48", countyFips: "201", name: "Harris", slug: "harris" },
  { stateFips: "48", countyFips: "157", name: "Fort Bend", slug: "fort-bend" },
  { stateFips: "48", countyFips: "339", name: "Montgomery", slug: "montgomery" },
  { stateFips: "48", countyFips: "039", name: "Brazoria", slug: "brazoria" },
  { stateFips: "48", countyFips: "167", name: "Galveston", slug: "galveston" },
  { stateFips: "48", countyFips: "291", name: "Liberty", slug: "liberty" },
  { stateFips: "48", countyFips: "473", name: "Waller", slug: "waller" },
  { stateFips: "48", countyFips: "071", name: "Chambers", slug: "chambers" },
  { stateFips: "48", countyFips: "015", name: "Austin", slug: "austin" },
] as const;

export const HOUSTON_MSA_COUNTY_FIPS = new Set<string>(
  HOUSTON_MSA_COUNTIES.map((c) => c.countyFips),
);
