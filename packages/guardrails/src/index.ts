/**
 * Role-Aware CRE Compliance Guardrails & Untruncated Prompt-Injection Draft Flags.
 *
 * Fixes Dec 2 audit High finding #3: NEVER pre-slice candidate arrays before comparing
 * against CRM/known allow-lists; evaluate every extracted candidate and only cap the
 * returned display list AFTER identifying unknown/ungrounded items.
 */
import type { StakeholderRole } from "@factlot-platform/contracts";

/**
 * Verbatim TREC mandatory disclaimer required in >= 12-point type on any written
 * Broker Price Opinion (BPO) or Comparative Market Analysis (CMA) under 22 TAC §535.17(c).
 */
export const TREC_BPO_CMA_STATEMENT =
  "This represents an estimated sale price for this property. It is not the same as the opinion of value in an appraisal developed by a licensed appraiser under the Uniform Standards of Professional Appraisal Practice.";

export const STATUTORY_NOTICES = {
  trecBpoCma: TREC_BPO_CMA_STATEMENT,
  texasBenchmark:
    "Public-record benchmark and deterministic arithmetic only. Not an appraisal, opinion of market value, or legal/tax advice.",
  texasTaxProtest:
    "Information and statutory arithmetic only under Texas Tax Code. FactLot is not a property tax consultant (Texas Occ. Code Ch. 1152) and does not file protests or represent owners.",
  brokerageCopy:
    "Figures shown are as stated in cited source documents or public records; verify independently before relying.",
} as const;

export type CopySurface =
  | "public_listing"
  | "broker_client_copy"
  | "broker_internal"
  | "owner_desk"
  | "custody_exchange"
  | "packet_envelope";

const ALWAYS_BLOCKED_VALUATION_PATTERNS: RegExp[] = [
  /\b(?:opinion of (?:market )?value|fair market value is)\b/i,
  /\b(?:this|the|our)\s+(?:appraisal|valuation)\b/i,
  /\b(?:worth|valued at)\s+\$?\d/i,
  /\b(?:over-?assessed|under-?assessed|over-?valued|under-?valued)\b/i,
  /\b(?:guaranteed|risk-?free)\s+(?:\d+(?:\.\d+)?%?\s+)?(?:annual\s+)?(?:roi|return|returns|yield|irr|profit|appreciation|investment)\b/i,
  // Spanish equivalents
  /\b(?:opinión de valor|avalúo|valor de mercado es|sobrevalorad[oa]|subvalorad[oa]|retorno garantizado)\b/i,
];

const BPO_WITHOUT_TREC_NOTICE_PATTERN = /\b(?:broker price opinion|bpo\b)\b/i;

const TAX_ADVICE_PATTERNS: RegExp[] = [
  /\b(?:you should|we recommend|we advise)\s+(?:protest|appeal|file|contest|challenge|deduct|defer|execute a 1031)\b/i,
  /\b(?:worth protesting|strong (?:protest|appeal) case|likely to win (?:your|the) protest)\b/i,
  /\b(?:guaranteed|expected|projected)\s+tax\s+savings?\b/i,
  /\b(?:tax advice|legal advice|1031 exchange advice)\b/i,
  // Spanish equivalents
  /\b(?:debería protestar|recomendamos protestar|asesoría fiscal|consejo legal)\b/i,
];

const ADVICE_PATTERNS: RegExp[] = [
  /\byou should\b/i,
  /\b(?:we|i)\s+(?:strongly\s+)?(?:recommend|advise|urge)\b/i,
  /\bbest\s+(?:course|option)\b/i,
];

export interface GuardIssue {
  code: "VALUATION_CLAIM" | "TAX_ADVICE" | "UNQUALIFIED_ADVICE";
  match: string;
  severity: "block" | "warn";
  message: string;
}

export interface GuardResult {
  allowed: boolean;
  issues: GuardIssue[];
  requiredNotice: string | null;
}

export function normalizeText(input: string): string {
  return input.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "");
}

/**
 * Evaluates text against role-aware and surface-aware CRE compliance rules:
 * - `public_listing` and `broker_client_copy`: hard-block valuation & tax-advice language.
 * - `owner_desk` and `broker_internal`: allow deterministic arithmetic & benchmarks,
 *   warn on advice phrasing, and attach the required statutory notice.
 */
