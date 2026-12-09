/**
 * Canonical FactLot Public-Record Parcel Registry Verification Gate.
 *
 * Enforces two product-level guarantees from the Houston CRE Broker Deep Dive:
 *  1. Listings only earn `parcel_verified: true` (✓) when `record_id` resolves to a real
 *     parcel whose property class and building square footage match the listing.
 *  2. Sealed Packets linking a `parcel_record_id` cannot stamp `public_record` on an HCAD
 *     assessed value or building square footage that contradicts the official county roll.
 */
import { createHash } from "node:crypto";
import { isValidRecordId } from "@factlot-platform/contracts";

export interface RegistryParcelValue {
  tax_year: number;
  value_type: string;
  land: number | null;
  improvement: number | null;
  total: number | null;
  source_slug?: string | null;
}

export interface RegistryParcelSnapshot {
  record_id: string;
  apn: string | null;
  county_name: string | null;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  property_type: string | null;
  building_area_sf: number | null;
  land_area_sf: number | null;
  year_built: number | null;
  owner_withheld: boolean;
  latest_total_value: number | null;
  latest_tax_year: number | null;
  net_rentable_sf?: number | null;
  estimated_tax_per_sf_usd?: number | null;
  effective_tax_rate_per_100?: number | null;
  values: RegistryParcelValue[];
  capture_digest: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const parcelCache = new Map<string, { expiresAt: number; snapshot: RegistryParcelSnapshot | null }>();

/**
 * Offline deterministic snapshot of real Harris County `cre_record` parcels used when
 * running sandboxed unit tests without network access (`appPool === null`).
 */
const OFFLINE_FIXTURE_PARCELS: Record<string, Omit<RegistryParcelSnapshot, "capture_digest">> = {
  par_BDHND3J3CFSFE: {
    record_id: "par_BDHND3J3CFSFE",
    apn: "1286270010001",
    county_name: "Harris",
    address: "500 N Sam Houston Pkwy W",
    city: "Houston",
    postal_code: "77067",
    property_type: "industrial",
    building_area_sf: 162288,
    land_area_sf: 468574,
    year_built: 2023,
    owner_withheld: true,
    latest_total_value: 20222072,
    latest_tax_year: 2026,
    values: [{ tax_year: 2026, value_type: "market", land: 4217166, improvement: 16004906, total: 20222072, source_slug: "tx_harris_cad" }],
  },
  par_FJ8GKHHG6WZ2G: {
    record_id: "par_FJ8GKHHG6WZ2G",
    apn: "1360760010004",
    county_name: "Harris",
    address: "1510 W Loop S",
    city: "Houston",
    postal_code: "77027",
    property_type: "office",
    building_area_sf: 113299,
    land_area_sf: 108900,
    year_built: 2000,
    owner_withheld: true,
    latest_total_value: 19995281,
    latest_tax_year: 2026,
    values: [{ tax_year: 2026, value_type: "market", land: 5445000, improvement: 14550281, total: 19995281, source_slug: "tx_harris_cad" }],
  },
  par_PBREYYN9ER3SX: {
    record_id: "par_PBREYYN9ER3SX",
    apn: "1198640010001",
    county_name: "Harris",
    address: "701 Town and Country Way",
    city: "Houston",
    postal_code: "77024",
    property_type: "retail",
    building_area_sf: 35108,
    land_area_sf: 126324,
    year_built: 1998,
    owner_withheld: true,
    latest_total_value: 17417627,
    latest_tax_year: 2026,
    values: [{ tax_year: 2026, value_type: "market", land: 7579440, improvement: 9838187, total: 17417627, source_slug: "tx_harris_cad" }],
  },
  par_JHSGX8E61WVTS: {
    record_id: "par_JHSGX8E61WVTS",
    apn: "0401740000055",
    county_name: "Harris",
    address: "10060 Porter Rd",
    city: "La Porte",
    postal_code: "77571",
    property_type: "industrial",
    building_area_sf: 165738,
    land_area_sf: 492228,
    year_built: 2007,
    owner_withheld: true,
    latest_total_value: 23690238,
    latest_tax_year: 2026,
    values: [{ tax_year: 2026, value_type: "market", land: 4430052, improvement: 19260186, total: 23690238, source_slug: "tx_harris_cad" }],
  },
};

function computeCaptureDigest(p: Omit<RegistryParcelSnapshot, "capture_digest">): string {
  const canonical = JSON.stringify({
    record_id: p.record_id,
    apn: p.apn,
    property_type: p.property_type,
    building_area_sf: p.building_area_sf,
    latest_tax_year: p.latest_tax_year,
    latest_total_value: p.latest_total_value,
  });
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

function getRecordBaseUrl(overrideUrl?: string): string {
  return (
    overrideUrl ??
    process.env.RECORD_PUBLIC_URL ??
    process.env.PUBLIC_SITE_ORIGIN ??
    "https://api.factlot.com"
  ).replace(/\/+$/, "");
}

export async function fetchRegistryParcel(
  recordId: string,
  opts: { recordPublicUrl?: string; allowOfflineFixture?: boolean } = {},
): Promise<RegistryParcelSnapshot | null> {
  const rid = String(recordId ?? "").trim();
  if (!rid || !isValidRecordId(rid, "parcel")) return null;

  const now = Date.now();
  const hit = parcelCache.get(rid);
  if (hit && hit.expiresAt > now) {
    return hit.snapshot;
  }

  // In pure offline unit tests (`allowOfflineFixture: true` with no explicit recordPublicUrl), avoid network timeouts in sandbox
  if (opts.allowOfflineFixture && !opts.recordPublicUrl && !process.env.RECORD_PUBLIC_URL) {
    const fixture = OFFLINE_FIXTURE_PARCELS[rid];
    if (!fixture) return null;
    const snap: RegistryParcelSnapshot = { ...fixture, capture_digest: computeCaptureDigest(fixture) };
    parcelCache.set(rid, { expiresAt: now + CACHE_TTL_MS, snapshot: snap });
    return snap;
  }

  const baseUrl = getRecordBaseUrl(opts.recordPublicUrl);
  try {
    const res = await fetch(`${baseUrl}/app?op=parcel&record_id=${encodeURIComponent(rid)}`, {
      signal: AbortSignal.timeout(3800),
    });
    if (res.status === 404) {
      parcelCache.set(rid, { expiresAt: now + CACHE_TTL_MS, snapshot: null });
      return null;
    }
    if (!res.ok) {
      if (opts.allowOfflineFixture && OFFLINE_FIXTURE_PARCELS[rid]) {
        const fx = OFFLINE_FIXTURE_PARCELS[rid]!;
        return { ...fx, capture_digest: computeCaptureDigest(fx) };
      }
      return null;
    }
    const j = (await res.json()) as {
      ok?: boolean;
      result?: {
        parcel?: Record<string, unknown>;
        values?: Array<Record<string, unknown>>;
        taxing_units?: Record<string, unknown>;
      };
    };
    const p = j.result?.parcel;
    if (!p || !p.record_id) {
      parcelCache.set(rid, { expiresAt: now + CACHE_TTL_MS, snapshot: null });
      return null;
    }
    const tuSummary = j.result?.taxing_units ?? {};
    const rawVals = Array.isArray(j.result?.values) ? j.result!.values : [];
    const values: RegistryParcelValue[] = rawVals.map((v) => ({
      tax_year: Number(v.tax_year ?? 0),
      value_type: String(v.value_type ?? "market"),
      land: v.land !== null && v.land !== undefined ? Number(v.land) : null,
      improvement: v.improvement !== null && v.improvement !== undefined ? Number(v.improvement) : null,
      total: v.total !== null && v.total !== undefined ? Number(v.total) : null,
      source_slug: typeof v.source_slug === "string" ? v.source_slug : null,
    }));
    const marketVals = values.filter((v) => v.value_type === "market" && v.total !== null);
    const latest = (marketVals.length ? marketVals : values)[0] ?? null;

    const baseSnap: Omit<RegistryParcelSnapshot, "capture_digest"> = {
      record_id: String(p.record_id),
      apn: typeof p.apn === "string" ? p.apn : null,
      county_name: typeof p.county_name === "string" ? p.county_name : null,
      address: typeof p.address === "string" ? p.address : typeof p.situs_address === "string" ? p.situs_address : null,
      city: typeof p.city === "string" ? p.city : null,
      postal_code: typeof p.postal_code === "string" ? p.postal_code : typeof p.zip === "string" ? p.zip : null,
      property_type: typeof p.property_type === "string" ? p.property_type.toLowerCase() : null,
      building_area_sf: p.building_area_sf !== null && p.building_area_sf !== undefined ? Number(p.building_area_sf) : null,
      land_area_sf: p.land_area_sf !== null && p.land_area_sf !== undefined ? Number(p.land_area_sf) : null,
      year_built: p.year_built !== null && p.year_built !== undefined ? Number(p.year_built) : null,
      owner_withheld: Boolean(p.owner_withheld || p.owner_name === null),
      latest_total_value: latest?.total ?? null,
      latest_tax_year: latest?.tax_year ?? null,
      net_rentable_sf: p.net_rentable_sf !== null && p.net_rentable_sf !== undefined ? Number(p.net_rentable_sf) : null,
      estimated_tax_per_sf_usd:
        tuSummary.estimated_tax_per_sf_usd !== null && tuSummary.estimated_tax_per_sf_usd !== undefined
          ? Number(tuSummary.estimated_tax_per_sf_usd)
          : null,
      effective_tax_rate_per_100:
        tuSummary.effective_total_rate_per_100 !== null && tuSummary.effective_total_rate_per_100 !== undefined
          ? Number(tuSummary.effective_total_rate_per_100)
          : null,
      values,
    };
    const snapshot: RegistryParcelSnapshot = {
      ...baseSnap,
      capture_digest: computeCaptureDigest(baseSnap),
    };
    parcelCache.set(rid, { expiresAt: now + CACHE_TTL_MS, snapshot });
    return snapshot;
  } catch {
    if (opts.allowOfflineFixture && OFFLINE_FIXTURE_PARCELS[rid]) {
      const fx = OFFLINE_FIXTURE_PARCELS[rid]!;
      return { ...fx, capture_digest: computeCaptureDigest(fx) };
    }
    return null;
  }
}

function parseLeadingSf(sfText: string | null | undefined): number | null {
  const s = String(sfText ?? "").trim();
  if (!s) return null;
  const m = s.match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:rentable|usable|gross|leasable|total)?\s*(?:sf|sq\.?\s*ft)/i);
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function assetClassMatchesParcel(listingClass: string, parcelType: string | null): boolean {
  if (!parcelType) return true;
  const lc = listingClass.toLowerCase();
  const pt = parcelType.toLowerCase();
  if (lc === "industrial") return pt.includes("industrial") || pt.includes("warehouse") || pt.includes("flex");
  if (lc === "office") return pt.includes("office") || pt.includes("medical");
  if (lc === "retail") return pt.includes("retail") || pt.includes("commercial") || pt.includes("restaurant");
  return true;
}

/**
 * Verifies whether a brokerage listing's `record_id`, `asset_class`, and `sf` match the
 * linked county parcel record. Returns `verified: true` ONLY on an authentic match.
 */
export async function verifyListingAgainstParcel(
  listing: {
    record_id?: string | null;
    asset_class?: string | null;
    sf?: string | null;
    area_basis?: "rentable" | "usable" | "gross" | null;
    listing_type?: string | null;
  },
  opts: { recordPublicUrl?: string; allowOfflineFixture?: boolean } = {},
): Promise<{
  parcel_verified: boolean;
  parcel_apn: string | null;
  parcel_building_sf: number | null;
  parcel_assessed_value: number | null;
  mismatch_reason: string | null;
}> {
  const rid = String(listing.record_id ?? "").trim();
  if (!rid) {
    return { parcel_verified: false, parcel_apn: null, parcel_building_sf: null, parcel_assessed_value: null, mismatch_reason: "no_record_id" };
  }
  const snap = await fetchRegistryParcel(rid, opts);
  if (!snap) {
    return { parcel_verified: false, parcel_apn: null, parcel_building_sf: null, parcel_assessed_value: null, mismatch_reason: "parcel_not_found" };
  }
  if (listing.asset_class && !assetClassMatchesParcel(listing.asset_class, snap.property_type)) {
    return {
      parcel_verified: false,
      parcel_apn: snap.apn,
      parcel_building_sf: snap.building_area_sf,
      parcel_assessed_value: snap.latest_total_value,
      mismatch_reason: `asset_class_mismatch:${listing.asset_class}_vs_${snap.property_type}`,
    };
  }
  const listedSf = parseLeadingSf(listing.sf);
  if (listedSf && snap.building_area_sf && snap.building_area_sf > 0) {
    const isWholeBuilding = listing.area_basis === "gross" || listing.listing_type === "for_sale";
    if (isWholeBuilding) {
      const ratio = Math.abs(listedSf - snap.building_area_sf) / snap.building_area_sf;
      if (ratio > 0.15) {
        return {
          parcel_verified: false,
          parcel_apn: snap.apn,
          parcel_building_sf: snap.building_area_sf,
          parcel_assessed_value: snap.latest_total_value,
          mismatch_reason: `building_sf_mismatch:${listedSf}_vs_${snap.building_area_sf}`,
        };
      }
    } else if (listedSf > snap.building_area_sf * 1.05) {
      return {
        parcel_verified: false,
        parcel_apn: snap.apn,
        parcel_building_sf: snap.building_area_sf,
        parcel_assessed_value: snap.latest_total_value,
        mismatch_reason: `suite_exceeds_building_sf:${listedSf}_vs_${snap.building_area_sf}`,
      };
    }
  }
  return {
    parcel_verified: true,
    parcel_apn: snap.apn,
    parcel_building_sf: snap.building_area_sf,
    parcel_assessed_value: snap.latest_total_value,
    mismatch_reason: null,
  };
}

const PUBLIC_VALUE_LABEL_RE =
  /\b(assessed[_\s-]?(?:total[_\s-]?)?value|appraised[_\s-]?(?:roll[_\s-]?)?value|(?:hcad|cad|county)[_\s-]?(?:20\d{2}[_\s-]?)?(?:noticed[_\s-]?)?(?:appraised|assessed|roll)[_\s-]?value)\b/i;
const PUBLIC_BUILDING_SF_LABEL_RE =
  /\b(gross[_\s-]?building[_\s-]?area|building[_\s-]?area|building[_\s-]?sf|improvement[_\s-]?area)\b/i;

/**
 * Validates a packet's `parcel_record_id` and ensures no `public_record` fact on the
 * subject parcel contradicts the official county appraisal roll.
 */
export async function verifyPacketParcelIntegrity(
  input: {
    parcelRecordId: string | null | undefined;
    subjectUrn: string;
    facts: Array<{
      subject?: string;
      label: string;
      predicate?: string;
      value: unknown;
      honest_label: string;
      source_citation?: string;
    }>;
  },
  opts: { recordPublicUrl?: string; allowOfflineFixture?: boolean } = {},
): Promise<
  | { ok: true; parcel: RegistryParcelSnapshot | null }
  | { ok: false; code: "INVALID_PARCEL_RECORD_ID" | "PUBLIC_RECORD_ROLL_MISMATCH"; error: string }
> {
  const rid = String(input.parcelRecordId ?? "").trim();
  if (!rid) return { ok: true, parcel: null };
  if (!isValidRecordId(rid, "parcel")) {
    return {
      ok: false,
      code: "INVALID_PARCEL_RECORD_ID",
      error: `Invalid FactLot parcel_record_id "${rid}" — must be a valid par_* Crockford Base32 ID.`,
    };
  }
  const snap = await fetchRegistryParcel(rid, opts);
  if (!snap) {
    return {
      ok: false,
      code: "INVALID_PARCEL_RECORD_ID",
      error: `No parcel exists in the FactLot public-record registry for parcel_record_id "${rid}". Every sealed packet with a linked parcel must resolve to an authentic county roll record.`,
    };
  }

  for (const f of input.facts) {
    if (f.honest_label !== "public_record") continue;
    // Only check facts whose subject targets the packet's subject parcel (not separate comparable parcels)
    const factSub = String(f.subject ?? input.subjectUrn).trim();
    const isSubjectFact =
      !f.subject ||
      factSub === input.subjectUrn ||
      factSub.includes(rid) ||
      (snap.apn ? factSub.includes(snap.apn) : false);
    if (!isSubjectFact) continue;

    const hay = `${f.label ?? ""} ${f.predicate ?? ""}`;
    const numVal =
      typeof f.value === "number"
        ? f.value
        : typeof f.value === "string"
          ? Number(f.value.replace(/[$,\s]/g, ""))
          : NaN;
    if (!Number.isFinite(numVal)) continue;

    if (PUBLIC_VALUE_LABEL_RE.test(hay) && snap.values.length > 0) {
      const matchesAnyYear = snap.values.some(
        (v) =>
          (v.total !== null && Math.abs(Number(v.total) - numVal) <= 5) ||
          (v.improvement !== null && /\bimprovement\b/i.test(hay) && Math.abs(Number(v.improvement) - numVal) <= 5) ||
          (v.land !== null && /\bland\b/i.test(hay) && Math.abs(Number(v.land) - numVal) <= 5),
      );
      if (!matchesAnyYear) {
        return {
          ok: false,
          code: "PUBLIC_RECORD_ROLL_MISMATCH",
          error: `"Public record" badge blocked: "${f.label}" ($${numVal.toLocaleString("en-US")}) does not match ${snap.county_name || "County"} CAD roll for ${rid} (APN ${snap.apn || "n/a"}, latest roll $${Number(snap.latest_total_value ?? 0).toLocaleString("en-US")}). Pull the official roll value or label a broker/owner figure honestly as "reported" or "inferred".`,
        };
      }
    }

    if (PUBLIC_BUILDING_SF_LABEL_RE.test(hay) && snap.building_area_sf && snap.building_area_sf > 0) {
      const diff = Math.abs(numVal - snap.building_area_sf);
      if (diff > Math.max(50, snap.building_area_sf * 0.01)) {
        return {
          ok: false,
          code: "PUBLIC_RECORD_ROLL_MISMATCH",
          error: `"Public record" badge blocked: "${f.label}" (${numVal.toLocaleString("en-US")} SF) disagrees with ${snap.county_name || "County"} CAD roll building_area_sf (${snap.building_area_sf.toLocaleString("en-US")} SF) on ${rid}.`,
        };
      }
    }
  }

  return { ok: true, parcel: snap };
}

/**
 * Resolves a commercial street address (e.g. from a brokerage CSV comp sheet) to a canonical
 * `par_*` Record ID via `/app?op=search` (or deterministic offline fixtures in unit tests).
 */
export async function resolveRegistryParcelByAddress(
  rawAddress: string,
  opts: { stateFips?: string; recordPublicUrl?: string; allowOfflineFixture?: boolean } = {},
): Promise<string | null> {
  const cleaned = String(rawAddress ?? "")
    .split(",")[0]!
    .replace(/\b(?:STE|SUITE|UNIT|BLDG|FL|FLOOR)\s+[A-Z0-9-]+\b/gi, "")
    .trim();
  if (cleaned.length < 5) return null;

  const normNeedle = cleaned.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  if (opts.allowOfflineFixture && !opts.recordPublicUrl && !process.env.RECORD_PUBLIC_URL) {
    for (const fx of Object.values(OFFLINE_FIXTURE_PARCELS)) {
      const fxAddr = String(fx.address ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
      if (fxAddr && (fxAddr === normNeedle || fxAddr.startsWith(normNeedle) || normNeedle.startsWith(fxAddr))) {
        return fx.record_id;
      }
    }
    return null;
  }

  const baseUrl = getRecordBaseUrl(opts.recordPublicUrl);
  const st = opts.stateFips ?? "48";
  try {
    const res = await fetch(`${baseUrl}/app?op=search&state=${encodeURIComponent(st)}&q=${encodeURIComponent(cleaned)}&limit=3`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; result?: { rows?: Array<{ record_id?: string | null; address?: string | null }> } };
    const first = j.result?.rows?.[0];
    return typeof first?.record_id === "string" && isValidRecordId(first.record_id, "parcel") ? first.record_id : null;
  } catch {
    for (const fx of Object.values(OFFLINE_FIXTURE_PARCELS)) {
      const fxAddr = String(fx.address ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
      if (fxAddr && (fxAddr === normNeedle || fxAddr.startsWith(normNeedle) || normNeedle.startsWith(fxAddr))) {
        return fx.record_id;
      }
    }
    return null;
  }
}
