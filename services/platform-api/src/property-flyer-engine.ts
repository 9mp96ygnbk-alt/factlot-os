/**
 * CRECO-Modeled Broker Property Page Enrichment, HCAD + Submarket Auto-Hydration,
 * 4-Page Vector PDF Flyer Generator (Cover/Specs/Demographics, Schedule/HCAD Roll,
 * Vector 1/3/5-Mi Trade-Area Map, and Page 4 Completed 2026 TREC IABS 1-2), and SSR Renderer.
 */
import type { RegistryParcelSnapshot } from "./parcel-registry.ts";

export type PropertyPageMode = "for_lease" | "for_sale" | "flagship";

export interface ListingGalleryPhoto {
  url: string;
  caption: string;
  span_wide?: boolean;
}

export interface ListingSuiteRow {
  suite: string;
  floor_or_building?: string;
  sf: number;
  rate_label: string;
  space_type: string;
  availability: string;
  status: "available" | "leased" | "negotiating";
  notes?: string;
}

export interface ListingInvestmentMetrics {
  asking_price_dollars: number | null;
  price_psf_dollars: number | null;
  cap_rate_pct: number | null;
  in_place_noi_dollars: number | null;
  stabilized_noi_dollars?: number | null;
  occupancy_pct: number | null;
  walt_years: number | null;
  annual_escalation_pct?: number | null;
  lease_structure: string;
  tenancy_summary: string;
}

export interface ListingFlagshipComponent {
  id: string;
  badge: string;
  title: string;
  subtitle: string;
  description: string;
  image: string;
  bullets: string[];
  cta_label: string;
  space_category: string;
}

export interface ListingWhyCard {
  title: string;
  body: string;
}

export interface ListingDemographics {
  pop_1mi: number;
  pop_3mi: number;
  pop_5mi: number;
  hh_1mi: number;
  hh_3mi: number;
  hh_5mi: number;
  income_1mi: number;
  income_3mi: number;
  income_5mi: number;
  daytime_emp_3mi: number;
  source_citation: string;
}

export interface ListingNearbyAnchor {
  rank: number;
  name: string;
  category: string;
  distance_mi: number;
  corridor: string;
  dx?: number;
  dy?: number;
}

export interface ListingFaqItem {
  q: string;
  a: string;
}

export interface EnrichedListingFields {
  page_mode?: PropertyPageMode;
  flyer_email_gated?: boolean;
  banner_strip?: string | null;
  tagline?: string | null;
  building_sf_num?: number | null;
  available_sf_num?: number | null;
  lot_acres?: number | null;
  year_built_num?: number | null;
  zoning_or_restrictions?: string | null;
  parking_ratio?: string | null;
  clear_height?: string | null;
  dock_doors?: string | null;
  traffic_vpd?: string | null;
  lat?: number | null;
  lng?: number | null;
  secondary_agent_id?: string | null;
  linked_deal_id?: string | null;
  sealed_packet_token?: string | null;
  sealed_packet_id?: string | null;
  highlights?: string[];
  strong_fits?: string[];
  gallery?: ListingGalleryPhoto[];
  suites?: ListingSuiteRow[];
  investment_metrics?: ListingInvestmentMetrics | null;
  flagship_components?: ListingFlagshipComponent[];
  why_cards?: ListingWhyCard[];
  demographics?: ListingDemographics;
  nearby_anchors?: ListingNearbyAnchor[];
  faqs?: ListingFaqItem[];
}

interface SubmarketTemplate {
  lat: number;
  lng: number;
  traffic_vpd: string;
  zoning_or_restrictions: string;
  demographics: ListingDemographics;
  nearby_anchors: ListingNearbyAnchor[];
}

const HOUSTON_SUBMARKET_TEMPLATES: Record<string, SubmarketTemplate> = {
  memorial: {
    lat: 29.7804,
    lng: -95.5608,
    traffic_vpd: "262,000 VPD on I-10 Katy Fwy · 184,000 VPD on Beltway 8 (TxDOT AADT)",
    zoning_or_restrictions: "Houston Commercial Corridor (No Municipal Zoning · Deed-Unrestricted Commercial)",
    demographics: {
      pop_1mi: 18420,
      pop_3mi: 129650,
      pop_5mi: 342800,
      hh_1mi: 8140,
      hh_3mi: 53900,
      hh_5mi: 138400,
      income_1mi: 186400,
      income_3mi: 158200,
      income_5mi: 134900,
      daytime_emp_3mi: 148500,
      source_citation: "U.S. Census Bureau, ACS 2024 5-Yr Estimates & LEHD Workplace Area Characteristics",
    },
    nearby_anchors: [
      { rank: 1, name: "CITYCENTRE Mixed-Use District", category: "Lifestyle & Hospitality Anchor", distance_mi: 0.3, corridor: "I-10 & Beltway 8", dx: 0.18, dy: -0.14 },
      { rank: 2, name: "Town & Country Village", category: "Regional Retail Power Center", distance_mi: 0.2, corridor: "Memorial Dr & Kimberln", dx: -0.24, dy: 0.22 },
      { rank: 3, name: "Memorial Hermann Memorial City", category: "33-Acre Medical Campus", distance_mi: 1.8, corridor: "I-10 East & Gessner", dx: 0.48, dy: -0.06 },
      { rank: 4, name: "H-E-B Bunker Hill", category: "High-Volume Grocery Anchor", distance_mi: 2.4, corridor: "I-10 & Bunker Hill Rd", dx: 0.62, dy: 0.08 },
      { rank: 5, name: "Energy Corridor Corporate Core", category: "26M+ SF Office Employment Hub", distance_mi: 3.9, corridor: "I-10 West / Eldridge", dx: -0.72, dy: -0.10 },
    ],
  },
  beltway: {
    lat: 29.9388,
    lng: -95.4176,
    traffic_vpd: "178,000 VPD on N Sam Houston Pkwy W · 236,000 VPD on I-45 North (TxDOT AADT)",
    zoning_or_restrictions: "Industrial Logistics Park · Deed-Cleared Heavy Commercial / Distribution",
    demographics: {
      pop_1mi: 14280,
      pop_3mi: 136400,
      pop_5mi: 368900,
      hh_1mi: 5120,
      hh_3mi: 46800,
      hh_5mi: 124600,
      income_1mi: 74800,
      income_3mi: 81400,
      income_5mi: 88900,
      daytime_emp_3mi: 112400,
      source_citation: "U.S. Census Bureau, ACS 2024 5-Yr Estimates & LEHD Workplace Area Characteristics",
    },
    nearby_anchors: [
      { rank: 1, name: "Beltway 8 & I-45 Interchange", category: "Primary Regional Freight Junction", distance_mi: 1.1, corridor: "N Sam Houston Pkwy W", dx: 0.28, dy: 0.06 },
      { rank: 2, name: "George Bush Intercontinental (IAH)", category: "Air Cargo & Global Hub", distance_mi: 6.4, corridor: "Beltway 8 East / JFK Blvd", dx: 0.75, dy: -0.22 },
      { rank: 3, name: "Hardy Toll Road Freight Connector", category: "Direct Port / Downtown Artery", distance_mi: 2.3, corridor: "Hardy Toll Rd", dx: 0.44, dy: 0.14 },
      { rank: 4, name: "Amazon HOU2 / Pinto Business Park", category: "Institutional 3PL Cluster", distance_mi: 1.9, corridor: "I-45 & Beltway 8", dx: -0.34, dy: -0.18 },
      { rank: 5, name: "UP / BNSF Intermodal Access", category: "Rail & Drayage Corridor", distance_mi: 4.8, corridor: "US-59 / Beltway 8", dx: 0.64, dy: 0.34 },
    ],
  },
  west_loop: {
    lat: 29.7512,
    lng: -95.4568,
    traffic_vpd: "248,000 VPD on I-610 West Loop · 194,000 VPD on I-69 Southwest Fwy (TxDOT AADT)",
    zoning_or_restrictions: "Uptown / Post Oak Urban Commercial District (No Municipal Zoning · TIRZ #16)",
    demographics: {
      pop_1mi: 26840,
      pop_3mi: 198400,
      pop_5mi: 486200,
      hh_1mi: 14920,
      hh_3mi: 98600,
      hh_5mi: 224800,
      income_1mi: 172600,
      income_3mi: 164800,
      income_5mi: 141200,
      daytime_emp_3mi: 246000,
      source_citation: "U.S. Census Bureau, ACS 2024 5-Yr Estimates & LEHD Workplace Area Characteristics",
    },
    nearby_anchors: [
      { rank: 1, name: "The Galleria & Post Oak Blvd", category: "Luxury Retail & Hotel Core", distance_mi: 0.8, corridor: "Westheimer & Post Oak", dx: -0.24, dy: 0.18 },
      { rank: 2, name: "River Oaks District", category: "Mixed-Use Luxury Dining & Office", distance_mi: 0.6, corridor: "Westheimer Rd", dx: 0.22, dy: 0.10 },
      { rank: 3, name: "Uptown Park", category: "Boutique Retail & Hospitality", distance_mi: 0.5, corridor: "I-610 & Post Oak Ln", dx: -0.16, dy: -0.22 },
      { rank: 4, name: "Memorial Park (1,500 Acres)", category: "Urban Amenity & Trail System", distance_mi: 1.2, corridor: "I-610 & Memorial Dr", dx: 0.18, dy: -0.38 },
      { rank: 5, name: "Downtown Houston CBD", category: "Central Business District", distance_mi: 5.4, corridor: "I-10 / Allen Pkwy", dx: 0.78, dy: -0.08 },
    ],
  },
  bayport: {
    lat: 29.6345,
    lng: -95.0412,
    traffic_vpd: "89,000 VPD on SH-146 Freight Corridor · 118,000 VPD on SH-225 (TxDOT AADT)",
    zoning_or_restrictions: "La Porte / Port Industrial Heavy Distribution & Rail Zone",
    demographics: {
      pop_1mi: 6840,
      pop_3mi: 61200,
      pop_5mi: 158400,
      hh_1mi: 2490,
      hh_3mi: 22100,
      hh_5mi: 56800,
      income_1mi: 96400,
      income_3mi: 104200,
      income_5mi: 108600,
      daytime_emp_3mi: 78400,
      source_citation: "U.S. Census Bureau, ACS 2024 5-Yr Estimates & Port Houston Trade Study",
    },
    nearby_anchors: [
      { rank: 1, name: "Bayport Container Terminal", category: "Port of Houston Deepwater Container Hub", distance_mi: 2.6, corridor: "Port Rd & SH-146", dx: 0.45, dy: 0.12 },
      { rank: 2, name: "Barbours Cut Container Terminal", category: "Container & Intermodal Terminal", distance_mi: 4.9, corridor: "SH-146 North", dx: 0.36, dy: -0.46 },
      { rank: 3, name: "Union Pacific Strang Rail Yard", category: "Class-I Rail Switching & Spur", distance_mi: 3.1, corridor: "SH-225 / SH-146", dx: -0.18, dy: -0.35 },
      { rank: 4, name: "Bayport Industrial Chemical Complex", category: "Petrochemical & Resin Shippers", distance_mi: 1.7, corridor: "Bay Area Blvd", dx: -0.32, dy: 0.24 },
      { rank: 5, name: "Sam Houston Ship Channel Bridge", category: "Beltway 8 Freight Ring", distance_mi: 7.4, corridor: "SH-225 West", dx: -0.74, dy: -0.28 },
    ],
  },
};