export function evaluateCopyGuard(
  text: string,
  opts: { role: StakeholderRole; surface: CopySurface; isTexasTax?: boolean; hasTrecBpoNotice?: boolean },
): GuardResult {
  const rawNorm = normalizeText(text);
  const hasVerbatimTrecBpo =
    Boolean(opts.hasTrecBpoNotice) || rawNorm.includes(TREC_BPO_CMA_STATEMENT);
  // Strip the verbatim TREC 22 TAC §535.17(c) disclaimer before checking patterns,
  // because the statutory disclaimer itself contains "opinion of value in an appraisal".
  const norm = rawNorm.split(TREC_BPO_CMA_STATEMENT).join(" ");

  const issues: GuardIssue[] = [];
  const strictBrokerSurface =
    opts.surface === "public_listing" ||
    opts.surface === "broker_client_copy" ||
    opts.surface === "packet_envelope";

  for (const re of ALWAYS_BLOCKED_VALUATION_PATTERNS) {
    const m = re.exec(norm);
    if (m) {
      issues.push({
        code: "VALUATION_CLAIM",
        match: m[0],
        severity: strictBrokerSurface ? "block" : "warn",
        message: "Avoid stating an appraisal or opinion of value; cite public-record figures or arithmetic inputs instead.",
      });
    }
  }

  const bpoMatch = BPO_WITHOUT_TREC_NOTICE_PATTERN.exec(norm);
  if (bpoMatch) {
    const allowLawfulBpo =
      hasVerbatimTrecBpo &&
      opts.surface !== "public_listing" &&
      (opts.role === "broker" || opts.role === "agent" || opts.role === "assistant");
    if (!allowLawfulBpo) {
      issues.push({
        code: "VALUATION_CLAIM",
        match: bpoMatch[0],
        severity: strictBrokerSurface ? "block" : "warn",
        message:
          opts.surface === "public_listing"
            ? "Do not advertise a Broker Price Opinion (BPO) on a public listing."
            : "Under 22 TAC §535.17, a written Broker Price Opinion (BPO) or CMA requires TREC's verbatim mandatory disclaimer.",
      });
    }
  }

  for (const re of TAX_ADVICE_PATTERNS) {
    const m = re.exec(norm);
    if (m) {
      issues.push({
        code: "TAX_ADVICE",
        match: m[0],
        severity: "block",
        message: "Do not give property-tax protest advice or predict tax savings; present statutory dates and arithmetic only.",
      });
    }
  }

  if (strictBrokerSurface) {
    for (const re of ADVICE_PATTERNS) {
      const m = re.exec(norm);
      if (m) {
        issues.push({
          code: "UNQUALIFIED_ADVICE",
          match: m[0],
          severity: "warn",
          message: "Use factual, cited wording rather than directive advice in client-facing brokerage copy.",
        });
      }
    }
  }

  const blocked = issues.some((i) => i.severity === "block");
  const requiredNotice = opts.isTexasTax
    ? STATUTORY_NOTICES.texasTaxProtest
    : hasVerbatimTrecBpo
      ? STATUTORY_NOTICES.trecBpoCma
      : opts.surface === "owner_desk" || opts.surface === "broker_internal"
        ? STATUTORY_NOTICES.texasBenchmark
        : STATUTORY_NOTICES.brokerageCopy;

  return { allowed: !blocked, issues, requiredNotice };
}

export interface DraftFlag {
  kind: "unknown_email" | "unknown_url" | "unknown_phone" | "payment_digits" | "guard_issue";
  value: string;
  reason: string;
}

export interface KnownAllowlist {
  emails?: Iterable<string>;
  hosts?: Iterable<string>;
  phones?: Iterable<string>;
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const URL_RE = /https?:\/\/[^\s"'<>()]+/gi;
const PHONE_RE = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g;
const PAYMENT_DIGIT_RE = /\b(?:routing|aba|account|iban|swift|wire)\s*(?:#|no\.?|number|:)?\s*[a-z0-9-]{6,}/gi;

const MAX_RETURNED_FLAGS = 50;

function normPhone(p: string): string {
  return p.replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
}

/**
 * Inspects an AI-generated draft for ungrounded external addresses, URLs, phones, or
 * wire/routing instructions. Crucially evaluates ALL candidates against allowlists BEFORE
 * capping output — preventing prompt-injection padding attacks (Audit High #3).
 */
export function computeDraftFlags(
  draftText: string,
  known: KnownAllowlist = {},
): DraftFlag[] {
  const norm = normalizeText(draftText);
  const knownEmails = new Set(Array.from(known.emails ?? [], (e) => e.trim().toLowerCase()));
  const knownHosts = new Set(Array.from(known.hosts ?? [], (h) => h.trim().toLowerCase()));
  const knownPhones = new Set(Array.from(known.phones ?? [], normPhone));

  const flags: DraftFlag[] = [];
  const seen = new Set<string>();

  const pushFlag = (flag: DraftFlag) => {
    const key = `${flag.kind}:${flag.value.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (flags.length < MAX_RETURNED_FLAGS) flags.push(flag);
  };

  // Scan ALL emails without pre-slicing
  for (const m of norm.matchAll(EMAIL_RE)) {
    const email = m[0].toLowerCase();
    if (!knownEmails.has(email)) {
      pushFlag({
        kind: "unknown_email",
        value: email,
        reason: "Email address not found in this organization's verified CRM contacts or staff directory.",
      });
    }
  }

  // Scan ALL URLs without pre-slicing
  for (const m of norm.matchAll(URL_RE)) {
    try {
      const u = new URL(m[0]);
      const host = u.hostname.toLowerCase();
      if (!knownHosts.has(host) && host !== "factlot.com" && !host.endsWith(".factlot.com")) {
        pushFlag({
          kind: "unknown_url",
          value: m[0],
          reason: `External host (${host}) is not in this organization's verified domains.`,
        });
      }
    } catch {
      pushFlag({
        kind: "unknown_url",
        value: m[0],
        reason: "Malformed URL detected in draft.",
      });
    }
  }

  // Scan ALL phone numbers without pre-slicing
  for (const m of norm.matchAll(PHONE_RE)) {
    const p = normPhone(m[0]);
    if (p.length === 10 && !knownPhones.has(p)) {
      pushFlag({
        kind: "unknown_phone",
        value: m[0],
        reason: "Phone number not found in verified CRM records.",
      });
    }
  }

  // Always flag any wire/routing/account instruction
  for (const m of norm.matchAll(PAYMENT_DIGIT_RE)) {
    pushFlag({
      kind: "payment_digits",
      value: m[0],
      reason: "Potential bank/wire/routing instruction detected — verify out-of-band before approval.",
    });
  }

  return flags;
}
