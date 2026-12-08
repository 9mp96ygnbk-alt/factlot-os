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
  | "owner.approvals.sign"
  | "owner.underwriting.calc"
  | "packet.draft"
  | "packet.seal"
  | "packet.approve"
  | "packet.send"
  | "packet.recall"
  | "packet.respond"
  | "packet.verify"
  | "packet.rely"
  | "exchange.prepare"
  | "exchange.send"
  | "exchange.respond"
  | "exchange.rely";

export type PacketType =
  | "listing_pitch"
  | "tenant_comparison"
  | "owner_review_portfolio"
  | "owner_review_tax"
  | "offering_package"
  | "estoppel"
  | "rent_roll"
  | "rent_statement"
  | "cam_reconciliation"
  | "tax_evidence";

export const PACKET_TYPES: readonly PacketType[] = [
  "listing_pitch",
  "tenant_comparison",
  "owner_review_portfolio",
  "owner_review_tax",
  "offering_package",
  "estoppel",
  "rent_roll",
  "rent_statement",
  "cam_reconciliation",
  "tax_evidence",
] as const;

/**
 * Packet Action Matrix (Red Team Section 5.1):
 *  - draft: who can create/edit a draft version of this packet type
 *  - seal:  who can seal a version (or submit for approval if requiresApprovalForRole)
 *  - send:  who can release recipient links directly without extra approval
 *  - approve: who can approve a packet sealed by an agent or drafted by a PM
 */
export const PACKET_ROLE_MATRIX: Record<
  PacketType,
  {
    draft: readonly StakeholderRole[];
    seal: readonly StakeholderRole[];
    send: readonly StakeholderRole[];
    approve: readonly StakeholderRole[];
  }
> = {
  listing_pitch: {
    draft: ["broker", "agent", "assistant"],
    seal: ["broker", "agent"],
    send: ["broker", "agent"],
    approve: ["broker"],
  },
  tenant_comparison: {
    draft: ["broker", "agent", "assistant"],
    seal: ["broker", "agent"],
    send: ["broker", "agent"],
    approve: ["broker"],
  },
  owner_review_portfolio: {
    draft: ["broker", "agent", "assistant"],
    seal: ["broker", "agent"],
    send: ["broker", "agent"],
    approve: ["broker"],
  },
  owner_review_tax: {
    draft: ["broker", "agent", "assistant", "tax_consultant"],
    seal: ["broker", "agent", "tax_consultant"],
    send: ["broker", "agent", "tax_consultant"],
    approve: ["broker", "owner"],
  },
  offering_package: {
    draft: ["broker", "agent", "assistant"],
    seal: ["broker", "agent"],
    send: ["broker"], // Agent can draft/seal into review, Managing Broker must approve & send!
    approve: ["broker", "owner"],
  },
  estoppel: {
    draft: ["owner", "pm"],
    seal: ["owner"], // PM drafts only; Owner seals & sends so Tenant confirms!
    send: ["owner"],
    approve: ["owner"],
  },
  rent_roll: {
    draft: ["owner", "pm"],
    seal: ["owner"], // PM drafts; Owner signs/seals & sends!
    send: ["owner"],
    approve: ["owner"],
  },
  rent_statement: {
    draft: ["owner", "pm"],
    seal: ["owner", "pm"],
    send: ["owner", "pm"],
    approve: ["owner"],
  },
  cam_reconciliation: {
    draft: ["owner", "pm"],
    seal: ["owner", "pm"],
    send: ["owner", "pm"],
    approve: ["owner"],
  },
  tax_evidence: {
    draft: ["tax_consultant", "owner"],
    seal: ["tax_consultant"],
    send: ["tax_consultant"],
    approve: ["owner"],
  },
};

export function canRolePerformPacketAction(
  role: StakeholderRole,
  packetType: PacketType,
  action: "draft" | "seal" | "send" | "approve",
): boolean {
  const rule = PACKET_ROLE_MATRIX[packetType];
  if (!rule) return false;
  return rule[action].includes(role);
}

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
    "owner.underwriting.calc",
    "packet.draft",
    "packet.seal",
    "packet.approve",
    "packet.send",
    "packet.recall",
    "packet.respond",
    "packet.verify",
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
    "crm.esign.prepare",
    "crm.esign.send",
    "owner.underwriting.calc",
    "packet.draft",
    "packet.seal",
    "packet.send",
    "packet.respond",
    "packet.verify",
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
    "packet.draft",
    "packet.verify",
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
    "owner.approvals.sign",
    "owner.underwriting.calc",
    "crm.agent.draft",
    "crm.agent.approve",
    "packet.draft",
    "packet.seal",
    "packet.approve",
    "packet.send",
    "packet.recall",
    "packet.respond",
    "packet.verify",
    "packet.rely",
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
    "packet.draft",
    "packet.seal",
    "packet.send",
    "packet.verify",
    "exchange.prepare",
  ],
  tenant: ["record.read", "packet.respond", "packet.verify", "exchange.respond"],
  lender: ["record.read", "record.comps", "owner.underwriting.calc", "packet.verify", "packet.rely", "exchange.rely"],
  tax_consultant: [
    "record.read",
    "record.comps",
    "owner.underwriting.calc",
    "packet.draft",
    "packet.seal",
    "packet.send",
    "packet.verify",
    "exchange.prepare",
  ],
  attorney: ["record.read", "packet.verify", "packet.rely", "packet.respond", "exchange.prepare", "exchange.rely"],
  investor: [
    "record.read",
    "record.comps",
    "owner.underwriting.calc",
    "packet.verify",
    "packet.rely",
    "packet.respond",
    "exchange.rely",
  ],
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