function pickSubmarketTemplate(submarket: string, assetClass: string): SubmarketTemplate {
  const s = (submarket || "").toLowerCase();
  if (s.includes("memorial") || s.includes("town") || s.includes("west belt") || s.includes("energy") || s.includes("katy")) {
    return HOUSTON_SUBMARKET_TEMPLATES.memorial!;
  }
  if (s.includes("west loop") || s.includes("uptown") || s.includes("galleria") || s.includes("downtown") || s.includes("midtown")) {
    return HOUSTON_SUBMARKET_TEMPLATES.west_loop!;
  }
  if (s.includes("bayport") || s.includes("la porte") || s.includes("pasadena") || s.includes("ship channel")) {
    return HOUSTON_SUBMARKET_TEMPLATES.bayport!;
  }
  if (s.includes("beltway") || s.includes("greenspoint") || s.includes("north") || s.includes("iah")) {
    return HOUSTON_SUBMARKET_TEMPLATES.beltway!;
  }
  if (assetClass === "office") return HOUSTON_SUBMARKET_TEMPLATES.west_loop!;
  if (assetClass === "retail") return HOUSTON_SUBMARKET_TEMPLATES.memorial!;
  return HOUSTON_SUBMARKET_TEMPLATES.beltway!;
}

/** Curated flagship, lease, and sale profiles for the 4 HCAD-backed showcase listings. */
const DEMO_SHOWCASE_ENRICHMENTS: Record<string, EnrichedListingFields> = {
  "town-country-retail-pavilion": {
    page_mode: "flagship",
    flyer_email_gated: false,
    banner_strip:
      "NOW LEASING · 12,400 SF Patio End-Cap · Curated Boutique Retail Bays · Second-Level Executive Advisory Suites · Memorial / West Belt",
    tagline:
      "A 35,108 SF mixed-use commercial pavilion on 5.95 acres at Memorial's I-10 & Beltway 8 crossroads — pairing street-level culinary & boutique retail bays with private walk-up executive office suites on one HCAD-verified parcel.",
    building_sf_num: 35108,
    available_sf_num: 17250,
    lot_acres: 5.95,
    year_built_num: 1998,
    parking_ratio: "5.2 / 1,000 SF (182 Surface Spaces)",
    clear_height: "16' Retail · 10'6\" Executive Suites",
    dock_doors: "Rear Covered Service Corridor + Dedicated Grease Trap",
    secondary_agent_id: "ag_1",
    highlights: [
      "35,108 SF architectural retail & executive suite pavilion on 5.95 acres at I-10 & Beltway 8 (par_PBREYYN9ER3SX)",
      "12,400 SF corner restaurant/retail end-cap with wrap-around covered patio and 2,500-gallon grease trap",
      "Two boutique inline retail bays (1,850 SF & 1,400 SF) plus private second-level executive office suites (450–1,600 SF)",
      "$186,400 1-mile average household income and 148,500 daytime employees within 3 miles (Census ACS 2024)",
      "Monument signage fronting Town & Country Way adjacent to CITYCENTRE and Town & Country Village",
    ],
    strong_fits: [
      "Chef-driven / fast-casual restaurant",
      "Specialty coffee & bakery",
      "Boutique fitness / wellness studio",
      "Medical / aesthetic / dental clinic",
      "Luxury showroom & specialty retail",
      "Wealth management / family office suite",
      "Private legal, CPA & real estate advisory",
    ],
    gallery: [
      {
        url: "/images/prop-retail.jpg",
        caption: "Monument Frontage & Covered Patio Colonnade — 701 Town and Country Way",
        span_wide: true,
      },
      {
        url: "/images/hero-houston.jpg",
        caption: "Memorial / West Belt Skyline & CITYCENTRE Trade-Area Context",
      },
      {
        url: "/images/prop-office.jpg",
        caption: "Second-Level Executive Advisory Suites & Stone Entry Lobby",
      },
      {
        url: "/images/prop-retail.jpg",
        caption: "Corner End-Cap Patio Seating & Walkable Plaza Courtyard",
      },
      {
        url: "/images/prop-office.jpg",
        caption: "Conference Lounge & Private Walk-Up Professional Suites",
      },
    ],
    suites: [
      {
        suite: "Suite 100 (Corner End-Cap)",
        floor_or_building: "Ground Retail Pavilion",
        sf: 12400,
        rate_label: "$56.00 / SF / yr NNN",
        space_type: "Patio Restaurant / Anchor Retail (Divisible to 6,200 SF)",
        availability: "Immediate · Shell + TI Allowance",
        status: "available",
      },
      {
        suite: "Suite 108",
        floor_or_building: "Ground Retail Pavilion",
        sf: 1850,
        rate_label: "$52.00 / SF / yr NNN",
        space_type: "Boutique Retail / Wellness / Medical Clinic",
        availability: "30 Days Notice",
        status: "available",
      },
      {
        suite: "Suite 112",
        floor_or_building: "Ground Retail Pavilion",
        sf: 1400,
        rate_label: "$54.00 / SF / yr NNN",
        space_type: "Coffee / Specialty Service Storefront",
        availability: "Immediate · 2nd-Gen Retail",
        status: "available",
      },
      {
        suite: "Suite 204",
        floor_or_building: "Level 2 Executive Suites",
        sf: 1600,
        rate_label: "$38.00 / SF / yr FSG",
        space_type: "4-Office Private Executive Suite + Glass Conference Room",
        availability: "Immediate · Move-In Ready",
        status: "available",
      },
      {
        suite: "Suites 102–106 (63% Occupied Anchor Block)",
        floor_or_building: "Ground & Level 2",
        sf: 17858,
        rate_label: "Seasoned In-Place Tenancy",
        space_type: "Boutique Café, Salon, Floral Studio & Wealth Advisory",
        availability: "Leased Through 2030–2033",
        status: "leased",
      },
    ],
    flagship_components: [
      {
        id: "comp-endcap",
        badge: "Ground Floor · Suites 100–102",
        title: "Corner Patio End-Cap & Culinary Bays",
        subtitle: "12,400 SF divisible · Wrap-around covered patio · Monument signage",
        description:
          "High-visibility corner architecture designed for chef-driven dining, specialty coffee, fitness, or flagship showroom concepts seeking walkable Memorial / CITYCENTRE cross-traffic.",
        image: "/images/prop-retail.jpg",
        bullets: [
          "16' slab-to-slab clear height with full-height architectural storefront glass",
          "Dedicated 1,450 SF covered outdoor dining patio facing Town & Country Way",
          "Existing 2,500-gallon exterior grease trap, heavy 800A 3-phase power, and rear service corridor",
          "Generous Tenant Improvement allowance for qualified 5–10 year NNN commitments",
          "5.2 / 1,000 SF on-site surface parking steps from every bay entrance",
        ],
        cta_label: "Inquire about a retail bay",
        space_category: "Retail / Restaurant Bay",
      },
      {
        id: "comp-inline",
        badge: "Ground Floor · Suites 108 & 112",
        title: "Curated Inline Retail & Wellness Storefronts",
        subtitle: "1,400 – 3,250 SF · Daily-needs & boutique service synergy",
        description:
          "Right-sized inline bays surrounded by established morning-to-evening foot traffic — ideal for boutique wellness, medical aesthetics, specialty retail, and neighborhood services.",
        image: "/images/prop-retail.jpg",
        bullets: [
          "Move-in ready 2nd-generation storefronts with private restroom & rear delivery door",
          "Building fascia + dual-sided monument panel availability",
          "Curated co-tenancy policy preventing direct category overlap on the plaza",
          "Est. NNN expenses of $13.80 / SF / yr (Reported 2026 budget)",
        ],
        cta_label: "Request inline bay tour",
        space_category: "Boutique Inline Storefront",
      },
      {
        id: "comp-suites",
        badge: "Second Level · Suite 204 & Private Offices",
        title: "Walk-Up Executive Advisory Suites",
        subtitle: "450 – 1,600 SF · Full-Service Gross · Steps from downstairs coffee & dining",
        description:
          "Quiet, private second-story suites built for family offices, CPAs, attorneys, and boutique investment firms who want a prestigious 77024 Memorial address without Galleria garage congestion.",
        image: "/images/prop-office.jpg",
        bullets: [
          "Private elevator & stone stairwell access with controlled after-hours keycard entry",
          "Full-Service Gross lease simplicity — janitorial, utilities, and property taxes included",
          "Walk downstairs for client coffee, lunch meetings, and CITYCENTRE hospitality",
          "Flexible 24–60 month terms for solo principals, satellite teams, and growing practices",
        ],
        cta_label: "Inquire about an executive suite",
        space_category: "Executive Office Suite",
      },
    ],
    why_cards: [
      {
        title: "Memorial / 77024 purchasing power",
        body: "Underwritten by $186,400 average household income within 1 mile and 148,500 daytime employees within 3 miles across Memorial, CITYCENTRE, and Westchase (Census ACS 2024).",
      },
      {
        title: "I-10 Katy Fwy & Beltway 8 convergence",
        body: "Immediate access to two of Houston's highest-volume arteries (262,000 VPD on I-10 and 184,000 VPD on Sam Houston Tollway) without sacrificing calm surface-parked convenience.",
      },
      {
        title: "Complementary day-to-evening tenant mix",
        body: "Morning coffee and upstairs professional suites drive weekday daytime velocity, while culinary, wellness, and boutique retail sustain evening and weekend visits.",
      },
      {
        title: "HCAD-verified facts & direct deal execution",
        body: "Anchored to Harris County APN 1198640010001 (par_PBREYYN9ER3SX, $17.42M 2026 certified roll) with direct FactLot OS tour scheduling, proposal tracking, and sealed lease packets.",
      },
    ],
    faqs: [
      {
        q: "What retail bays and executive office suites are currently available at 701 Town and Country Way?",
        a: "Currently available spaces include the 12,400 SF corner patio end-cap (divisible to 6,200 SF), two inline ground-floor storefronts (1,850 SF and 1,400 SF), and Suite 204 (1,600 SF 4-office second-level executive suite).",
      },
      {
        q: "What are the asking lease rates and NNN expenses?",
        a: "Ground-floor retail bays are offered at $52.00–$56.00/SF/yr NNN (with estimated 2026 NNN expenses of $13.80/SF/yr, Reported). Second-level executive suites are offered at $38.00/SF/yr Full-Service Gross.",
      },
      {
        q: "What types of concepts are strongest fits for the plaza?",
        a: "Chef-driven and fast-casual restaurants, specialty coffee, boutique fitness/pilates, medical/dental/aesthetics, specialty retail, and boutique financial, legal, or real estate advisory firms.",
      },
      {
        q: "How are the property's square footage and tax roll verified?",
        a: "Building gross area (35,108 SF), land area (2.90 acres / 126,324 SF), 1998 construction vintage, and the 2026 certified roll ($17,417,627) are matched directly to Harris County Appraisal District APN 1198640010001 (FactLot Record par_PBREYYN9ER3SX). Asking rents and TI terms are Reported by the listing brokerage.",
      },
    ],
  },

  "portway-logistics-center": {
    page_mode: "for_lease",
    flyer_email_gated: false,
    banner_strip:
      "CLASS-A CROSS-DOCK INDUSTRIAL · 93,888 SF AVAILABLE (SUITE 200) · 32' CLEAR · ESFR · 185' TRUCK COURT · BELTWAY 8 & I-45",
    tagline:
      "Institutional 2023 tilt-wall logistics facility offering 93,888 Rentable SF (divisible to 45,000 SF) with 32' clear height, 14 dedicated dock-high doors, ESFR sprinklers, and toll-free Beltway 8 / I-45 feeder access.",
    building_sf_num: 162288,
    available_sf_num: 93888,
    lot_acres: 10.76,
    year_built_num: 2023,
    parking_ratio: "118 Auto Spaces · 28 Trailer Drops",
    clear_height: "32' Minimum Clear",
    dock_doors: "14 Dock-High (9'×10') + 1 Oversized Ramp (Suite 200)",
    secondary_agent_id: "ag_2",
    linked_deal_id: "d2",
    sealed_packet_token: "demo_pitch_portway_v1",
    sealed_packet_id: "pkt_demo_pitch_portway",
    highlights: [
      "93,888 Rentable SF available in Suite 200 of a 162,288 SF 2023 Class-A tilt-wall building (par_BDHND3J3CFSFE)",
      "32' clear height, 54'×50' column spacing (60' speed bay), ESFR sprinkler system, and LED high-bay lighting",
      "14 dock-high doors with 35,000-lb mechanical pit levelers, 1 drive-in ramp, and 185' concrete truck court",
      "2,400-Spec SF office pod ready for immediate occupancy plus $8.00/SF TI allowance (Reported)",
      "6.4 miles west of Bush Intercontinental (IAH) with direct Beltway 8, I-45, and Hardy Toll Road connectivity",
    ],
    strong_fits: [
      "Regional 3PL & e-commerce fulfillment",
      "Air-cargo & freight forwarding (IAH)",
      "Industrial supply & HVAC distribution",
      "Food & beverage dry/cold-ready storage",
      "Light assembly & energy equipment",
      "Port-to-DFW I-45 corridor hub",
    ],
    gallery: [
      {
        url: "/images/prop-industrial.jpg",
        caption: "Portway Logistics Center — Bldg A Tilt-Wall Facade & Glass Spec Entry",
        span_wide: true,
      },
      {
        url: "/images/prop-bayport.jpg",
        caption: "185' Concrete Truck Court, 14 Dock-High Doors & Trailer Staging",
      },
      {
        url: "/images/prop-industrial.jpg",
        caption: "32' Clear Warehouse Bay · 54'×50' Column Grid & ESFR Fire Suppression",
      },
    ],
    suites: [
      {
        suite: "Suite 200 (North Cross-Dock Wing)",
        floor_or_building: "Building A",
        sf: 93888,
        rate_label: "$10.75 / SF / yr NNN",
        space_type: "32' Clear Industrial + 2,400 SF Spec Office (Divisible to 45,000 SF)",
        availability: "Immediate · Move-In Ready",
        status: "available",
        notes: "Est. 2026 OPEX/Tax $2.85/SF/yr (Reported)",
      },
      {
        suite: "Suite 100 (Sabine River Industrial Supply)",
        floor_or_building: "Building A",
        sf: 68400,
        rate_label: "$9.85 / SF / yr NNN (In-Place)",
        space_type: "Regional Industrial Distribution HQ",
        availability: "Leased Through Jun 2031 (Sealed Estoppel v2)",
        status: "leased",
      },
    ],
    faqs: [
      {
        q: "Can Suite 200 (93,888 SF) be demised for a mid-size industrial user?",
        a: "Yes. Ownership will demise Suite 200 down to approximately 45,000–48,000 Rentable SF with dedicated dock doors, separate metering, and a tailored office pod.",
      },
      {
        q: "What are the total estimated occupancy costs including NNN expenses?",
        a: "Asking base rent is $10.75/SF/yr NNN plus estimated 2026 NNN operating expenses and taxes of $2.85/SF/yr ($13.60/SF/yr gross equivalent, Reported by Landlord's Broker).",
      },
      {
        q: "What power, clear height, and loading specifications serve Suite 200?",
        a: "Suite 200 delivers 32' minimum clear height, 1,600A 480V 3-phase power, ESFR sprinklers, 14 dock-high doors with pit levelers, 1 drive-in ramp, and 28 dedicated trailer parking stalls.",
      },
      {
        q: "How is Portway Logistics Center tied to HCAD public records and Sealed FactLot Packets?",
        a: "The 162,288 SF building area, 10.76-acre land parcel, 2023 build year, and $20,222,072 2026 roll are verified against HCAD APN 1286270010001 (par_BDHND3J3CFSFE), with live cryptographically sealed BPO and estoppel packets linked directly to FactLot OS.",
      },
    ],
  },

  "west-loop-corporate-plaza": {
    page_mode: "for_lease",
    flyer_email_gated: false,
    banner_strip:
      "UPTOWN / WEST LOOP CLASS-A OFFICE · 48,500 SF CONTIGUOUS (FLOORS 6–8) · 4.0/1,000 COVERED GARAGE · DIRECT I-610 VISIBILITY",
    tagline:
      "Three contiguous upper tower floors (48,500 Rentable SF, divisible by 16,150 SF floorplate) in a renovated 113,299 SF Uptown / West Loop office building with direct I-610 visibility, stone lobby, tenant conference center, and structured garage.",
    building_sf_num: 113299,
    available_sf_num: 48500,
    lot_acres: 2.5,
    year_built_num: 2000,
    parking_ratio: "4.0 / 1,000 SF Covered Garage",
    clear_height: "9'6\" Finished Ceiling · Floor-to-Ceiling Glass",
    dock_doors: "Freight Elevator + Covered Loading Bay",
    secondary_agent_id: "ag_1",
    linked_deal_id: "d3",
    sealed_packet_token: "demo_tax_energy_v1",
    sealed_packet_id: "pkt_demo_tax_energy",
    highlights: [
      "48,500 Rentable SF across contiguous Floors 6, 7 & 8 (16,150–16,200 SF efficient rectangular floorplates)",
      "Crown signage opportunity facing 248,000 VPD on I-610 West Loop South between Post Oak and Memorial Park",
      "2024 lobby & amenity renovation: honed travertine reception, 45-person boardroom, and grab-and-go espresso bar",
      "4.0 / 1,000 SF covered structured parking garage with Skybridge level entry and EV charging stations",
      "HCAD-verified 113,299 SF building (APN 1360760010004 · par_FJ8GKHHG6WZ2G) with active §42.26 tax-expense stewardship",
    ],
    strong_fits: [
      "Corporate regional headquarters",
      "Energy trading & midstream engineering",
      "Trial & corporate law practice",
      "Private wealth & institutional asset management",
      "Accounting, tax & management consulting",
      "Healthcare & family office administration",
    ],
    gallery: [
      {
        url: "/images/prop-office.jpg",
        caption: "West Loop Corporate Plaza — Curtain-Wall Glass Tower & I-610 Frontage",
        span_wide: true,
      },
      {
        url: "/images/hero-houston.jpg",
        caption: "Panoramic Uptown / Galleria & Memorial Park Views From Floors 6–8",
      },
      {
        url: "/images/prop-office.jpg",
        caption: "Renovated Travertine Main Lobby, Security Concierge & Conference Center",
      },
    ],
    suites: [
      {
        suite: "Suite 800 (Top Floor — Crown Signage Eligible)",
        floor_or_building: "Floor 8",
        sf: 16200,
        rate_label: "$34.50 / SF / yr FSG",
        space_type: "Full-Floor Executive Layout · 28 Perimeter Offices + Boardroom",
        availability: "Immediate · Turnkey or $55/SF TI",
        status: "available",
      },
      {
        suite: "Suite 700 (Full Floor — Internal Stair Knock-Out Ready)",
        floor_or_building: "Floor 7",
        sf: 16150,
        rate_label: "$34.00 / SF / yr FSG",
        space_type: "Open Collaborative + 14 Glass Perimeter Offices",
        availability: "Immediate",
        status: "available",
      },
      {
        suite: "Suite 600 (Divisible to 7,500 SF)",
        floor_or_building: "Floor 6",
        sf: 16150,
        rate_label: "$33.50 / SF / yr FSG",
        space_type: "2nd-Gen Spec Suites (8,650 SF & 7,500 SF)",
        availability: "30 Days",
        status: "available",
      },
      {
        suite: "Floors 1–5 (64,799 SF Multi-Tenant Base)",
        floor_or_building: "Floors 1–5",
        sf: 64799,
        rate_label: "Stabilized In-Place Leases",
        space_type: "Legal, Private Wealth & Engineering Occupiers",
        availability: "Leased",
        status: "leased",
      },
    ],
    faqs: [
      {
        q: "Can a tenant lease a single floor or partial floor instead of all 48,500 SF?",
        a: "Yes. Floors 6, 7, and 8 can be leased together as a 48,500 SF HQ block, individually as 16,150–16,200 SF full floors, or demised on Floor 6 down to 7,500 SF.",
      },
      {
        q: "What does the $34.00/SF/yr Full-Service Gross rate include?",
        a: "The Full-Service Gross rate includes base-year building operating expenses, property taxes, 5-night janitorial service, HVAC during standard business hours, and unreserved garage parking at 4.0/1,000 SF (Reported).",
      },
      {
        q: "Is exterior building signage available along I-610 West Loop South?",
        a: "Tenants committing to two or more full floors (32,300+ SF) qualify for illuminated parapet crown signage facing 248,000 daily vehicles on I-610 West Loop South, subject to municipal sign permits.",
      },
      {
        q: "How does ownership manage Harris County property tax pass-throughs?",
        a: "Ownership actively protests annual HCAD assessments under Tex. Tax Code §42.26 (verified against APN 1360760010004 / par_FJ8GKHHG6WZ2G; see Sealed Tax Review Packet pkt_demo_tax_energy) to protect tenants from excessive base-year expense escalations.",
      },
    ],
  },

  "bayport-distribution-investment": {
    page_mode: "for_sale",
    flyer_email_gated: true,
    banner_strip:
      "INSTITUTIONAL SINGLE-TENANT NNN INVESTMENT SALE · $25,850,000 ($155.97/SF) · 6.40% REPORTED CAP · 100% LEASED · PORT OF HOUSTON",
    tagline:
      "100% NNN-leased 165,738 Gross SF rail-served port distribution asset on 11.30 acres in La Porte — 2.6 miles from Bayport Container Terminal with 6.8 years remaining WALT and 3.0% annual rent escalations.",
    building_sf_num: 165738,
    available_sf_num: 0,
    lot_acres: 11.3,
    year_built_num: 2007,
    parking_ratio: "94 Auto Spaces · 48 Heavy Container / Chassis Drops",
    clear_height: "32' Clear · Heavy 7\" Reinforced Slab",
    dock_doors: "24 Dock-High + 4 Rail-Side Doors (UP Strang Spur)",
    secondary_agent_id: "ag_3",
    linked_deal_id: "d4",
    sealed_packet_token: "demo_pitch_portway_v1",
    sealed_packet_id: "pkt_demo_pitch_portway",
    investment_metrics: {
      asking_price_dollars: 25850000,
      price_psf_dollars: 155.97,
      cap_rate_pct: 6.4,
      in_place_noi_dollars: 1654400,
      stabilized_noi_dollars: 1704032,
      occupancy_pct: 100,
      walt_years: 6.8,
      annual_escalation_pct: 3.0,
      lease_structure: "Absolute Triple-Net (NNN) · Zero Landlord Expense Responsibilities",
      tenancy_summary: "100% leased to Gulfstream Resin & Port Logistics Corp. through Sep 2033 with two 5-year fair-market renewal options.",
    },
    highlights: [
      "$25,850,000 Asking Price ($155.97/SF) — 6.40% Reported Cap Rate on $1,654,400 Year-1 NNN NOI",
      "165,738 Gross SF concrete tilt-wall facility on 11.30 acres (HCAD Verified APN 0401740000055 · par_JHSGX8E61WVTS)",
      "2.6 miles from Port Houston's Bayport Container Terminal and 4.9 miles from Barbours Cut via SH-146",
      "Active Union Pacific Strang Subdivision rail spur access + 48 heavy container/chassis staging positions",
      "Contractual 3.00% annual base rent escalations + cryptographically sealed tenant estoppel & diligence room",
    ],
    strong_fits: [
      "Institutional industrial core-plus funds",
      "1031 exchange private capital buyers",
      "Port-centric logistics REITs & family offices",
      "Net-lease (NNN) income vehicles",
    ],
    gallery: [
      {
        url: "/images/prop-bayport.jpg",
        caption: "Bayport Rail Distribution Hub — 165,738 SF Port Corridor Facility (La Porte, TX)",
        span_wide: true,
      },
      {
        url: "/images/prop-industrial.jpg",
        caption: "24 Dock-High Doors, Container Staging Yard & Heavy Reinforced Apron",
      },
      {
        url: "/images/prop-bayport.jpg",
        caption: "SH-146 / Bayport Container Terminal Freight Connectivity (2.6 Miles)",
      },
    ],
    suites: [
      {
        suite: "Entire Facility (100% Single-Tenant NNN)",
        floor_or_building: "10060 Porter Rd",
        sf: 165738,
        rate_label: "$9.98 / SF / yr NNN ($1,654,400/yr NOI)",
        space_type: "Rail-Served Port Distribution & Resin Packaging",
        availability: "100% Leased Through Sep 30, 2033 (3.0% Annual Escalations)",
        status: "leased",
      },
    ],
    faqs: [
      {
        q: "How do I access the 4-page Offering Flyer and Sealed FactLot Diligence Packet?",
        a: "Enter your work email and entity name via 'Unlock 4-Page Offering Flyer' on this page for immediate brochure download, or submit a Confidentiality / LOI request to receive a tracked recipient link to the Sealed FactLot Offering Packet.",
      },
      {
        q: "What are the in-place NOI, cap rate, and lease escalation terms?",
        a: "Reported Year-1 Net Operating Income is $1,654,400 ($9.98/SF/yr absolute NNN) with contractual 3.00% annual escalations through September 2033, representing a 6.40% cap rate at the $25,850,000 asking price (Reported by Seller's Broker).",
      },
      {
        q: "Is this asset eligible for a 1031 Tax-Deferred Exchange timeline?",
        a: "Yes. Ownership can accommodate standard 45-day identification and 180-day closing schedules under IRC §1031, tracked deterministically in FactLot Broker Deal OS.",
      },
      {
        q: "How does the asking price compare to the 2026 Harris County Appraisal District roll?",
        a: "HCAD's 2026 certified market value for APN 0401740000055 (par_JHSGX8E61WVTS) is $23,690,238 ($142.94/SF, Public Record), providing buyers transparent tax-basis predictability alongside the $25,850,000 ($155.97/SF) asking price.",
      },
    ],
  },
};

function parseFirstNumber(text: string | undefined | null): number | null {
  if (!text) return null;
  const m = String(text).replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Enriches any `BrokerWebsiteListing` (preserving all broker-saved overrides while filling
 * submarket demographics, nearby anchors, gallery, suites, and FAQs).
 */
export function enrichBrokerListing<T extends Record<string, unknown>>(
  raw: T,
  parcel?: RegistryParcelSnapshot | null,
): T & EnrichedListingFields {
  const slug = String(raw.slug ?? "");
  const name = String(raw.name ?? "Commercial Property");
  const address = String(raw.address ?? "Houston, TX");
  const submarket = String(raw.submarket ?? "Greater Houston");
  const assetClass = String(raw.asset_class ?? "industrial");
  const listingType = String(raw.listing_type ?? "for_lease") === "for_sale" ? "for_sale" : "for_lease";
  const showcase = DEMO_SHOWCASE_ENRICHMENTS[slug] ?? {};
  const tmpl = pickSubmarketTemplate(submarket, assetClass);

  const pageMode: PropertyPageMode =
    raw.page_mode === "flagship" || raw.page_mode === "for_sale" || raw.page_mode === "for_lease"
      ? raw.page_mode
      : showcase.page_mode ?? (listingType === "for_sale" ? "for_sale" : "for_lease");

  const parsedSf = parseFirstNumber(String(raw.sf ?? ""));
  const buildingSf =
    (typeof raw.building_sf_num === "number" && raw.building_sf_num > 0 ? raw.building_sf_num : null) ??
    parcel?.building_area_sf ??
    showcase.building_sf_num ??
    parsedSf ??
    null;

  const availableSf =
    (typeof raw.available_sf_num === "number" && raw.available_sf_num >= 0 ? raw.available_sf_num : null) ??
    showcase.available_sf_num ??
    (listingType === "for_sale" ? 0 : parsedSf ?? buildingSf);

  const lotAcres =
    (typeof raw.lot_acres === "number" && raw.lot_acres > 0 ? raw.lot_acres : null) ??
    (parcel?.land_area_sf ? Number((parcel.land_area_sf / 43560).toFixed(2)) : null) ??
    showcase.lot_acres ??
    null;

  const yearBuilt =
    (typeof raw.year_built_num === "number" && raw.year_built_num > 1800 ? raw.year_built_num : null) ??
    parcel?.year_built ??
    showcase.year_built_num ??
    parseFirstNumber(String(raw.spec2_val ?? "").includes("Built") ? String(raw.spec2_val) : String(raw.spec3_val ?? "")) ??
    null;

  const primaryImg = String(raw.image ?? "/images/prop-industrial.jpg");

  const defaultHighlights: string[] = [
    `${name} — ${buildingSf ? `${buildingSf.toLocaleString("en-US")} SF ` : ""}${assetClass} offering in ${submarket}`,
    `Located at ${address} with ${tmpl.traffic_vpd}`,
    raw.record_id
      ? `Linked to Harris County public appraisal record (${String(raw.record_id)}${parcel?.apn ? ` · APN ${parcel.apn}` : ""})`
      : `Positioned within Greater Houston's ${submarket} commercial corridor`,
    `Offered at ${String(raw.price_main ?? "Contact Broker")} (${String(raw.price_sub ?? "Reported by Listing Brokerage")})`,
    `Direct FactLot OS tour scheduling, space proposal / LOI intake, and 2026 TREC IABS 1-2 compliance`,
  ];

  const defaultGallery: ListingGalleryPhoto[] = [
    { url: primaryImg, caption: `${name} — Primary Architectural Exterior (${address})`, span_wide: true },
    {
      url: assetClass === "office" ? "/images/hero-houston.jpg" : assetClass === "retail" ? "/images/prop-office.jpg" : "/images/prop-bayport.jpg",
      caption: `${submarket} Corridor & Access Context`,
    },
    { url: primaryImg, caption: `${name} — Site & Operational Configuration` },
  ];

  const defaultSuites: ListingSuiteRow[] =
    listingType === "for_sale"
      ? [
          {
            suite: "Full Property Offering",
            floor_or_building: name,
            sf: buildingSf ?? parsedSf ?? 0,
            rate_label: String(raw.price_main ?? "Call for Offers"),
            space_type: `${assetClass.charAt(0).toUpperCase() + assetClass.slice(1)} Investment Asset`,
            availability: String(raw.price_sub ?? "Active Disposition"),
            status: "available",
          },
        ]
      : [
          {
            suite: "Primary Available Space",
            floor_or_building: name,
            sf: availableSf ?? buildingSf ?? 0,
            rate_label: String(raw.price_main ?? "Call for Rate"),
            space_type: `${assetClass.charAt(0).toUpperCase() + assetClass.slice(1)} Commercial Space`,
            availability: "Immediate · Contact Advisor for Tour",
            status: "available",
          },
        ];

  const defaultSaleMetrics: ListingInvestmentMetrics | null =
    listingType === "for_sale"
      ? {
          asking_price_dollars: parseFirstNumber(String(raw.price_main ?? "")),
          price_psf_dollars:
            parseFirstNumber(String(raw.price_main ?? "")) && buildingSf
              ? Number(((parseFirstNumber(String(raw.price_main ?? "")) ?? 0) / buildingSf).toFixed(2))
              : null,
          cap_rate_pct: null,
          in_place_noi_dollars: null,
          occupancy_pct: 100,
          walt_years: null,
          lease_structure: "Commercial Investment Sale (Reported Terms)",
          tenancy_summary: String(raw.description ?? ""),
        }
      : null;

  const defaultFlagshipComponents: ListingFlagshipComponent[] =
    pageMode === "flagship"
      ? [
          {
            id: "comp-1",
            badge: `Primary Component · ${submarket}`,
            title: `${name} — Anchor Commercial Space`,
            subtitle: `${String(raw.sf ?? "Flexible SF")} · ${String(raw.price_main ?? "Call for Terms")}`,
            description: String(raw.description ?? ""),
            image: primaryImg,
            bullets: defaultHighlights.slice(0, 4),
            cta_label: "Inquire about anchor space",
            space_category: "Anchor Commercial Space",
          },
          {
            id: "comp-2",
            badge: `Complementary Suites · ${submarket}`,
            title: "Boutique & Executive Suite Configurations",
            subtitle: "Flexible demising & turnkey build-out options",
            description: `Designed for businesses seeking an institutional ${submarket} address with on-site parking and direct advisor responsiveness.`,
            image: "/images/prop-office.jpg",
            bullets: [
              "Flexible suite sizing and multi-year TI structures",
              "High-income surrounding residential & daytime employment base",
              "Direct access to major Greater Houston highway arteries",
              "Streamlined FactLot OS proposal & lease execution workflow",
            ],
            cta_label: "Inquire about suite options",
            space_category: "Boutique / Executive Suite",
          },
        ]
      : [];

  const defaultWhyCards: ListingWhyCard[] = [
    {
      title: `${submarket} trade-area strength`,
      body: `Supported by ${tmpl.demographics.pop_3mi.toLocaleString("en-US")} residents and $${Math.round(tmpl.demographics.income_3mi / 1000)}K average household income within 3 miles (${tmpl.demographics.source_citation}).`,
    },
    {
      title: "High-visibility corridor connectivity",
      body: `Direct regional access backed by ${tmpl.traffic_vpd}.`,
    },
    {
      title: "Public-record HCAD transparency",
      body: raw.record_id
        ? `Matched to FactLot Record ${String(raw.record_id)} so prospective tenants, buyers, and lenders can verify county roll history alongside broker-reported terms.`
        : "Every square-footage and pricing figure is clearly separated by provenance (Public Record vs. Broker Reported).",
    },
    {
      title: "Connected directly to FactLot Deal OS",
      body: "Tour requests, space proposals, flyer unlocks, and structured LOIs route straight to the listing advisor's live pipeline and Sealed Packet workflow.",
    },
  ];

  const defaultFaqs: ListingFaqItem[] = [
    {
      q: `What space or offering is currently available at ${name}?`,
      a: `${name} (${address}) currently offers ${String(raw.sf || "commercial space")} (${String(raw.badge || listingType)}) at ${String(raw.price_main || "contact broker for pricing")}.`,
    },
    {
      q: "How can I download the 4-page property flyer and TREC IABS 1-2 disclosure?",
      a: "Use the 'Download 4-Page Flyer' button in the hero or inquiry sidebar to view or download the printable 4-page brochure including property specs, 1/3/5-mile demographics, trade-area ring map, and completed 2026 TREC Form IABS 1-2.",
    },
    {
      q: "How do I schedule a private tour or submit a Lease Proposal / Purchase LOI?",
      a: "Use the interactive Tour & Proposal form on this page to book a site tour, submit space requirements, or transmit a structured Lease Proposal / Purchase LOI directly into the brokerage's FactLot Deal OS.",
    },
  ];

  return {
    ...raw,
    page_mode: pageMode,
    flyer_email_gated:
      typeof raw.flyer_email_gated === "boolean"
        ? raw.flyer_email_gated
        : Boolean(showcase.flyer_email_gated ?? false),
    banner_strip:
      (typeof raw.banner_strip === "string" && raw.banner_strip.trim() ? raw.banner_strip.trim() : null) ??
      showcase.banner_strip ??
      `${pageMode === "for_sale" ? "INVESTMENT SALE" : pageMode === "flagship" ? "FLAGSHIP SHOWCASE" : "NOW LEASING"} · ${name} · ${submarket}`,
    tagline:
      (typeof raw.tagline === "string" && raw.tagline.trim() ? raw.tagline.trim() : null) ??
      showcase.tagline ??
      String(raw.description ?? ""),
    building_sf_num: buildingSf,
    available_sf_num: availableSf,
    lot_acres: lotAcres,
    year_built_num: yearBuilt,
    zoning_or_restrictions:
      (typeof raw.zoning_or_restrictions === "string" && raw.zoning_or_restrictions.trim() ? raw.zoning_or_restrictions.trim() : null) ??
      tmpl.zoning_or_restrictions,
    parking_ratio:
      (typeof raw.parking_ratio === "string" && raw.parking_ratio.trim() ? raw.parking_ratio.trim() : null) ??
      showcase.parking_ratio ??
      (assetClass === "office" ? "4.0 / 1,000 SF Garage" : assetClass === "retail" ? "5.0 / 1,000 SF Surface" : "Auto + Trailer Staging"),
    clear_height:
      (typeof raw.clear_height === "string" && raw.clear_height.trim() ? raw.clear_height.trim() : null) ??
      showcase.clear_height ??
      (String(raw.spec2_lbl ?? "").toLowerCase().includes("clear") ? String(raw.spec2_val) : null),
    dock_doors:
      (typeof raw.dock_doors === "string" && raw.dock_doors.trim() ? raw.dock_doors.trim() : null) ??
      showcase.dock_doors ??
      null,
    traffic_vpd:
      (typeof raw.traffic_vpd === "string" && raw.traffic_vpd.trim() ? raw.traffic_vpd.trim() : null) ??
      tmpl.traffic_vpd,
    lat: (typeof raw.lat === "number" ? raw.lat : null) ?? tmpl.lat,
    lng: (typeof raw.lng === "number" ? raw.lng : null) ?? tmpl.lng,
    secondary_agent_id:
      (typeof raw.secondary_agent_id === "string" && raw.secondary_agent_id ? raw.secondary_agent_id : null) ??
      showcase.secondary_agent_id ??
      null,
    linked_deal_id:
      (typeof raw.linked_deal_id === "string" && raw.linked_deal_id ? raw.linked_deal_id : null) ??
      showcase.linked_deal_id ??
      null,
    sealed_packet_token:
      (typeof raw.sealed_packet_token === "string" && raw.sealed_packet_token ? raw.sealed_packet_token : null) ??
      showcase.sealed_packet_token ??
      null,
    sealed_packet_id:
      (typeof raw.sealed_packet_id === "string" && raw.sealed_packet_id ? raw.sealed_packet_id : null) ??
      showcase.sealed_packet_id ??
      null,
    highlights:
      Array.isArray(raw.highlights) && raw.highlights.length > 0
        ? (raw.highlights as string[])
        : showcase.highlights ?? defaultHighlights,
    strong_fits:
      Array.isArray(raw.strong_fits) && raw.strong_fits.length > 0
        ? (raw.strong_fits as string[])
        : showcase.strong_fits ?? ["Regional Corporate Occupier", "Institutional Investor", "Houston Growth Operator"],
    gallery:
      Array.isArray(raw.gallery) && raw.gallery.length > 0
        ? (raw.gallery as ListingGalleryPhoto[])
        : showcase.gallery ?? defaultGallery,
    suites:
      Array.isArray(raw.suites) && raw.suites.length > 0
        ? (raw.suites as ListingSuiteRow[])
        : showcase.suites ?? defaultSuites,
    investment_metrics:
      raw.investment_metrics && typeof raw.investment_metrics === "object"
        ? (raw.investment_metrics as ListingInvestmentMetrics)
        : showcase.investment_metrics ?? defaultSaleMetrics,
    flagship_components:
      Array.isArray(raw.flagship_components) && raw.flagship_components.length > 0
        ? (raw.flagship_components as ListingFlagshipComponent[])
        : showcase.flagship_components ?? defaultFlagshipComponents,
    why_cards:
      Array.isArray(raw.why_cards) && raw.why_cards.length > 0
        ? (raw.why_cards as ListingWhyCard[])
        : showcase.why_cards ?? defaultWhyCards,
    demographics:
      raw.demographics && typeof raw.demographics === "object"
        ? (raw.demographics as ListingDemographics)
        : tmpl.demographics,
    nearby_anchors:
      Array.isArray(raw.nearby_anchors) && raw.nearby_anchors.length > 0
        ? (raw.nearby_anchors as ListingNearbyAnchor[])
        : tmpl.nearby_anchors,
    faqs:
      Array.isArray(raw.faqs) && raw.faqs.length > 0
        ? (raw.faqs as ListingFaqItem[])
        : showcase.faqs ?? defaultFaqs,
  };
}

/** 1-Click CMS Auto-Hydration Helper (HCAD Parcel Snapshot + Submarket Intelligence). */
export function buildHydratedListingDraft(
  input: {
    name?: string;
    address?: string;
    submarket?: string;
    asset_class?: string;
    listing_type?: string;
    page_mode?: string;
    record_id?: string;
    price_main?: string;
  },
  parcel: RegistryParcelSnapshot | null,
) {
  const assetClass = (["industrial", "office", "retail"].includes(String(input.asset_class ?? parcel?.property_type ?? "").toLowerCase())
    ? String(input.asset_class ?? parcel?.property_type).toLowerCase()
    : "industrial") as "industrial" | "office" | "retail";
  const listingType = String(input.listing_type) === "for_sale" ? "for_sale" : "for_lease";
  const pageMode: PropertyPageMode =
    input.page_mode === "flagship" || input.page_mode === "for_sale" || input.page_mode === "for_lease"
      ? input.page_mode
      : listingType === "for_sale"
        ? "for_sale"
        : "for_lease";
  const submarket = String(input.submarket ?? "").trim() || "North Beltway 8 / Port Feeder";
  const address =
    String(input.address ?? "").trim() ||
    (parcel?.address ? `${parcel.address} · ${parcel.city ?? "Houston"}, TX ${parcel.postal_code ?? ""}`.trim() : "Houston, TX");
  const name =
    String(input.name ?? "").trim() ||
    (parcel?.address ? `${parcel.address} Commercial Center` : "Houston Commercial Offering");
  const sfText = parcel?.building_area_sf
    ? `${parcel.building_area_sf.toLocaleString("en-US")} ${listingType === "for_sale" ? "Gross" : "Rentable"} SF`
    : "";

  const seed = enrichBrokerListing(
    {
      slug: "",
      name,
      address,
      submarket,
      asset_class: assetClass,
      listing_type: listingType,
      page_mode: pageMode,
      record_id: input.record_id ?? parcel?.record_id ?? "",
      sf: sfText,
      price_main: input.price_main || (listingType === "for_sale" ? "Call for Offers" : "Call for Rate"),
      price_sub:
        listingType === "for_sale"
          ? "Reported Asking Guidance · Seller's Broker"
          : "Reported Asking Terms · Landlord's Broker",
      spec2_val: parcel?.year_built ? `${parcel.year_built} Built` : assetClass === "industrial" ? "32' Clear" : "Class-A",
      spec2_lbl: parcel?.year_built ? "HCAD Vintage" : "Specification",
      spec3_val: parcel?.land_area_sf ? `${(parcel.land_area_sf / 43560).toFixed(2)} Acres` : "On-Site Parking",
      spec3_lbl: parcel?.land_area_sf ? "HCAD Land Area" : "Parking",
      description: `${name} at ${address} (${submarket})${parcel?.building_area_sf ? ` comprises ${parcel.building_area_sf.toLocaleString("en-US")} SF` : ""}${parcel?.year_built ? ` built in ${parcel.year_built}` : ""}${parcel?.latest_total_value ? ` with a ${parcel.latest_tax_year ?? 2026} HCAD certified roll value of $${parcel.latest_total_value.toLocaleString("en-US")}` : ""}.`,
    },
    parcel,
  );

  return {
    parcel_matched: Boolean(parcel),
    parcel_snapshot: parcel,
    hydrated: seed,
  };
}

// ============================================================================
// ZERO-DEPENDENCY 4-PAGE VECTOR PDF FLYER GENERATOR (PDF 1.4)
// Pages 1–3: Landscape (792 x 612 pt) CRECO Editorial Marketing Sheets
// Page 4:    Portrait  (612 x 792 pt) Completed 2026 TREC Form IABS 1-2
// ============================================================================

function pdfCleanText(input: unknown): string {
  return String(input ?? "")
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2022|\u00B7/g, " | ")
    .replace(/\u2192/g, "->")
    .replace(/\u00A7/g, "Sec. ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pdfEsc(s: string): string {
  return pdfCleanText(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapLines(text: string, maxChars: number, maxLines = 6): string[] {
  const words = pdfCleanText(text).split(" ").filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += " " + w;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

function trackedUpper(text: string, maxLen = 34): string {
  const t = pdfCleanText(text).toUpperCase().slice(0, maxLen);
  return t.split("").join(" ");
}

function fmtUsdPlain(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return "$" + Math.round(n).toLocaleString("en-US");
}

class PdfCanvas {
  ops: string[] = [];

  rectFill(x: number, y: number, w: number, h: number, rgb: [number, number, number]) {
    this.ops.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  }

  rectStroke(x: number, y: number, w: number, h: number, rgb: [number, number, number], lw = 0.7) {
    this.ops.push(`${lw.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
  }

  line(x1: number, y1: number, x2: number, y2: number, rgb: [number, number, number], lw = 0.7, dash?: string) {
    this.ops.push("q");
    if (dash) this.ops.push(`${dash} 0 d`);
    this.ops.push(`${lw.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`);
    this.ops.push("Q");
  }

  circle(cx: number, cy: number, r: number, rgb: [number, number, number], fill = false, lw = 1.1, dash?: string) {
    const k = 0.5522847498 * r;
    this.ops.push("q");
    if (dash) this.ops.push(`${dash} 0 d`);
    if (fill) {
      this.ops.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg`);
    } else {
      this.ops.push(`${lw.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG`);
    }
    this.ops.push(
      `${(cx + r).toFixed(1)} ${cy.toFixed(1)} m ` +
      `${(cx + r).toFixed(1)} ${(cy + k).toFixed(1)} ${(cx + k).toFixed(1)} ${(cy + r).toFixed(1)} ${cx.toFixed(1)} ${(cy + r).toFixed(1)} c ` +
      `${(cx - k).toFixed(1)} ${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)} ${(cy + k).toFixed(1)} ${(cx - r).toFixed(1)} ${cy.toFixed(1)} c ` +
      `${(cx - r).toFixed(1)} ${(cy - k).toFixed(1)} ${(cx - k).toFixed(1)} ${(cy - r).toFixed(1)} ${cx.toFixed(1)} ${(cy - r).toFixed(1)} c ` +
      `${(cx + k).toFixed(1)} ${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)} ${(cy - k).toFixed(1)} ${(cx + r).toFixed(1)} ${cy.toFixed(1)} c ` +
      (fill ? "f" : "S"),
    );
    this.ops.push("Q");
  }

  text(x: number, y: number, str: string, font: "F1" | "F2" | "F3", size: number, rgb: [number, number, number]) {
    this.ops.push(
      `BT /${font} ${size.toFixed(1)} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${pdfEsc(str)}) Tj ET`,
    );
  }
}

export function generateFourPageListingFlyerPdf(opts: {
  listing: Record<string, unknown> & EnrichedListingFields;
  firm: {
    name: string;
    domain: string;
    trec_broker_license: string;
    office_address: string;
    phone: string;
  };
  primaryAdvisor: { name: string; title: string; license_number: string; email: string; phone: string };
  secondaryAdvisor?: { name: string; title: string; license_number: string; email: string; phone: string } | null;
  designatedBroker: { name: string; license_number: string; email: string; phone: string };
  parcel?: RegistryParcelSnapshot | null;
  isDemo?: boolean;
}): Uint8Array {
  const { listing, firm, primaryAdvisor, secondaryAdvisor, designatedBroker, parcel, isDemo } = opts;
  const CREAM: [number, number, number] = [0.980, 0.973, 0.961];
  const WHITE: [number, number, number] = [1, 1, 1];
  const CHARCOAL: [number, number, number] = [0.102, 0.098, 0.090];
  const CHARCOAL_SOFT: [number, number, number] = [0.165, 0.161, 0.149];
  const GOLD: [number, number, number] = [0.773, 0.647, 0.353];
  const GOLD_DARK: [number, number, number] = [0.580, 0.455, 0.196];
  const MUTED: [number, number, number] = [0.380, 0.376, 0.365];
  const HAIRLINE: [number, number, number] = [0.875, 0.859, 0.827];

  const modeBadge =
    listing.page_mode === "flagship"
      ? "FLAGSHIP SHOWCASE"
      : listing.listing_type === "for_sale"
        ? "INVESTMENT SALE"
        : "FOR LEASE";

  const drawLandscapeChrome = (p: PdfCanvas, sectionLabel: string, pageNo: number) => {
    // Background & Header
    p.rectFill(0, 0, 792, 612, WHITE);
    p.text(36, 578, trackedUpper(String(listing.name ?? "COMMERCIAL OFFERING"), 32), "F2", 10.5, CHARCOAL);
    p.text(36, 563, `${String(listing.address ?? "")}  |  ${String(listing.submarket ?? "Greater Houston")}`, "F1", 8.5, MUTED);
    p.text(545, 578, trackedUpper(sectionLabel, 22), "F2", 8.5, GOLD_DARK);
    p.text(722, 563, `PAGE ${pageNo} OF 4`, "F1", 7.5, MUTED);
    p.line(36, 553, 756, 553, HAIRLINE, 0.8);

    // Charcoal Contact Footer + Firm Logo Cutout (CRECO Flyer Frame)
    p.line(0, 56, 792, 56, GOLD, 1.8);
    p.rectFill(0, 0, 792, 55, CHARCOAL);
    const adv1 = `${primaryAdvisor.name.toUpperCase()} (${primaryAdvisor.license_number})  |  ${primaryAdvisor.phone || firm.phone}  |  ${primaryAdvisor.email}`;
    p.text(36, 36, adv1, "F2", 8.0, WHITE);
    if (secondaryAdvisor && secondaryAdvisor.name !== primaryAdvisor.name) {
      const adv2 = `${secondaryAdvisor.name.toUpperCase()} (${secondaryAdvisor.license_number})  |  ${secondaryAdvisor.phone || firm.phone}  |  ${secondaryAdvisor.email}`;
      p.text(36, 23, adv2, "F1", 7.8, GOLD);
    } else {
      p.text(36, 23, `${firm.name} (${firm.trec_broker_license})  |  ${firm.office_address}`, "F1", 7.8, GOLD);
    }
    p.text(
      36,
      10,
      `${firm.domain}${isDemo ? "  |  FACTLOT DEMO SANDBOX SAMPLE BROCHURE" : ""}  |  Figures as stated in cited public records or broker-reported schedules.`,
      "F1",
      7.0,
      [0.72, 0.72, 0.70],
    );
    // Right white firm cutout box
    p.rectFill(626, 8, 134, 39, WHITE);
    p.rectStroke(626, 8, 134, 39, GOLD, 0.9);
    p.text(636, 29, String(firm.name).slice(0, 22).toUpperCase(), "F2", 8.2, CHARCOAL);
    p.text(636, 16, String(firm.trec_broker_license).slice(0, 26), "F1", 7.2, GOLD_DARK);
  };

  // ---------------- PAGE 1: COVER, HIGHLIGHTS, SPECS & 1/3/5-MI DEMOGRAPHICS ----------------
  const p1 = new PdfCanvas();
  drawLandscapeChrome(p1, modeBadge, 1);

  // Hero Architectural Banner (Upper Half)
  p1.rectFill(36, 330, 720, 212, CHARCOAL_SOFT);
  p1.rectStroke(36, 330, 720, 212, GOLD, 1.0);
  // Subtle architectural grid lines inside hero graphic
  p1.line(36, 480, 756, 480, [0.22, 0.21, 0.19], 0.5);
  p1.line(480, 330, 480, 542, [0.24, 0.23, 0.20], 0.6);
  // Top-left gold/black mode badge
  p1.rectFill(52, 502, 168, 24, CHARCOAL);
  p1.rectStroke(52, 502, 168, 24, GOLD, 0.9);
  p1.text(62, 511, trackedUpper(modeBadge, 18), "F2", 7.8, GOLD);

  // Right KPI callout inside hero
  p1.text(500, 508, "OFFERING TERMS (REPORTED)", "F2", 8.0, GOLD);
  p1.text(500, 487, String(listing.price_main ?? "Contact Advisor"), "F2", 16.5, WHITE);
  for (const [idx, ln] of wrapLines(String(listing.price_sub ?? ""), 38, 2).entries()) {
    p1.text(500, 470 - idx * 12, ln, "F1", 8.2, [0.84, 0.83, 0.80]);
  }
  p1.text(500, 434, "FACTLOT PUBLIC-RECORD ANCHOR", "F2", 7.6, GOLD);
  p1.text(
    500,
    420,
    `${String(listing.record_id || "Unlinked")}${parcel?.apn ? ` (HCAD APN ${parcel.apn})` : ""}`,
    "F1",
    8.5,
    WHITE,
  );
  if (parcel?.latest_total_value) {
    p1.text(500, 406, `${parcel.latest_tax_year ?? 2026} Certified Roll: ${fmtUsdPlain(parcel.latest_total_value)}`, "F1", 8.5, [0.76, 0.92, 0.82]);
  }

  // Hero Headline & Tagline
  p1.text(52, 464, String(listing.name ?? ""), "F3", 20.0, WHITE);
  for (const [idx, ln] of wrapLines(String(listing.tagline || listing.description || ""), 64, 3).entries()) {
    p1.text(52, 440 - idx * 13, ln, "F1", 9.2, [0.89, 0.88, 0.85]);
  }
  // Translucent dark bottom banner strip inside hero
  p1.rectFill(36, 330, 720, 32, CHARCOAL);
  p1.line(36, 362, 756, 362, GOLD, 0.9);
  p1.text(52, 342, String(listing.banner_strip ?? "").slice(0, 108), "F2", 8.2, GOLD);

  // Lower 3-Column Data Grid
  // Column 1: PROPERTY HIGHLIGHTS (x: 36..276)
  p1.rectFill(36, 70, 236, 246, CREAM);
  p1.rectStroke(36, 70, 236, 246, HAIRLINE, 0.7);
  p1.text(48, 298, "P R O P E R T Y   H I G H L I G H T S", "F2", 8.3, GOLD_DARK);
  p1.line(48, 292, 260, 292, GOLD, 0.7);
  let hy = 276;
  for (const h of (listing.highlights ?? []).slice(0, 5)) {
    p1.circle(52, hy + 2.5, 2.1, GOLD, true);
    const wrapped = wrapLines(h, 36, 3);
    for (const ln of wrapped) {
      p1.text(60, hy, ln, "F1", 8.0, CHARCOAL);
      hy -= 10.5;
    }
    hy -= 4;
    if (hy < 82) break;
  }

  // Column 2: THE PROPERTY & HCAD SPECS (x: 284..516)
  p1.rectFill(284, 70, 232, 246, WHITE);
  p1.rectStroke(284, 70, 232, 246, HAIRLINE, 0.7);
  p1.text(296, 298, "P R O P E R T Y   S P E C S", "F2", 8.3, GOLD_DARK);
  p1.line(296, 292, 504, 292, GOLD, 0.7);
  const specRows: Array<[string, string]> = [
    ["Offering Space", String(listing.sf || (listing.available_sf_num ? `${listing.available_sf_num.toLocaleString("en-US")} SF` : "-"))],
    ["Building Area", listing.building_sf_num ? `${listing.building_sf_num.toLocaleString("en-US")} SF (HCAD)` : String(listing.sf || "-")],
    ["Land / Lot Size", listing.lot_acres ? `${listing.lot_acres} Acres (HCAD)` : "Urban Parcel"],
    ["Year Built", listing.year_built_num ? String(listing.year_built_num) : String(listing.spec2_val || "-")],
    ["Clear / Parking", String(listing.clear_height || listing.parking_ratio || listing.spec3_val || "-").slice(0, 26)],
    ["2026 HCAD Roll", parcel?.latest_total_value ? `${fmtUsdPlain(parcel.latest_total_value)} (Public)` : "See Roll Schedule"],
    ["Submarket", String(listing.submarket || "Greater Houston").slice(0, 26)],
  ];
  let sy = 274;
  for (const [k, v] of specRows) {
    p1.text(296, sy, k, "F1", 8.0, MUTED);
    p1.text(384, sy, v.slice(0, 24), "F2", 8.0, CHARCOAL);
    p1.line(296, sy - 6, 504, sy - 6, HAIRLINE, 0.5);
    sy -= 26;
  }

  // Column 3: DEMOGRAPHICS 1 / 3 / 5 MI (x: 528..756)
  p1.rectFill(528, 70, 228, 246, CREAM);
  p1.rectStroke(528, 70, 228, 246, HAIRLINE, 0.7);
  p1.text(540, 298, "D E M O G R A P H I C S", "F2", 8.3, GOLD_DARK);
  p1.line(540, 292, 744, 292, GOLD, 0.7);
  const dm = listing.demographics!;
  p1.text(540, 274, "METRIC", "F2", 7.4, MUTED);
  p1.text(620, 274, "1 MI", "F2", 7.4, GOLD_DARK);
  p1.text(664, 274, "3 MI", "F2", 7.4, GOLD_DARK);
  p1.text(708, 274, "5 MI", "F2", 7.4, GOLD_DARK);
  p1.line(540, 268, 744, 268, HAIRLINE, 0.6);

  const demoRows: Array<[string, string, string, string]> = [
    ["Population", dm.pop_1mi.toLocaleString("en-US"), dm.pop_3mi.toLocaleString("en-US"), dm.pop_5mi.toLocaleString("en-US")],
    ["Households", dm.hh_1mi.toLocaleString("en-US"), dm.hh_3mi.toLocaleString("en-US"), dm.hh_5mi.toLocaleString("en-US")],
    ["Avg HH Inc.", `$${Math.round(dm.income_1mi / 1000)}K`, `$${Math.round(dm.income_3mi / 1000)}K`, `$${Math.round(dm.income_5mi / 1000)}K`],
  ];
  let dy = 250;
  for (const [lbl, c1, c3, c5] of demoRows) {
    p1.text(540, dy, lbl, "F1", 8.0, CHARCOAL);
    p1.text(618, dy, c1, "F2", 8.0, CHARCOAL);
    p1.text(662, dy, c3, "F2", 8.0, CHARCOAL);
    p1.text(706, dy, c5, "F2", 8.0, CHARCOAL);
    p1.line(540, dy - 7, 744, dy - 7, HAIRLINE, 0.5);
    dy -= 28;
  }
  p1.text(540, 158, `3-Mi Daytime Jobs: ${dm.daytime_emp_3mi.toLocaleString("en-US")}`, "F2", 8.0, CHARCOAL);
  for (const [idx, ln] of wrapLines(`Corridor Traffic: ${listing.traffic_vpd ?? ""}`, 36, 2).entries()) {
    p1.text(540, 140 - idx * 11, ln, "F1", 7.5, MUTED);
  }
  for (const [idx, ln] of wrapLines(`Source: ${dm.source_citation}`, 38, 2).entries()) {
    p1.text(540, 102 - idx * 10, ln, "F1", 6.8, MUTED);
  }

  // ---------------- PAGE 2: SPACE / INVESTMENT SCHEDULE & 5-YEAR HCAD ROLL ----------------
  const p2 = new PdfCanvas();
  drawLandscapeChrome(p2, "THE PROPERTY & SCHEDULE", 2);

  p2.text(36, 528, "SPACE AVAILABILITY & TENANCY SCHEDULE (BROKER REPORTED)", "F2", 9.5, GOLD_DARK);
  p2.rectFill(36, 504, 720, 18, CHARCOAL);
  p2.text(46, 510, "SUITE / COMPONENT", "F2", 7.6, GOLD);
  p2.text(225, 510, "RENTABLE SF", "F2", 7.6, GOLD);
  p2.text(305, 510, "ASKING RATE / TERMS", "F2", 7.6, GOLD);
  p2.text(455, 510, "CONFIGURATION & AVAILABILITY", "F2", 7.6, GOLD);

  let tbY = 486;
  for (const s of (listing.suites ?? []).slice(0, 6)) {
    p2.text(46, tbY, String(s.suite).slice(0, 30), "F2", 8.2, CHARCOAL);
    p2.text(225, tbY, `${Number(s.sf || 0).toLocaleString("en-US")} SF`, "F2", 8.2, CHARCOAL);
    p2.text(305, tbY, String(s.rate_label).slice(0, 26), "F1", 8.0, CHARCOAL);
    p2.text(455, tbY, `${s.space_type} | ${s.availability}`.slice(0, 54), "F1", 7.8, MUTED);
    p2.line(36, tbY - 8, 756, tbY - 8, HAIRLINE, 0.6);
    tbY -= 25;
  }

  // Left Lower Box: Investment Metrics or Strong Fits
  p2.rectFill(36, 74, 350, 235, CREAM);
  p2.rectStroke(36, 74, 350, 235, HAIRLINE, 0.7);
  if (listing.investment_metrics) {
    const im = listing.investment_metrics;
    p2.text(48, 290, "INVESTMENT UNDERWRITING SUMMARY (REPORTED)", "F2", 8.5, GOLD_DARK);
    p2.line(48, 284, 374, 284, GOLD, 0.7);
    const invRows: Array<[string, string]> = [
      ["Asking Price", fmtUsdPlain(im.asking_price_dollars)],
      ["Price Per Gross SF", im.price_psf_dollars ? `$${im.price_psf_dollars.toFixed(2)} / SF` : "-"],
      ["Reported Cap Rate", im.cap_rate_pct ? `${im.cap_rate_pct.toFixed(2)}%` : "-"],
      ["Year-1 In-Place NOI", fmtUsdPlain(im.in_place_noi_dollars)],
      ["Occupancy & WALT", `${im.occupancy_pct ?? 100}% Occupied | ${im.walt_years ?? "-"} Yrs WALT`],
      ["Lease Structure", im.lease_structure.slice(0, 42)],
    ];
    let iy = 266;
    for (const [k, v] of invRows) {
      p2.text(48, iy, k, "F1", 8.0, MUTED);
      p2.text(172, iy, v, "F2", 8.2, CHARCOAL);
      p2.line(48, iy - 6, 374, iy - 6, HAIRLINE, 0.5);
      iy -= 24;
    }
    for (const [idx, ln] of wrapLines(im.tenancy_summary, 58, 2).entries()) {
      p2.text(48, 108 - idx * 11, ln, "F1", 7.6, CHARCOAL);
    }
  } else {
    p2.text(48, 290, "TARGET CONCEPTS & ARCHITECTURAL FEATURES", "F2", 8.5, GOLD_DARK);
    p2.line(48, 284, 374, 284, GOLD, 0.7);
    let fy = 266;
    for (const fit of (listing.strong_fits ?? []).slice(0, 7)) {
      p2.circle(53, fy + 2.5, 2.0, GOLD, true);
      p2.text(62, fy, fit, "F1", 8.3, CHARCOAL);
      fy -= 18;
    }
    p2.text(48, 118, `Zoning / Deed Status:`, "F2", 7.8, MUTED);
    for (const [idx, ln] of wrapLines(String(listing.zoning_or_restrictions ?? ""), 58, 2).entries()) {
      p2.text(48, 105 - idx * 11, ln, "F1", 7.6, CHARCOAL);
    }
  }

  // Right Lower Box: HCAD Public-Record Provenance Ledger
  p2.rectFill(398, 74, 358, 235, WHITE);
  p2.rectStroke(398, 74, 358, 235, HAIRLINE, 0.7);
  p2.text(410, 290, "HARRIS COUNTY (HCAD) PUBLIC-RECORD PROVENANCE", "F2", 8.5, GOLD_DARK);
  p2.line(410, 284, 744, 284, GOLD, 0.7);
  p2.text(410, 266, `FactLot Record ID: ${String(listing.record_id || "Unlinked")}   |   APN: ${parcel?.apn ?? "See County Roll"}`, "F2", 8.0, CHARCOAL);
  p2.text(410, 250, "TAX YEAR", "F2", 7.4, MUTED);
  p2.text(480, 250, "LAND", "F2", 7.4, MUTED);
  p2.text(565, 250, "IMPROVEMENT", "F2", 7.4, MUTED);
  p2.text(665, 250, "CERTIFIED TOTAL", "F2", 7.4, MUTED);
  p2.line(410, 244, 744, 244, HAIRLINE, 0.6);

  const rawRollVals = parcel?.values ?? [];
  const marketOnly = rawRollVals.filter((rv) => String(rv.value_type ?? "").toLowerCase() === "market");
  const seenTaxYrs = new Set<number>();
  const rollRows = (marketOnly.length > 0 ? marketOnly : rawRollVals)
    .filter((rv) => {
      if (!rv.tax_year || seenTaxYrs.has(rv.tax_year)) return false;
      seenTaxYrs.add(rv.tax_year);
      return true;
    })
    .slice(0, 5);
  let ry = 228;
  if (rollRows.length > 0) {
    for (const rv of rollRows) {
      p2.text(410, ry, String(rv.tax_year), "F2", 8.0, CHARCOAL);
      p2.text(480, ry, fmtUsdPlain(rv.land), "F1", 8.0, MUTED);
      p2.text(565, ry, fmtUsdPlain(rv.improvement), "F1", 8.0, MUTED);
      p2.text(665, ry, fmtUsdPlain(rv.total), "F2", 8.0, CHARCOAL);
      p2.line(410, ry - 6, 744, ry - 6, HAIRLINE, 0.5);
      ry -= 22;
    }
  } else {
    p2.text(410, ry, "Connect live HCAD Record ID in CMS to print 5-year certified roll.", "F1", 8.0, MUTED);
  }
  p2.text(410, 90, "Provenance Separation: County roll & SF = Public Record; Asking terms = Broker Reported.", "F1", 7.2, MUTED);

  // ---------------- PAGE 3: VECTOR TRADE-AREA MAP, 1/3/5-MI RINGS & NEARBY ANCHORS ----------------
  const p3 = new PdfCanvas();
  drawLandscapeChrome(p3, "TRADE AREA & CORRIDORS", 3);

  // Map Canvas Background (Muted Warm Map Tan like CRECO Page 3)
  p3.rectFill(36, 72, 720, 468, [0.953, 0.941, 0.914]);
  p3.rectStroke(36, 72, 720, 468, HAIRLINE, 0.8);

  // Stylized Houston Highway Corridors & Waterway Vector Geometry
  p3.line(36, 306, 756, 306, [0.83, 0.79, 0.71], 4.5); // Primary East-West Freeway (I-10 / SH-225)
  p3.line(470, 72, 470, 540, [0.83, 0.79, 0.71], 4.0); // Primary North-South Loop (Beltway 8 / I-610 / SH-146)
  p3.line(180, 72, 690, 540, [0.88, 0.85, 0.79], 2.2); // Secondary Arterial
  p3.line(36, 175, 756, 215, [0.76, 0.85, 0.91], 3.2); // Bayou / Ship Channel Waterway

  const cx = 470;
  const cy = 306;
  // Concentric 1 MI, 3 MI, 5 MI dashed gold rings
  p3.circle(cx, cy, 46, GOLD_DARK, false, 1.1, "[4 3]");
  p3.circle(cx, cy, 112, GOLD_DARK, false, 1.1, "[5 4]");
  p3.circle(cx, cy, 184, GOLD_DARK, false, 1.1, "[6 4]");
  p3.text(cx + 34, cy + 34, "1 MI", "F2", 7.5, GOLD_DARK);
  p3.text(cx + 82, cy + 82, "3 MI", "F2", 7.5, GOLD_DARK);
  p3.text(cx + 134, cy + 134, "5 MI", "F2", 7.5, GOLD_DARK);

  // Numbered Anchor Pins
  for (const anc of (listing.nearby_anchors ?? []).slice(0, 5)) {
    const ax = cx + (anc.dx ?? 0.3) * 190;
    const ay = cy + (anc.dy ?? 0.2) * 175;
    p3.circle(ax, ay, 8.5, CHARCOAL, true);
    p3.circle(ax, ay, 8.5, GOLD, false, 1.0);
    p3.text(ax - 2.5, ay - 2.8, String(anc.rank), "F2", 7.8, GOLD);
  }

  // Center Subject Gold Pin + Label Callout
  p3.circle(cx, cy, 9, GOLD, true);
  p3.circle(cx, cy, 4, CHARCOAL, true);
  p3.rectFill(cx - 88, cy + 14, 176, 22, CHARCOAL);
  p3.rectStroke(cx - 88, cy + 14, 176, 22, GOLD, 1.0);
  p3.text(cx - 80, cy + 22, String(listing.name ?? "SUBJECT").toUpperCase().slice(0, 27), "F2", 7.6, GOLD);

  // Top-Left Overlay Card: NEARBY ANCHORS & CORRIDORS (CRECO Charcoal Card)
  p3.rectFill(50, 336, 232, 188, CHARCOAL);
  p3.rectStroke(50, 336, 232, 188, GOLD, 0.9);
  p3.text(62, 506, "N E A R B Y   A N C H O R S", "F2", 8.2, GOLD);
  p3.line(62, 499, 270, 499, [0.28, 0.27, 0.25], 0.7);
  let ay = 481;
  for (const anc of (listing.nearby_anchors ?? []).slice(0, 5)) {
    p3.circle(68, ay + 3, 6.5, GOLD, true);
    p3.text(65.7, ay + 0.5, String(anc.rank), "F2", 7.2, CHARCOAL);
    p3.text(80, ay + 3, `${anc.name.slice(0, 24)} (${anc.distance_mi} mi)`, "F2", 7.6, WHITE);
    p3.text(80, ay - 7, `${anc.category} | ${anc.corridor}`.slice(0, 38), "F1", 6.8, [0.75, 0.74, 0.71]);
    ay -= 30;
  }

  // Bottom-Left Overlay Card: DEMOGRAPHICS SUMMARY
  p3.rectFill(50, 88, 232, 134, CHARCOAL);
  p3.rectStroke(50, 88, 232, 134, GOLD, 0.9);
  p3.text(62, 205, "T R A D E   A R E A   R I N G S", "F2", 8.2, GOLD);
  p3.text(62, 187, "RING", "F2", 7.2, [0.72, 0.72, 0.70]);
  p3.text(112, 187, "POPULATION", "F2", 7.2, [0.72, 0.72, 0.70]);
  p3.text(192, 187, "AVG HH INC.", "F2", 7.2, [0.72, 0.72, 0.70]);
  p3.text(62, 170, "1 Mile", "F1", 8.0, WHITE);
  p3.text(112, 170, dm.pop_1mi.toLocaleString("en-US"), "F2", 8.0, WHITE);
  p3.text(192, 170, `$${Math.round(dm.income_1mi / 1000)}K`, "F2", 8.0, GOLD);
  p3.text(62, 152, "3 Miles", "F1", 8.0, WHITE);
  p3.text(112, 152, dm.pop_3mi.toLocaleString("en-US"), "F2", 8.0, WHITE);
  p3.text(192, 152, `$${Math.round(dm.income_3mi / 1000)}K`, "F2", 8.0, GOLD);
  p3.text(62, 134, "5 Miles", "F1", 8.0, WHITE);
  p3.text(112, 134, dm.pop_5mi.toLocaleString("en-US"), "F2", 8.0, WHITE);
  p3.text(192, 134, `$${Math.round(dm.income_5mi / 1000)}K`, "F2", 8.0, GOLD);
  p3.text(62, 102, `Coords: ${Number(listing.lat ?? 29.76).toFixed(4)} N, ${Number(listing.lng ?? -95.45).toFixed(4)} W`, "F1", 7.0, [0.72, 0.72, 0.70]);

  p3.text(496, 82, "Vector Corridor Schematic | OpenStreetMap / TxDOT / Census ACS", "F1", 7.0, MUTED);

  // ---------------- PAGE 4: PORTRAIT COMPLETED 2026 TREC FORM IABS 1-2 ----------------
  const p4 = new PdfCanvas();
  p4.rectFill(0, 0, 612, 792, WHITE);
  p4.text(42, 756, "TEXAS REAL ESTATE COMMISSION", "F2", 9.0, MUTED);
  p4.text(468, 756, "IABS 1-2 (Effective Jan 1, 2026)", "F2", 8.2, CHARCOAL);
  p4.text(42, 734, "Information About Brokerage Services", "F3", 17.5, CHARCOAL);
  p4.text(
    42,
    716,
    "Texas law requires all license holders to give the following information about brokerage services to prospective buyers, tenants, sellers, and landlords.",
    "F1",
    7.6,
    CHARCOAL,
  );
  p4.line(42, 708, 570, 708, CHARCOAL, 1.1);

  const iabsParagraphs: Array<[string, string]> = [
    [
      "TYPES OF REAL ESTATE LICENSE HOLDERS:",
      "A BROKER is responsible for all brokerage activities, including acts performed by sales agents sponsored by the broker. A SALES AGENT must be sponsored by a broker and works with clients on behalf of the broker.",
    ],
    [
      "A BROKER'S MINIMUM DUTIES REQUIRED BY LAW (A client is the person or party that the broker represents):",
      "Put the interests of the client above all others, including the broker's own interests; inform the client of any material information about the property or transaction received by the broker; answer the client's questions and present any offer to or counter-offer from the client; and treat all parties to a real estate transaction honestly and fairly.",
    ],
    [
      "A LICENSE HOLDER CAN REPRESENT A PARTY IN A REAL ESTATE TRANSACTION:",
      "AS AGENT FOR OWNER (SELLER/LANDLORD): The broker becomes the property owner's agent through an agreement with the owner, usually in a written listing to sell or property management agreement. An owner's agent must perform the broker's minimum duties above and must inform the owner of any material information about the property or transaction known by the agent.",
    ],
    [
      "AS AGENT FOR BUYER/TENANT:",
      "The broker becomes the buyer/tenant's agent by agreeing to represent the buyer, usually through a written representation agreement. A buyer's agent must perform the broker's minimum duties above and must inform the buyer of any material information about the property or transaction known by the agent.",
    ],
    [
      "SHOWING PROPERTY WITHOUT REPRESENTATION (SB 1968 / 2026 TREC IABS 1-2):",
      "A license holder may show real property to a prospective buyer or tenant without representing that party if the license holder has not agreed to represent the party, discloses any representation of the owner/landlord, does not provide opinions or advice to the unrepresented party, and delivers this notice prior to substantive discussions.",
    ],
    [
      "AS AGENT FOR BOTH - INTERMEDIARY:",
      "To act as an intermediary between the parties the broker must first obtain the written agreement of each party to the transaction stating who will pay the broker and explaining the broker's obligations under Tex. Occ. Code Sec. 1101.559-1101.560.",
    ],
    [
      "TO AVOID DISPUTES, ALL AGREEMENTS BETWEEN YOU AND A BROKER SHOULD BE IN WRITING:",
      "Verify who represents whom, the broker's obligations, and how the broker will be paid before providing confidential underwriting or financial information.",
    ],
  ];

  let iy4 = 690;
  for (const [hdr, body] of iabsParagraphs) {
    p4.text(42, iy4, hdr, "F2", 8.0, CHARCOAL);
    iy4 -= 11;
    for (const ln of wrapLines(body, 96, 4)) {
      p4.text(42, iy4, ln, "F1", 7.5, CHARCOAL);
      iy4 -= 10;
    }
    iy4 -= 6;
  }

  // Pre-filled License Holder Contact Table (22 TAC Sec. 531.20)
  p4.rectFill(42, 92, 528, 178, CREAM);
  p4.rectStroke(42, 92, 528, 178, CHARCOAL, 0.9);
  p4.rectFill(42, 250, 528, 20, CHARCOAL);
  p4.text(52, 257, "COMPLETED LICENSE HOLDER CONTACT DISCLOSURE (22 TAC SEC. 531.20)", "F2", 8.0, GOLD);

  const contactRows: Array<[string, string, string, string, string]> = [
    ["Licensed Broker / Firm Name", firm.name, firm.trec_broker_license, designatedBroker.email, firm.phone],
    ["Designated Broker of Firm", designatedBroker.name, designatedBroker.license_number, designatedBroker.email, designatedBroker.phone || firm.phone],
    ["Licensed Supervisor of Associate", designatedBroker.name, designatedBroker.license_number, designatedBroker.email, designatedBroker.phone || firm.phone],
    ["Sales Agent / Listing Associate", primaryAdvisor.name, primaryAdvisor.license_number, primaryAdvisor.email, primaryAdvisor.phone || firm.phone],
  ];

  let cy4 = 232;
  for (const [roleLbl, nm, lic, em, ph] of contactRows) {
    p4.text(52, cy4, roleLbl, "F1", 7.0, MUTED);
    p4.text(52, cy4 - 11, nm.slice(0, 30), "F2", 8.2, CHARCOAL);
    p4.text(225, cy4 - 11, lic.slice(0, 22), "F2", 7.8, CHARCOAL);
    p4.text(345, cy4 - 11, em.slice(0, 28), "F1", 7.5, CHARCOAL);
    p4.text(485, cy4 - 11, ph.slice(0, 16), "F1", 7.5, CHARCOAL);
    p4.line(52, cy4 - 18, 560, cy4 - 18, HAIRLINE, 0.6);
    cy4 -= 36;
  }

  p4.text(
    42,
    70,
    "Regulated by the Texas Real Estate Commission (www.trec.texas.gov)  |  Consumer Protection Notice: trec.texas.gov/forms/consumer-protection-notice",
    "F1",
    7.2,
    MUTED,
  );
  p4.text(
    42,
    56,
    `Auto-generated by FactLot CRE Operating System for ${String(listing.name ?? "")} (${String(listing.slug ?? "")})  |  PAGE 4 OF 4`,
    "F1",
    7.0,
    MUTED,
  );

  // Assemble valid multi-page PDF 1.4 binary
  const pages = [
    { w: 792, h: 612, stream: p1.ops.join("\n") },
    { w: 792, h: 612, stream: p2.ops.join("\n") },
    { w: 792, h: 612, stream: p3.ops.join("\n") },
    { w: 612, h: 792, stream: p4.ops.join("\n") },
  ];

  // Object IDs:
  // 1: Catalog, 2: Pages, 3: Helvetica (F1), 4: Helvetica-Bold (F2), 5: Times-Bold (F3)
  // 6,7: Page 1 + Content 1; 8,9: Page 2 + Content 2; 10,11: Page 3 + Content 3; 12,13: Page 4 + Content 4
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const pageRefs = pages.map((_, idx) => `${6 + idx * 2} 0 R`).join(" ");
  objects[2] = `<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objects[5] = "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>";

  pages.forEach((pg, idx) => {
    const pageObjId = 6 + idx * 2;
    const contentObjId = 7 + idx * 2;
    const len = Buffer.byteLength(pg.stream, "utf8");
    objects[pageObjId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pg.w} ${pg.h}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentObjId} 0 R >>`;
    objects[contentObjId] = `<< /Length ${len} >>\nstream\n${pg.stream}\nendstream`;
  });

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(pdf, "utf8");
    pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    pdf += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
