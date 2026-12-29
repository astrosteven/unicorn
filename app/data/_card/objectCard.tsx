"use client";
import { BASE_PATH, IS_SPAM, IS_ROMAN, SIDE, SITE_FIELDS } from "@/lib/site";
// Shared object-card module: the data-wiring layer (field registry, index/zgrid/
// per-object fetch with caching) plus the card renderer (SED + P(z) plots, cutout
// montages, ResultCard). Imported by BOTH the Search page and the Explore/Map page
// so a source looks identical however you reach it. Extracted verbatim from the
// original app/data/search/page.tsx — behavior is unchanged.
import { fieldReleaseVersion, fieldListed } from "@/lib/catalogVersion";
import { ROMAN_FIELDS, ROMAN_BANDS, romanDir, bandWaveFromName, romanIdName, romanReleases } from "@/lib/romanFields";
import { placeUserLabel, matchNearest } from "@/lib/labelMatch";
import { useState, useEffect, type ReactNode, type CSSProperties } from "react";
import dynamic from "next/dynamic";
import { supabase } from "@/lib/supabase";
import { useProfile } from "@/lib/roles";
import { Comments } from "./Comments";

// On-the-fly WebGL color cutout (window + WebGL2), loaded client-only via next/dynamic
// with { ssr: false } — required by this static export, same pattern as the /data/map
// viewer. Replaces the retired pre-baked RGB PNG (RgbStamp) for fields with fitsgl tiles.
const FitsglCutout = dynamic(() => import("./FitsglCutout").then((m) => m.FitsglCutout), {
  ssr: false,
});
// Live per-band cutout montage (Worker /stamp + canvas + stretch slider), same as the inspector.
// Loaded client-only + lazily (also avoids a static-init cycle with StampMontage). Falls back to the
// pre-baked PNG for fields the photometry Worker doesn't serve yet.
const LiveStampMontage = dynamic(
  () => import("@/app/data/inspect/LiveStampMontage").then((m) => m.LiveStampMontage),
  { ssr: false },
);
// Fields that have live fitsgl tiles (drives whether the card shows the on-the-fly
// cutout). Kept in sync with FITSGL_BASE in FitsglCutout.tsx — all fields with tiles
// on Corral render the color panel on their cards.
const FITSGL_FIELDS = new Set([
  "CEERS", "GOODS-S", "GOODS-N", "A2744", "NGDEEP", "PRIMER-COSMOS", "PRIMER-UDS", "EGS", "COSMOS",
  ...ROMAN_FIELDS.map(f => f.field),   // Roman: every manifest field ships fitsgl tiles
]);

// Filter pivot wavelengths in microns. Covers HST/ACS + the full JWST/NIRCam
// wide + medium band set used across UNICORN fields (incl. CEERS-SPAM medium bands).
export const FILTER_WAVES: Record<string, number> = {
  // HST/ACS
  F435W:0.433, F475W:0.477, F606W:0.592, F775W:0.769, F814W:0.806, F850L:0.904,
  // HST/WFC3
  F098M:0.987, F105W:1.055, F125W:1.249, F140W:1.392, F160W:1.537,
  // NIRCam wide + medium
  F070W:0.704, F090W:0.902, F115W:1.154, F140M:1.404, F150W:1.501, F162M:1.626,
  F182M:1.845, F187N:1.874, F200W:1.989, F210M:2.093, F250M:2.503, F277W:2.758, F300M:2.996,
  F335M:3.365, F356W:3.568, F360M:3.624, F405N:4.052, F410M:4.082, F430M:4.281, F444W:4.436,
  F460M:4.630, F470N:4.706, F480M:4.815,
  // Roman WFI (approximate pivot wavelengths; names don't collide with HST/JWST)
  F062W:0.620, F087W:0.869, F106W:1.060, F129W:1.293, F146W:1.464, F158W:1.577, F184W:1.842, F213W:2.125,
};
// Pivot wavelength for ordering; unknown names fall back to the F<nnn> digits (F062W → 0.62 µm).
const bandWave = (b: string) => FILTER_WAVES[b.toUpperCase()] ?? bandWaveFromName(b);
// Curated montage band set (non-WFC3, wavelength order). Passed explicitly so fetchStamp chunks the
// request (a long band list otherwise blows the Worker's subrequest cap and truncates mid-montage).
const JWST_STAMP_BANDS = [
  "f435w", "f606w", "f070w", "f775w", "f814w", "f090w", "f850l",
  "f115w", "f140m", "f150w", "f162m", "f182m", "f200w", "f210m",
  "f250m", "f277w", "f300m", "f335m", "f356w", "f360m", "f410m", "f430m", "f444w", "f460m", "f480m",
];
// + every Roman manifest band, merged in wavelength order (only bands a field has are fetched).
export const CARD_STAMP_BANDS = [...new Set([...JWST_STAMP_BANDS, ...ROMAN_BANDS.map(b => b.toLowerCase())])]
  .sort((a, b) => bandWave(a) - bandWave(b));
const ACS_FILTERS  = new Set(["F435W","F475W","F606W","F775W","F814W","F850L"]);
// Medium/narrow bands render smaller so they don't crowd the broad-band points.
const MEDIUM_FILTERS = new Set(
  Object.keys(FILTER_WAVES).filter(f => f.endsWith("M") || f.endsWith("N"))
);

/** IDNAME for a Roman source (null on JWST fields). */
const ROMAN_FIELD_SET = new Set(ROMAN_FIELDS.map(f => f.field));
export function idNameOf(src: { field?: string; row: Record<string, any> }): string | null {
  if (!src.field || !ROMAN_FIELD_SET.has(src.field)) return null;
  return romanIdName(src.row["ID"], src.row["TILE"], src.row["IDNAME"]);
}

export interface SourceResult {
  field: string;
  row: Record<string, any>;
  pz: Record<string, any>;
  modelFluxes: Record<string, number>;
  zgrid: number[];
  pzArr: number[];
  zgridLowz?: number[];
  pzArrLowz?: number[];
  // Alt photo-z variants (eelg/circles/bbonly/wfc3) as compact peak windows over `zgrid`
  // (start index + contiguous P(z) values), for overplotting on the fiducial P(z).
  pzAlt?: Record<string, { i: number; p: number[] }>;
  sedWave?: number[];
  sed?: number[];
  sedLowz?: number[];
  selected?: number | null;
  inspected?: number | null;
  sample?: number | null;
  interestLabel?: string;
  zspec?: number;
  zaCirc?: number;
  dchi2?: number;
  m1500?: number;
  m1300?: number;
  mabs?: number;
  beta?: number;
  aperflags?: number;
  aperSNR?: Record<string, number>;   // per-broadband 0.2" aperture S/N (native flux / empirical err)
  neighbor?: { dClosest?: number; magClosest?: number; dBrightest?: number; magBrightest?: number };
  stampUrl?: string;
  rgbUrl?: string;
  selFail?: { det: boolean; pix: boolean; z: boolean; zsub: string[] };  // which selection groups/criteria fail
  czspec?: number;    // campfire spectroscopic redshift (if this object has a campfire spectrum)
  czqual?: number;    // campfire redshift quality flag 0-4 (see QUALITY)
  cfield?: string;    // campfire field slug, for the spectrum deep-link
  cid?: string;       // campfire object_id, for the spectrum deep-link
  nickname?: LabelRec;  // famous-object label (e.g. "Maisie's Galaxy"), if this is a named source
  db?: Record<string, number | null> | null;  // this object's Dense-Basis values (mass/av/sfr10/sfr100/z + 16/84)
}

// ---- named-object labels ---------------------------------------------------
// A small curated list of famous objects (Maisie's Galaxy, GN-z11, …), resolved to
// each field's current id by position (scripts/make_labels.py -> searchindex/labels.json).
export type LabelRec = {
  name: string; aka?: string[]; field: string; id: number;
  ra?: number; dec?: number; z?: number; z_type?: string; ref?: string; note?: string;
  reference?: string;  // free-form citation (paper / arXiv id / URL) for user-submitted labels
  // Display columns embedded by make_labels.py so the "By Name" results render without loading the
  // full field index (see the name branch in search/page.tsx). Absent on just-added user labels.
  za?: number; m444?: number; zspec?: number; selected?: number;
  /** 2026-12-03: `id` (+ display columns) are v0.99; `rel[ver]` = the same object in a later release
   *  (nearest within 1.0″, built from the committed indexes). Absent → not in that release. */
  rel?: Record<string, { id: number; sep?: number; za?: number | null; m444?: number | null; zspec?: number | null; selected?: number | null }>;
};

// Object ids differ between releases: put each STATIC label on the object of the release its field
// is served at (per-release ids in `rel`; built by make_labels.py). User labels (Supabase) are placed
// by placeUserLabel (lib/labelMatch.ts: their own release, labels.json user_remap, or position).
// A label with no match in the served release is dropped (better no name than a name on the wrong source).
function labelForRelease(l: LabelRec): LabelRec | null {
  const ver = fieldReleaseVersion(l.field);
  if (ver === "0.99") return l;
  const r = l.rel?.[ver];
  if (!r) return null;
  return { ...l, id: r.id, za: r.za ?? undefined, m444: r.m444 ?? undefined, zspec: r.zspec ?? undefined, selected: r.selected ?? undefined };
}

// Build the "why not selected" breakdown for object at index position `pos`.
export function selFailFromIndex(idx: FieldIndex, pos: number): SourceResult["selFail"] | undefined {
  if (pos < 0 || idx.detflag == null) return undefined;
  const det = idx.detflag?.[pos] === 0;
  const pix = idx.pixflag?.[pos] === 0;
  const z = idx.zflag?.[pos] === 0;
  const zsub: string[] = [];
  const bits = idx.zsubBits?.[pos] ?? 0;
  if (z && bits && idx.zsubCriteria) {
    idx.zsubCriteria.forEach((name, b) => { if (bits & (1 << b)) zsub.push(name); });
  }
  return { det, pix, z, zsub };
}

// Compact per-broadband 0.2" aperture S/N table (native flux / empirical err), ordered by
// wavelength. Shown next to the cutouts for quick per-band detection-significance during inspection.
export function AperSnrTable({ snr }: { snr: Record<string, number> }) {
  const bands = Object.keys(FILTER_WAVES).map(f => f.toLowerCase()).filter(b => b in snr);
  if (!bands.length) return null;
  const col = (s: number) => (s >= 5 ? "var(--green)" : s >= 3 ? "var(--amber)" : "var(--text-dim)");
  return (
    <div style={{ marginTop: "1rem" }}>
      <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", marginBottom: "5px" }}>
        0.2″ APERTURE S/N <span style={{ color: "var(--text-dim)" }}>(native flux / empirical error)</span>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "5px 12px", fontFamily: "'Space Mono', monospace", fontSize: "0.72rem" }}>
        {bands.map(b => (
          <span key={b} style={{ display: "inline-flex", gap: "5px", alignItems: "baseline" }}>
            <span style={{ color: "var(--text-muted)" }}>{b.toUpperCase()}</span>
            <span style={{ color: col(snr[b]), fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{snr[b].toFixed(1)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

// Cutout-montage panel: loads the per-object stamp PNG from Corral on demand.
// Hidden gracefully if the image 404s (e.g. field without stamps yet).
export function StampMontage({ url }: { url: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return (
    <div style={{ width: "100%", marginTop: "1rem" }}>
      <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", marginBottom: "4px" }}>
        CUTOUTS <span style={{ color: "var(--text-dim)" }}>(non-WFC3 filters + detection w/ Kron ellipse · each ≈1.5″×1.5″, 51 px @ 30 mas)</span>
      </div>
      <img
        src={url}
        alt="filter cutout montage"
        loading="lazy"
        onError={() => setOk(false)}
        style={{ width: "100%", maxWidth: "760px", border: "1px solid var(--border)", borderRadius: "6px", display: "block" }}
      />
    </div>
  );
}

// RETIRED: static pre-baked RGB PNG cutout. Superseded by <FitsglCutout>, which renders
// the color on the fly from the field's fitsgl tiles (same WebGL color as /data/map).
// Kept only as a reference/fallback; ResultCard no longer uses it. (rgbUrl in
// fetchObject is likewise vestigial — retained so nothing downstream breaks.)
export function RgbStamp({ url }: { url: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return (
    <div style={{ marginTop: "1rem" }}>
      <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", marginBottom: "4px" }}>
        COLOR <span style={{ color: "var(--text-dim)" }}>(NIRCam B:F090/115/150 · G:F200/277 · R:F356/410/444 · ≈2.4″, 30 mas)</span>
      </div>
      <img
        src={url}
        alt="RGB color cutout"
        loading="lazy"
        onError={() => setOk(false)}
        style={{ width: "100%", maxWidth: "240px", border: "1px solid var(--border)", borderRadius: "6px", display: "block", imageRendering: "pixelated" }}
      />
    </div>
  );
}

// ---- data wiring -----------------------------------------------------------
// SPAM-mode build: the SPAM release tree is unicorn/spam/v<ver>/ (not under Catalogs/), so the
// Corral root is one level up and fieldCatDir() returns "spam/v<ver>".
export const CORRAL_DEFAULT = IS_SPAM ? "https://web.corral.tacc.utexas.edu/unicorn" : "https://web.corral.tacc.utexas.edu/unicorn/Catalogs";
// Optional fast mirror of the per-object CARD files (web/cards/) on Cloudflare R2 (zero egress,
// CDN-fronted → not subject to Corral/TACC latency). EMPTY = disabled (read everything from Corral).
// When set to the R2 public base — same path layout as Corral, i.e. ".../Catalogs" with the bucket
// holding Legacy/<FIELD>/web/cards/... — cards read from R2 first and FALL BACK to Corral on any
// failure (so a partial or hiccuping R2 never breaks a card). Stamps/RGB/index stay on Corral.
// Flip the whole migration on/off by setting/blanking this one string. See scripts/publish_to_r2.sh.
// LIVE 2026-11-22: all 9 fields' web/cards mirrored to R2 bucket unicorn-web (automatic Corral fallback).
// 2026-11-25: served through the `unicorn-r2` Worker (Website/r2-worker/, R2 binding — no r2.dev rate
// limit). To revert, swap back to the r2.dev base (still enabled): https://pub-c44aac345c474043b8fffd04b26fc8e0.r2.dev
export const R2_BASE = "https://unicorn-r2.unicorn-astro.workers.dev/Catalogs";
// 2026-09: the pre-AS1063 fields were moved under Catalogs/Legacy/ on Corral; AS1063 (and any
// future new field) lives at the Catalogs/ top level. fieldCatDir() returns the catalog path
// segment for a field's per-object files (cards/stamps/rgb + Corral index fallback). To REVERT the
// Corral move, set LEGACY_PARENT = "" (everything then reads from Catalogs/<dir>/ again).
const LEGACY_PARENT = "Legacy/";
// New fields (post-Legacy-move) live at the Catalogs/ top level; add them here. (AS1063
// was here but was pulled from the site 2026-09-17 pending fixes.)
const TOP_LEVEL_FIELDS = new Set<string>([]);
// 2026-12-02: releases are versioned on Corral. v1.0 lives in Legacy/<dir>/v1.0/; v0.99 is read from
// the original flat Legacy/<dir>/ (its R2-mirrored card keys; a hard-linked copy also sits in v0.99/).
export function fieldCatDir(fc: { field: string; dir: string; version?: string; side?: string }): string {
  // Roman (2026-12-09): Corral unicorn/Roman/Catalogs/<FIELD>/Merged/v<ver>/ — a sibling of Catalogs/, so
  // relative to the Catalogs root used everywhere here. (The R2 Worker only serves Catalogs/ + fitsgl/
  // keys, so Roman card requests 404 there and fall back to Corral until "Roman/" is added to it.)
  if (fc.side === "roman") return `../Roman/Catalogs/${fc.dir}/Merged/v${fc.version ?? "0.1"}`;
  if (IS_SPAM) return `spam/v${fc.version ?? "1.0"}`;   // unicorn/spam/v0.99/ and unicorn/spam/v1.0/
  const sub = fc.version && fc.version !== "0.99" ? `/v${fc.version}` : "";
  return (TOP_LEVEL_FIELDS.has(fc.field) ? "" : LEGACY_PARENT) + fc.dir + sub;
}

// Site-wide catalog release (v1.0 default, v0.99 selectable) → lib/catalogVersion.ts.
export { CATALOG_VERSIONS, DEFAULT_CATALOG_VERSION, V10_FIELDS, activeCatalogVersion, setCatalogVersion } from "@/lib/catalogVersion";
const fieldVersion = fieldReleaseVersion;
// The search index + zgrid are served from the site itself (GitHub Pages / Fastly
// CDN) — fast + edge-cached for everyone — while the 174k per-object files stay on
// Corral. Index files live in public/searchindex/ (see scripts/make_web_index.py).
export const INDEX_BASE = `${BASE_PATH}/searchindex`;

/** URLs (without .gz — fetchJsonMaybeGz tries `.gz` first) to try, in order, for one of a field's
 *  index files (`kind` = search | zgrid | filters | intpz | …, file <prefix>_<kind>_v<ver>.json).
 *  - ?data= override: only that mirror.
 *  - Roman release whose manifest `searchindex[kind]` is an ABSOLUTE URL (an off-bundle release, kept
 *    out of the 1 GB Pages artifact): that URL (R2 Worker), then the same file on Corral.
 *  - otherwise: the site bundle (public/searchindex), then Corral. */
export function indexUrls(fc: FieldConfig, kind: string, version = fc.version): string[] {
  const name = `${fc.prefix}_${kind}_v${version}.json`;
  const corral = `${CORRAL_DEFAULT}/${fieldCatDir({ ...fc, version })}/web/${name}`;
  const ov = dataOverride();
  if (ov) return [`${ov}/${fieldCatDir({ ...fc, version })}/web/${name}`];
  if (fc.side === "roman") {
    const rf = ROMAN_FIELDS.find(x => x.field === fc.field);
    const rel = rf && (version === rf.version ? rf : romanReleases(rf).find(r => r.version === version));
    const abs = rel?.searchindex?.[kind];
    if (abs && /^https?:\/\//.test(abs)) return [abs.replace(/\.gz$/, ""), corral];
  }
  return [`${INDEX_BASE}/${name}`, corral];
}
/** fetchJsonMaybeGz over indexUrls(): first URL that loads wins; throws the last error. */
async function fetchIndexFile(fc: FieldConfig, kind: string, version?: string): Promise<any> {
  let err: unknown;
  for (const u of indexUrls(fc, kind, version)) {
    try { return await fetchJsonMaybeGz(u); } catch (e) { err = e; }
  }
  throw err;
}

// ---- campfire spec-z sidecar ----------------------------------------------
// A daily job (scripts/refresh_campfire_specz.py) cross-matches campfire's public
// spec-z catalog to each field and writes <prefix>_specz_v<ver>.json.gz sidecars
// alongside the index. Each matched object carries its spec-z, a quality flag, and
// the ids needed to deep-link to its spectrum page on campfire.
export const QUALITY: Record<number, string> = {
  0: "Not Inspected", 1: "Impossible", 2: "Tentative", 3: "Probable", 4: "Secure",
};
export function qualityColor(q: number | null | undefined): string {
  if (q == null) return "var(--text-muted)";
  if (q >= 4) return "var(--green)";      // Secure
  if (q === 3) return "var(--accent2)";   // Probable
  if (q === 2) return "var(--amber)";     // Tentative
  return "var(--text-dim)";               // Impossible / Not Inspected
}
// Deep-link straight to an object's spectrum page on campfire (per-object route,
// keyed by campfire object_id). We don't render the spectrum — the user clicks
// through and logs in on campfire if needed.
export function campfireUrl(cid: string): string {
  return `https://campfire.hollisakins.com/nirspec/objects/${encodeURIComponent(cid)}`;
}
export type SpeczRec = { z: number | null; q: number | null; cid: string; cf: string; sep: number };

// Raw `?data=<url>` override (local preview of a full web/ mirror), or null.
export function dataOverride(): string | null {
  if (typeof window !== "undefined") {
    const o = new URLSearchParams(window.location.search).get("data");
    if (o) return o.replace(/\/$/, "");
  }
  return null;
}

// Base for per-object files: the ?data= override, else public Corral.
export function corralBase(): string {
  return dataOverride() ?? CORRAL_DEFAULT;
}

// Fields with a web search index. The index (+ zgrid) is served from the site CDN
// (public/searchindex/); per-object cards + stamps come from Corral (unicorn/<dir>/web/).
// Each field carries its own version — fields release on independent cadences.
// `available` gates a field in the UI; flip to true once its index is committed.
// `side`: which side of the site lists the field — "jwst" (/data) or "roman" (/roman); see lib/site.ts SIDE.
const ALL_SEARCH_FIELDS: { field: string; dir: string; prefix: string; version: string; available: boolean; side?: "jwst" | "roman" }[] = [
  { field: "CEERS",         dir: "CEERS",         prefix: "ceers",        version: fieldVersion("CEERS"), available: true },
  { field: "GOODS-S",       dir: "GOODSS",        prefix: "goodss",       version: fieldVersion("GOODS-S"), available: true },
  { field: "GOODS-N",       dir: "GOODSN",        prefix: "goodsn",       version: fieldVersion("GOODS-N"), available: true },
  { field: "A2744",         dir: "A2744",         prefix: "a2744",        version: fieldVersion("A2744"), available: true },
  { field: "NGDEEP",        dir: "NGDEEP",        prefix: "ngdeep",       version: fieldVersion("NGDEEP"), available: fieldListed("NGDEEP") },   // not in v1.0 (inside GOODS-S)
  { field: "EGS",           dir: "EGS",           prefix: "egs",          version: fieldVersion("EGS"), available: true },
  { field: "PRIMER-COSMOS", dir: "PRIMER-COSMOS", prefix: "primercosmos", version: fieldVersion("PRIMER-COSMOS"), available: true },
  { field: "PRIMER-UDS",    dir: "PRIMER-UDS",    prefix: "primeruds",    version: fieldVersion("PRIMER-UDS"), available: true },
  { field: "COSMOS",        dir: "COSMOS",        prefix: "cosmos",       version: fieldVersion("COSMOS"), available: true },
  // Roman (RUNICORN): one entry per live field in the Roman field manifest (lib/romanFields).
  // Fixed release per field (not the JWST v1.0/v0.99 menu).
  ...ROMAN_FIELDS.map(f => ({ field: f.field, dir: romanDir(f), prefix: f.prefix, version: f.version, available: true, side: "roman" as const })),
];
// The SPAM-mode build serves CEERS only.
export const SEARCH_FIELDS = ALL_SEARCH_FIELDS.filter(f =>
  (SITE_FIELDS ? SITE_FIELDS.has(f.field) : true) && (f.side ?? "jwst") === SIDE);

// Reference ("mid"/"red") bands per side: JWST F277W/F444W; Roman F158W/F184W. The index keeps the
// column names m277/m444 for both; the Roman side labels them m158/m184 and accepts those names in
// queries (see refAlias()).
export const REF_BANDS = IS_ROMAN ? { mid: "f158w", red: "f184w" } : { mid: "f277w", red: "f444w" };
/** Per-field reference bands. JWST: F277W/F444W. Roman: F158W / the manifest's red_band if given (e.g. F213W
 *  for NGC 1433), else F184W, else F213W for a field without F184W (e.g. A3128). */
export function refBandsFor(field?: string | null): { mid: string; red: string } {
  if (!IS_ROMAN) return REF_BANDS;
  const f = ROMAN_FIELDS.find(x => x.field === field);
  const has = (b: string) => !f || f.bands.map(x => x.toLowerCase()).includes(b);
  const red = f?.red_band?.toLowerCase();   // the catalogue's own red reference, when the manifest names it
  return { mid: "f158w", red: red && has(red) ? red : has("f184w") ? "f184w" : "f213w" };
}
/** "184" → "₁₈₄" for labels. */
export const subDigits = (s: string) => s.replace(/\d/g, d => "₀₁₂₃₄₅₆₇₈₉"[+d]);
// Index columns m277/m444 = the mid/red reference-band mags. On Roman the red one is per field (F184W or
// F213W), so it is called m_red there ("mred" in queries); m184/m213 in a query mean the real band.
export const REF_LABEL = IS_ROMAN ? { m277: "m158", m444: "m_red" } : { m277: "m277", m444: "m444" };
/** Roman side: rewrite m158 / mred to the index's m277 / m444, and m184 / m213 (etc.) to that real band. */
export function refAlias(q: string): string {
  if (!IS_ROMAN) return q;
  return q.replace(/\bm158\b/gi, "m277").replace(/\bm_?red\b/gi, "m444")
          .replace(/\bm(062|087|106|129|146|184|213)\b/gi, (_, n) => `mag_f${n}w`);
}

export type FieldConfig = typeof SEARCH_FIELDS[0];

export type NumCol = (number | null)[] | null;
export type FieldIndex = {
  field: string; version: string; n: number; filters: string[];
  id: number[]; ra: number[]; dec: number[]; za: (number | null)[];
  m277: NumCol; m444: NumCol; m1500?: NumCol; m1300?: NumCol; mabs?: NumCol; beta?: NumCol;
  selected: NumCol; inspected: NumCol; sample: NumCol;
  zl68?: NumCol; zu68?: NumCol; z_lowz?: NumCol; chia?: NumCol; chia_lowz?: NumCol; zspec?: NumCol;
  /** Names of the integrated-P(z) columns available in the lazy <prefix>_intpz sidecar. */
  queryIntPz?: string[];
  rh_277?: NumCol; rh_444?: NumCol; kron_radius?: NumCol; a_image?: NumCol; b_image?: NumCol; theta?: NumCol;
  x?: NumCol; y?: NumCol; depthtier?: NumCol; detectcat?: (string | null)[] | null; tile?: (string | null)[] | null;
  idname?: (string | null)[] | null; cell?: (string | null)[] | null;   // Roman v0.2+: catalog IDNAME + sky cell
  detflag?: NumCol; pixflag?: NumCol; zflag?: NumCol; zsubBits?: NumCol; zsubCriteria?: string[] | null;
  spikeflag?: NumCol;   // diffraction-spike bits (1 strong, 2 chain, 4 weak, 8 Roman ray); added 2026-12-14
};
export type ZGrid = { zgrid: number[]; zgridLowz: number[]; sedWave: number[] };

// Module-scoped caches: the index + grid for a field are fetched at most once per session.
const _indexCache: Record<string, FieldIndex> = {};
const _zgridCache: Record<string, ZGrid> = {};
const _indexPromise: Record<string, Promise<{ idx: FieldIndex; zg: ZGrid }>> = {};
// Pristine (as-published) selected/inspected columns, snapshotted before the inspection overlay
// mutates them — so refreshInspections() can re-apply a fresh overlay without re-downloading.
const _selBase: Record<string, { sel: (number | null)[] | null; ins: (number | null)[] | null }> = {};
// Per-filter flux table (native flux_<f>/fluxerr_<f>): lazy — fetched only when a query
// references a mag/snr/flux/color term, and cached per field for the session.
const _filtersCache: Record<string, Record<string, NumCol>> = {};
const _filtersPromise: Record<string, Promise<Record<string, NumCol>>> = {};
// Integrated-P(z) table (all INT_* columns): lazy — fetched only when an int_* query runs.
const _intpzCache: Record<string, Record<string, NumCol>> = {};
const _intpzPromise: Record<string, Promise<Record<string, NumCol>>> = {};

// Fetch a JSON file, transparently handling a gzipped (.json.gz) sibling. The
// large search index is served gzipped (~8x smaller) so it transfers reliably;
// prefer the .gz and decompress in-browser, falling back to plain .json.
// Corral occasionally stalls a request — sometimes at connect/headers, sometimes MID-BODY
// (headers arrive fast, then the stream stops). The card fetches have no natural timeout, so
// one stall hangs the card for minutes. runT races the ENTIRE operation (connect + headers +
// body read) against a hard timeout under one AbortController — so an abort cancels a stalled
// body stream too — and retries a few times so a transient stall recovers.
async function runT<T>(fn: (signal: AbortSignal) => Promise<T>, ms = 12000, tries = 5): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fn(ctrl.signal);
    } catch (e) {
      lastErr = e;   // timeout/abort or network error → retry
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function fetchJsonMaybeGz(url: string): Promise<any> {
  return runT(async (signal) => {
    if (typeof DecompressionStream !== "undefined") {
      try {
        const r = await fetch(`${url}.gz`, { signal });
        if (r.ok && r.body) {
          const ds = new DecompressionStream("gzip");
          // .text() runs under `signal`, so a mid-body stall aborts instead of hanging.
          return JSON.parse(await new Response(r.body.pipeThrough(ds)).text());
        }
      } catch (e) {
        if ((e as { name?: string })?.name === "AbortError") throw e;   // timeout → let runT retry
        /* else fall through to plain JSON */
      }
    }
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`fetch ${url} -> ${r.status}`);
    return r.json();
  });
}

export async function loadField(fc: FieldConfig): Promise<{ idx: FieldIndex; zg: ZGrid }> {
  // Dedupe concurrent loads (e.g. an "all fields" search) onto one in-flight fetch.
  if (fc.field in _indexCache) return { idx: _indexCache[fc.field], zg: _zgridCache[fc.field] };
  if (fc.field in _indexPromise) return _indexPromise[fc.field];
  _indexPromise[fc.field] = (async () => {
    // Index + zgrid: from the ?data= mirror if set, else the site CDN (fast), with a
    // Corral fallback if the site copy is missing (e.g. mid version-bump).
    // (indexUrls: bundle or the manifest's off-bundle URL first, then Corral; ?data= alone.)
    const [idx, zg] = await Promise.all([fetchIndexFile(fc, "search"), fetchIndexFile(fc, "zgrid")]);
    // Table rows and `field = …` queries read idx.field: take it from the site's field config, not the file
    // (a renamed copy, e.g. Roman NEP v0.1 → Draco, may still say the old name inside).
    idx.field = fc.field;
    // Roman indexes (v0.1) carry m277/m444 as all-null (no F277W/F444W). Fill those two columns
    // from the reference bands' Kron fluxes (nJy → AB, ZP 31.4) so the table, sort and m158/m184
    // queries work. No-op once webprep writes them itself.
    if (fc.side === "roman" && !(idx.m444 ?? []).some((v: number | null) => v != null)) {
      const fx = await loadFilters(fc);
      const mag = (b: string): NumCol => {
        const f = fx?.[`flux_${b}`], e = fx?.[`fluxerr_${b}`];
        if (!f) return null;
        return f.map((v, i) => (v != null && v > 0 && !(e?.[i] != null && e[i]! >= 1e9))
          ? Math.round((31.4 - 2.5 * Math.log10(v)) * 1000) / 1000 : null);
      };
      const rb = refBandsFor(fc.field);
      idx.m277 = mag(rb.mid); idx.m444 = mag(rb.red);
    }
    // Apply the visual-inspection override (removes from the SELECTED sample) before
    // caching, so the whole site — search `selected`, map colour, ★ badge, inspector —
    // reflects the latest inspection without re-uploading the published index. Absent = no-op.
    // Snapshot the as-published columns so refreshInspections() can re-overlay live decisions
    // later (e.g. after inspecting in another tab) without re-downloading the index.
    _selBase[fc.field] = { sel: idx.selected ? idx.selected.slice() : null, ins: idx.inspected ? idx.inspected.slice() : null };
    try {
      const insp = await loadInspect(fc);
      if (insp && idx.id) {
        const ids = idx.id;
        if (insp.removed.size && idx.selected) {
          const sel = idx.selected;
          for (let i = 0; i < ids.length; i++) if (insp.removed.has(ids[i])) sel[i] = 0;
        }
        if (insp.inspected.size && idx.inspected) {
          const ins = idx.inspected;
          for (let i = 0; i < ids.length; i++) if (insp.inspected.has(ids[i])) ins[i] = 1;
        }
      }
    } catch { /* override missing/broken: serve the index as published */ }
    _indexCache[fc.field] = idx;
    resolvePendingLabels(fc.field);   // user names made on another release → this index, by position
    _zgridCache[fc.field] = zg;
    return { idx, zg };
  })();
  try {
    return await _indexPromise[fc.field];
  } catch (e) {
    delete _indexPromise[fc.field];  // allow retry on next search
    throw e;
  }
}

// Fetch a field's per-filter flux table (<prefix>_filters_v<ver>.json[.gz]) on demand.
// Returns null (and leaves filter columns unmatched) if the file is missing.
export async function loadFilters(fc: FieldConfig): Promise<Record<string, NumCol> | null> {
  if (fc.field in _filtersCache) return _filtersCache[fc.field];
  if (fc.field in _filtersPromise) return _filtersPromise[fc.field];
  _filtersPromise[fc.field] = (async () => {
    return await fetchIndexFile(fc, "filters");
  })();
  try {
    const fx = await _filtersPromise[fc.field];
    _filtersCache[fc.field] = fx;
    return fx;
  } catch {
    delete _filtersPromise[fc.field];  // allow retry on next search
    return null;
  }
}

// Fetch a field's integrated-P(z) table (<prefix>_intpz_v<ver>.json[.gz]) on demand — only
// when an int_* query runs. Returns null (leaves int_ columns unmatched) if the file is absent.
export async function loadIntPz(fc: FieldConfig): Promise<Record<string, NumCol> | null> {
  if (fc.field in _intpzCache) return _intpzCache[fc.field];
  if (fc.field in _intpzPromise) return _intpzPromise[fc.field];
  _intpzPromise[fc.field] = (async () => {
    return await fetchIndexFile(fc, "intpz");
  })();
  try {
    const ip = await _intpzPromise[fc.field];
    _intpzCache[fc.field] = ip;
    return ip;
  } catch {
    delete _intpzPromise[fc.field];
    return null;
  }
}

// Dense Basis physical properties (<prefix>_db_v<ver>.json[.gz]): parallel arrays aligned
// to index order, exposed as queryable columns + shown on the card (scripts/make_db_sidecar.py).
// Live for all 9 fields at v0.99 (Katie Chworowsky's DB run). `z` is the dense-basis photo-z
// (z_50), handy to compare against the fiducial za.
export const DB_COLS = [
  "mass", "mass_16", "mass_84", "av", "av_16", "av_84",
  "sfr10", "sfr10_16", "sfr10_84", "sfr100", "sfr100_16", "sfr100_84",
  "z", "z_16", "z_84",
] as const;
const _dbCache: Record<string, Record<string, NumCol> | null> = {};
const _dbPromise: Record<string, Promise<Record<string, NumCol> | null>> = {};
export async function loadDb(fc: FieldConfig): Promise<Record<string, NumCol> | null> {
  if (fc.field in _dbCache) return _dbCache[fc.field];
  if (fc.field in _dbPromise) return _dbPromise[fc.field];
  _dbPromise[fc.field] = (async () => {
    const override = dataOverride();
    const name = `${fc.prefix}_db_v${fc.version}.json`;
    const primary = override ? `${override}/${fieldCatDir(fc)}/web` : INDEX_BASE;
    // 2026-12-22: bundle only. The old Corral fallback for a sidecar that doesn't exist (all of v1.0)
    // took ~19 s per try on a slow Corral → runT's 12 s timeout → 5 retries, and the null was never
    // cached, so EVERY card (and every precache) waited ~1 min → queues barely loaded.
    try {
      return { db: await fetchJsonMaybeGz(`${primary}/${name}`) as Record<string, NumCol>, definitive: true };
    } catch (e) {
      const notFound = /-> (403|404)\b/.test(String((e as Error)?.message ?? e));
      return { db: null, definitive: notFound };
    }
  })().then(r => {
    if (r.db || r.definitive) _dbCache[fc.field] = r.db;   // a timeout/network error stays uncached → retried
    return r.db;
  });
  const db = await _dbPromise[fc.field];
  delete _dbPromise[fc.field];
  return db;
}

// Download/export column name for a Dense Basis column (db_mass, db_mass_16, …, db_z).
export function dbLabel(c: string): string { return `db_${c}`; }

// Dense Basis values for a list of objects, keyed "field:id" → {mass, mass_16, …}. For downloads /
// CSV exports: a field with no DB sidecar for its served release (all of v1.0 today) simply has no
// entries → blank cells. Each field's sidecar is capped at 10 s so a stalled Corral fallback can't
// hang a download.
export async function dbValuesFor(objs: { field: string; id: number }[]): Promise<Map<string, Record<string, number | null>>> {
  const out = new Map<string, Record<string, number | null>>();
  const byField = new Map<string, Set<number>>();
  for (const o of objs) { if (!byField.has(o.field)) byField.set(o.field, new Set()); byField.get(o.field)!.add(o.id); }
  await Promise.all([...byField].map(async ([field, ids]) => {
    const fc = SEARCH_FIELDS.find(f => f.field === field);
    if (!fc) return;
    const timeout = new Promise<null>(res => setTimeout(() => res(null), 10000));
    const db = await Promise.race([loadDb(fc).catch(() => null), timeout]);
    if (!db) return;
    const { idx } = await loadField(fc).catch(() => ({ idx: null as null | Awaited<ReturnType<typeof loadField>>["idx"] }));
    if (!idx) return;
    for (let i = 0; i < idx.id.length; i++) {
      const id = idx.id[i];
      if (!ids.has(id)) continue;
      const rec: Record<string, number | null> = {};
      for (const c of DB_COLS) { const v = db[c]?.[i]; rec[c] = typeof v === "number" && Number.isFinite(v) ? v : null; }
      out.set(`${field}:${id}`, rec);
    }
  }));
  return out;
}

// Per-field campfire spec-z sidecar (<prefix>_specz_v<ver>.json[.gz]): a map obj_id ->
// {z,q,cid,cf,sep}, lazy + cached. Absence (field with no spectra / sidecar not yet
// deployed) resolves to an empty map, so callers just see "no spec-z".
const _speczCache: Record<string, Record<string, SpeczRec>> = {};
const _speczPromise: Record<string, Promise<Record<string, SpeczRec>>> = {};
export async function loadSpecz(fc: FieldConfig): Promise<Record<string, SpeczRec>> {
  if (fc.field in _speczCache) return _speczCache[fc.field];
  if (fc.field in _speczPromise) return _speczPromise[fc.field];
  _speczPromise[fc.field] = (async () => {
    const override = dataOverride();
    const name = `${fc.prefix}_specz_v${fc.version}.json`;
    const primary = override ? `${override}/${fieldCatDir(fc)}/web` : INDEX_BASE;
    try {
      const data = await fetchJsonMaybeGz(`${primary}/${name}`);
      return (data && data.objects) || {};
    } catch {
      if (!override) {
        try {
          const d = await fetchJsonMaybeGz(`${CORRAL_DEFAULT}/${fieldCatDir(fc)}/web/${name}`);
          return (d && d.objects) || {};
        } catch { /* fall through */ }
      }
      return {};
    }
  })();
  const m = await _speczPromise[fc.field];
  _speczCache[fc.field] = m;
  return m;
}

// Per-field inspection override: the ids the visual inspection removed from ("remove") /
// kept in ("keep") the selected sample, plus every id with ANY decision (→ inspected=1).
// Two sources, MERGED: (1) the STATIC projection <prefix>_inspect_v<ver>.json (make_inspect_
// projection.py from Supabase — the baked, everyone-sees-it view) and (2) the LIVE Supabase
// `inspections` table read with the logged-in client, so a decision reflects IMMEDIATELY in
// search / map / ★ badge without waiting for the projection to re-bake. loadField applies
// `removed`→selected=0 and `inspected`→inspected=1. Absent + not-signed-in = null.
type InspectOverride = { removed: Set<number>; kept: Set<number>; inspected: Set<number> };
const _inspectCache: Record<string, InspectOverride | null> = {};
export async function loadInspect(fc: FieldConfig): Promise<InspectOverride | null> {
  if (fc.field in _inspectCache) return _inspectCache[fc.field];
  const override = dataOverride();
  const name = `${fc.prefix}_inspect_v${fc.version}.json`;
  const primary = override ? `${override}/${fieldCatDir(fc)}/web` : INDEX_BASE;
  let data: { removed?: number[]; kept?: number[] } | null = null;
  // The static inspect-projection override (<prefix>_inspect) isn't generated yet, so it 404s on
  // Pages. Do NOT fall back to Corral for it: when Corral is slow/down that fallback hangs ~20s
  // PER FIELD (loadField awaits this), which stalls the whole search. Live decisions come from
  // Supabase below regardless. Restore a (timeout-guarded) fallback once the projector publishes.
  try {
    data = await fetchJsonMaybeGz(`${primary}/${name}`);
  } catch { /* no static projection published — live Supabase decisions below still apply */ }
  const removed = new Set<number>((data?.removed ?? []).map(Number));
  const kept = new Set<number>((data?.kept ?? []).map(Number));
  const inspected = new Set<number>();
  // Merge LIVE decisions from Supabase (best-effort — skipped if signed out / RLS denies).
  // The public SPAM site shows the catalog as published (no login, no live inspection overlay).
  if (!IS_SPAM) try {
    // Page past PostgREST's 1000-row cap so a field with >1000 decisions doesn't silently drop
    // some (which would revert removed objects to selected in the overlay). Ordered by obj_id.
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data: rows, error } = await supabase
        .from("inspections").select("obj_id, decision, version").eq("field", fc.field)
        .order("obj_id", { ascending: true }).range(from, from + PAGE - 1);
      if (error || !rows) break;
      for (const r of rows as { obj_id: number; decision: string; version: string | null }[]) {
        if (r.version && r.version !== fc.version) continue;   // IDs differ between releases
        const id = Number(r.obj_id);
        if (!Number.isFinite(id) || !r.decision || r.decision === "not_inspected") continue;
        inspected.add(id);
        if (r.decision === "remove") { removed.add(id); kept.delete(id); }
        else if (r.decision === "keep") { kept.add(id); removed.delete(id); }
      }
      if (rows.length < PAGE) break;
    }
  } catch { /* not signed in / offline — static override only */ }
  const res: InspectOverride | null =
    (data || removed.size || kept.size || inspected.size) ? { removed, kept, inspected } : null;
  _inspectCache[fc.field] = res;
  return res;
}

// Drop the cached index + inspect override for all fields so the next loadField re-reads the
// LIVE inspections. Called when leaving the inspector, so a just-made decision shows up in a
// subsequent search/map in the same session (the module index cache would otherwise be stale).
export function clearInspectCaches(): void {
  for (const k of Object.keys(_inspectCache)) delete _inspectCache[k];
  for (const k of Object.keys(_indexCache)) delete _indexCache[k];
  for (const k of Object.keys(_zgridCache)) delete _zgridCache[k];
  for (const k of Object.keys(_indexPromise)) delete _indexPromise[k];
  for (const k of Object.keys(_selBase)) delete _selBase[k];
}

// Re-read LIVE inspection decisions and re-apply them to already-loaded indices, in place, from
// each field's pristine snapshot. Cheap (a Supabase read + one array pass — NO index re-download),
// so a search/map can call it to pick up decisions made since load — including in another browser
// tab, where that tab's clearInspectCaches() never touched THIS tab's module cache. Fields not yet
// loaded are skipped (their next loadField reads live anyway).
export async function refreshInspections(fields: FieldConfig[]): Promise<void> {
  for (const k of Object.keys(_inspectCache)) delete _inspectCache[k];   // bust so loadInspect re-reads
  await Promise.all(fields.map(async (fc) => {
    const idx = _indexCache[fc.field];
    const base = _selBase[fc.field];
    if (!idx || !base) return;
    const insp = await loadInspect(fc);
    if (idx.selected && base.sel) {
      const sel = idx.selected, b = base.sel;
      for (let i = 0; i < sel.length; i++) sel[i] = b[i];               // restore as-published
      if (insp?.removed.size) for (let i = 0; i < idx.id.length; i++) if (insp.removed.has(idx.id[i])) sel[i] = 0;
    }
    if (idx.inspected && base.ins) {
      const ins = idx.inspected, b = base.ins;
      for (let i = 0; i < ins.length; i++) ins[i] = b[i];
      if (insp?.inspected.size) for (let i = 0; i < idx.id.length; i++) if (insp.inspected.has(idx.id[i])) ins[i] = 1;
    }
  }));
}

// Named-object labels: the curated static list (searchindex/labels.json) merged with the
// community-submitted names in Supabase (public.object_labels — anyone can read; key/admin
// users add rows via "＋ name" on the card, the Search table and the inspectors). Loaded once, cached.
// Each Supabase row records the release its obj_id belongs to (`version`) and its RA/Dec: on the
// same release it shows on that id; on another release it is re-attached to the nearest object
// within 0.5″ once that field's index is loaded (resolvePendingLabels), else dropped.
let _labelsCache: LabelRec[] | null = null;
let _labelsPromise: Promise<LabelRec[]> | null = null;
let _pendingLabels: LabelRec[] = [];            // awaiting a positional match in the served index
const _labelListeners = new Set<() => void>();
function notifyLabels() { for (const f of _labelListeners) { try { f(); } catch { /* ignore */ } } }
/** Subscribe to label-cache changes (a name added, or pending names matched). Returns unsubscribe. */
export function onLabelsChanged(fn: () => void): () => void {
  _labelListeners.add(fn);
  return () => { _labelListeners.delete(fn); };
}
type LabelDbRow = { field: string; obj_id: number; ra: number | null; dec: number | null; name: string; reference: string | null; version?: string | null };
async function fetchLabelRows(): Promise<LabelDbRow[]> {
  const r = await supabase.from("object_labels").select("field, obj_id, ra, dec, name, reference, version");
  if (!r.error) return (r.data ?? []) as LabelDbRow[];
  // `version` column not there yet (SQL not run) → the pre-2026-12-04 select.
  const r2 = await supabase.from("object_labels").select("field, obj_id, ra, dec, name, reference");
  return (r2.data ?? []) as LabelDbRow[];
}
export async function loadLabels(opts?: { resolveAll?: boolean }): Promise<LabelRec[]> {
  if (!_labelsCache) {
    _labelsPromise ??= (async () => {
      // Static curated labels first (never let a Supabase hiccup drop them).
      let statics: LabelRec[] = [];
      let userRemap: Record<string, Record<string, number | null>> | undefined;
      try {
        const data = await fetchJsonMaybeGz(`${INDEX_BASE}/labels.json`);
        statics = (Array.isArray(data) ? data : data?.labels ?? []) as LabelRec[];
        userRemap = Array.isArray(data) ? undefined : data?.user_remap;
      } catch { /* static labels absent — carry on with just the Supabase ones */ }
      // Community submissions from Supabase (public SELECT).
      const placed: LabelRec[] = [];
      const pending: LabelRec[] = [];
      try {
        for (const r of await fetchLabelRows()) {
          if (SITE_FIELDS && !SITE_FIELDS.has(r.field)) continue;
          const rec: LabelRec = {
            name: r.name, field: r.field, id: Number(r.obj_id),
            ra: r.ra ?? undefined, dec: r.dec ?? undefined, reference: r.reference ?? undefined,
          };
          const pl = placeUserLabel({ field: r.field, obj_id: Number(r.obj_id), ra: r.ra, dec: r.dec, version: r.version ?? null },
            fieldReleaseVersion(r.field), userRemap);
          if (pl.kind === "id") placed.push({ ...rec, id: pl.id });
          else if (pl.kind === "match") pending.push(rec);
        }
      } catch { /* Supabase unreachable — serve just the static labels */ }
      _pendingLabels = pending;
      const all = [
        ...statics.map(l => labelForRelease(l)),
        ...placed,
      ].filter((l): l is LabelRec => l != null);
      return SITE_FIELDS ? all.filter(l => SITE_FIELDS!.has(l.field)) : all;   // SPAM: CEERS names only
    })();
    _labelsCache = await _labelsPromise;
    // Fields already loaded this session: match their pending names now.
    for (const f of new Set(_pendingLabels.map(l => l.field))) resolvePendingLabels(f);
  }
  if (opts?.resolveAll && _pendingLabels.length) {
    // By-Name search wants every name: load the indexes the pending names need (once each).
    await Promise.all([...new Set(_pendingLabels.map(l => l.field))].map(async f => {
      const fc = SEARCH_FIELDS.find(x => x.field === f);
      if (fc) await loadField(fc).catch(() => null);   // loadField → resolvePendingLabels(f)
    }));
  }
  return _labelsCache;
}
// Match the pending (other-release) user labels of `field` against its served index by position.
function resolvePendingLabels(field: string) {
  if (!_labelsCache || !_pendingLabels.length) return;
  const idx = _indexCache[field];
  if (!idx) return;
  const mine = _pendingLabels.filter(l => l.field === field);
  if (!mine.length) return;
  _pendingLabels = _pendingLabels.filter(l => l.field !== field);
  const ids = matchNearest(mine.map(l => ({ ra: l.ra!, dec: l.dec! })), idx);
  let added = 0;
  mine.forEach((l, i) => { if (ids[i] != null) { _labelsCache!.push({ ...l, id: ids[i]! }); added++; } });
  if (added) notifyLabels();
}
// Push a freshly-submitted label into the module cache so an immediate re-search sees it
// without a round-trip (the card also updates its own local state — see AddNameControl).
export function addLabelToCache(rec: LabelRec) {
  if (_labelsCache) _labelsCache.push(rec);
  notifyLabels();
}
// Synchronous lookup once labels are loaded (used to tag a freshly-fetched object).
export function labelFor(field: string, id: number): LabelRec | undefined {
  return _labelsCache?.find(l => l.field === field && l.id === id);
}

// The loaded index for a field, if it has been fetched this session (used to attach
// the selection-failure breakdown to a freshly-fetched object).
export function cachedIndex(field: string): FieldIndex | undefined {
  return _indexCache[field];
}

// ---- cross-release id translation (saved queries) ---------------------------------------------
// Object ids differ between releases. Map ids saved against release `fromVersion` of a field to the
// release it is served at now, by position: each old id's RA/Dec (from that release's committed
// index) → the nearest current object within `tolArcsec`. null = no counterpart. Old indexes are
// fetched raw (id/ra/dec only) and cached separately from the served-index cache.
const _oldPos: Record<string, Promise<Map<number, [number, number]>>> = {};
export async function translateIds(fc: FieldConfig, fromVersion: string, ids: number[], tolArcsec = 0.5): Promise<Map<number, number | null>> {
  const out = new Map<number, number | null>();
  if (fromVersion === fc.version) { for (const id of ids) out.set(id, id); return out; }
  const key = `${fc.prefix}@${fromVersion}`;
  _oldPos[key] ??= (async () => {
    // Old releases' indexes may live only on Corral (v0.99 is not shipped with the site — Pages 1 GB cap).
    const d = await fetchIndexFile(fc, "search", fromVersion);
    const m = new Map<number, [number, number]>();
    for (let i = 0; i < d.id.length; i++) m.set(Number(d.id[i]), [d.ra[i], d.dec[i]]);
    return m;
  })();
  const old = await _oldPos[key];
  await loadField(fc);
  const idx = _indexCache[fc.field];
  if (!idx) { for (const id of ids) out.set(id, null); return out; }
  // 1″ grid of the current index (RA scaled by cos δ), then search the 3×3 neighbourhood.
  const cell = 1 / 3600, dec0 = idx.dec.length ? idx.dec[0] : 0, cosd = Math.cos((dec0 * Math.PI) / 180) || 1;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < idx.n; i++) {
    const k = `${Math.floor((idx.ra[i] * cosd) / cell)},${Math.floor(idx.dec[i] / cell)}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  }
  const tol = tolArcsec / 3600;
  for (const id of ids) {
    const p = old.get(id);
    if (!p) { out.set(id, null); continue; }
    const gx = Math.floor((p[0] * cosd) / cell), gy = Math.floor(p[1] / cell);
    let best = -1, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
        const ddx = (idx.ra[i] - p[0]) * Math.cos((p[1] * Math.PI) / 180), ddy = idx.dec[i] - p[1];
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 < bd) { bd = d2; best = i; }
      }
    }
    out.set(id, best >= 0 && Math.sqrt(bd) <= tol ? idx.id[best] : null);
  }
  return out;
}

// ---- packed cards -----------------------------------------------------------
// Cards are packed ~1000/bucket (bucket = id // bucket-size) into one blob of independently
// gzip'd cards + a small {id:[offset,length]} index, so we range-read a single card instead of
// hitting one of millions of tiny files. A per-field manifest signals the layout; its absence
// means a field still uses legacy per-object cards. All three are cached per session.
const _cardMeta: Record<string, { bucket: number } | null> = {};
const _cardMetaPromise: Record<string, Promise<{ bucket: number } | null>> = {};
const _cardIdxCache: Record<string, Record<string, [number, number]> | null> = {};   // `${field}:${bucket}`
const _cardIdxPromise: Record<string, Promise<Record<string, [number, number]> | null>> = {};

// Per-object CARD read bases, in priority order. Cards (SED/P(z)) can be mirrored to R2 (fast,
// TACC-independent); everything else stays on Corral. With R2_BASE set we read cards from R2 and
// fall back to Corral on any failure. A ?data= override wins and is used alone (dev/custom host).
function objWebBases(fc: FieldConfig): string[] {
  const seg = `${fieldCatDir(fc)}/web`;
  const ov = dataOverride();
  if (ov) return [`${ov}/${seg}`];
  const corral = `${CORRAL_DEFAULT}/${seg}`;
  // SPAM: R2 holds no spam/ keys — its cards are byte-identical to UNICORN's CEERS cards (spam/v1.0
  // is a hard-linked copy of Legacy/CEERS/v1.0; spam/v0.99 matches Legacy/CEERS file for file,
  // checked 2026-12-03), so read those R2 keys and fall back to the SPAM tree on Corral.
  const r2seg = IS_SPAM ? `Legacy/CEERS${fc.version && fc.version !== "0.99" ? `/v${fc.version}` : ""}/web` : seg;
  return R2_BASE ? [`${R2_BASE}/${r2seg}`, corral] : [corral];
}

async function cardMeta(bases: string[], fc: FieldConfig): Promise<{ bucket: number } | null> {
  if (fc.field in _cardMeta) return _cardMeta[fc.field];
  if (fc.field in _cardMetaPromise) return _cardMetaPromise[fc.field];
  const p = (async () => {
    for (const b of bases) {   // R2 first, Corral fallback; 404 on all bases → legacy per-object layout
      try { return await fetchJsonMaybeGz(`${b}/cards/${fc.prefix}_cards.manifest.json`) as { bucket: number }; }
      catch { /* try next base */ }
    }
    return null;
  })();
  _cardMetaPromise[fc.field] = p;
  const m = await p;
  if (m) _cardMeta[fc.field] = m;   // cache only success; a null (transient Corral stall) must NOT
  delete _cardMetaPromise[fc.field]; // poison the field — leave it uncached so the next call retries.
  return m;
}

async function cardIdx(bases: string[], fc: FieldConfig, bucket: number): Promise<Record<string, [number, number]> | null> {
  const key = `${fc.field}:${bucket}`;
  if (key in _cardIdxCache) return _cardIdxCache[key];
  if (key in _cardIdxPromise) return _cardIdxPromise[key];
  const p = (async () => {
    for (const b of bases) {   // R2 first, Corral fallback; absent on all → bucket has no objects
      try { return await fetchJsonMaybeGz(`${b}/cards/${fc.prefix}_cards_${bucket}.idx.json`) as Record<string, [number, number]>; }
      catch { /* try next base */ }
    }
    return null;
  })();
  _cardIdxPromise[key] = p;
  const idx = await p;
  if (idx) _cardIdxCache[key] = idx;   // cache only success; never cache a null from a transient
  delete _cardIdxPromise[key];          // stall, or every card in this bucket is dead for the session.
  return idx;
}

// Fetch one packed card by range-reading its gzip'd blob and inflating it. Returns null if the
// object isn't present in its bucket (→ genuinely no card).
async function fetchPackedCard(bases: string[], fc: FieldConfig, id: number, bucketSize: number): Promise<any | null> {
  const bucket = Math.floor(id / bucketSize);
  const idx = await cardIdx(bases, fc, bucket);
  const ent = idx?.[String(id)];
  if (!ent) return null;
  const [off, len] = ent;
  return runT(async (signal) => {
    for (const b of bases) {   // R2 first, Corral fallback — the .bin is byte-identical across mirrors
      try {
        const r = await fetch(`${b}/cards/${fc.prefix}_cards_${bucket}.bin`, {
          headers: { Range: `bytes=${off}-${off + len - 1}` }, signal,
        });
        if (!r.ok) continue;
        let bytes = new Uint8Array(await r.arrayBuffer());   // under `signal` → mid-body stall aborts
        // If the server ignored Range and sent the whole pack (200, not 206), slice to our card.
        if (r.status === 200 && bytes.length > len) bytes = bytes.slice(off, off + len);
        const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
        return JSON.parse(text);
      } catch { /* aborted or network error → try next base */ }
    }
    return null;
  });
}

export async function fetchObject(fc: FieldConfig, id: number, zg: ZGrid): Promise<SourceResult | null> {
  try {
    const bases = objWebBases(fc);   // R2 (if enabled) → Corral fallback; cards only
    let o: any;
    const meta = await cardMeta(bases, fc);
    if (meta && meta.bucket > 0) {
      // Packed layout: range-read the single card. Absent from its bucket → no card.
      o = await fetchPackedCard(bases, fc, id, meta.bucket);
      if (o == null) return null;
    } else {
      // Legacy per-object cards under web/cards/ (older uploads used web/objects/).
      o = await runT(async (signal) => {
        for (const b of bases) {
          let r = await fetch(`${b}/cards/${fc.prefix}_${id}.json`, { signal });
          if (!r.ok) r = await fetch(`${b}/objects/${fc.prefix}_${id}.json`, { signal });
          if (r.ok) return r.json();
        }
        return null;
      });
      if (o == null) return null;
    }
    let selFail: SourceResult["selFail"] | undefined;
    const cIdx = cachedIndex(fc.field);
    const pos = cIdx ? cIdx.id.indexOf(id) : -1;
    if (cIdx && pos >= 0) selFail = selFailFromIndex(cIdx, pos);
    // Dense-Basis physical properties for THIS object (cached per field; same index alignment).
    const dball = await loadDb(fc);
    const db = (dball && pos >= 0)
      ? Object.fromEntries(DB_COLS.map(k => [k, dball[k]?.[pos] ?? null]))
      : undefined;
    const cf = (await loadSpecz(fc))[String(id)];   // campfire spec-z match, if any
    await loadLabels();                             // ensure labels are cached for labelFor()
    // The packed card stores the catalog field name (strupcase(prefix), e.g. "PRIMERUDS",
    // "GOODSS") which does NOT match the site's canonical hyphenated name (fc.field,
    // "PRIMER-UDS", "GOODS-S"). Downstream the card render gate, the map, and labelFor all
    // compare against fc.field, so a mismatch leaves the card stuck "Loading…" for every
    // hyphenated field. Normalize to the canonical name here, at the one boundary.
    const nickname = labelFor(fc.field, id);        // famous-object label, if any
    return {
      field: fc.field, row: o.row, pz: o.pz, modelFluxes: o.modelFluxes,
      zgrid: zg.zgrid, pzArr: o.pzArr,
      zgridLowz: zg.zgridLowz, pzArrLowz: o.pzArrLowz, pzAlt: o.pzAlt,
      sedWave: zg.sedWave, sed: o.sed, sedLowz: o.sedLowz,
      selected: o.selected, inspected: o.inspected, sample: o.sample,
      interestLabel: o.interestLabel, zspec: o.zspec,
      zaCirc: o.zaCirc, dchi2: o.dchi2, m1500: o.m1500, m1300: o.m1300, mabs: o.mabs, beta: o.beta,
      aperflags: o.aperflags, aperSNR: o.aperSNR, neighbor: o.neighbor,
      stampUrl: `${corralBase()}/${fieldCatDir(fc)}/web/stamps/${fc.prefix}_${id}.png`,
      rgbUrl: `${corralBase()}/${fieldCatDir(fc)}/web/rgb/${fc.prefix}_${id}.png`,
      selFail,
      czspec: cf?.z ?? undefined, czqual: cf?.q ?? undefined, cfield: cf?.cf, cid: cf?.cid,
      nickname, db,
    };
  } catch {
    return null;
  }
}

// Angular separation in arcsec (small-angle, cos-dec corrected).
export function angSep(ra1: number, dec1: number, ra2: number, dec2: number): number {
  const d2r = Math.PI / 180;
  const dra = (ra2 - ra1) * Math.cos(((dec1 + dec2) / 2) * d2r);
  const dde = dec2 - dec1;
  return Math.sqrt(dra * dra + dde * dde) * 3600;
}

// Instrument / marker colors, shared with the legend.
const HST_COLOR = "#3f8fd0";    // HST/ACS detections (blue — distinct from JWST)
const JWST_COLOR = "#c490d8";   // JWST/NIRCam detections (purple)
const MODEL_COLOR = "#f0c070";  // best-fit model (fluxes + fiducial SED curve)
const LOWZ_COLOR = "#ef9fcd";   // low-z (z<7) alternative model

// Inline SED plot (SVG), log flux axis. Circle size encodes bandwidth (large = wide,
// small = medium/narrow); color encodes instrument (purple HST, lavender JWST). The
// reconstructed best-fit (amber) and low-z (pink dashed) model spectra overlay the points.
export function SEDPlot({ src }: { src: SourceResult }) {
  const w = 480, h = 300, pad = { t: 20, r: 18, b: 44, l: 58 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const xmin = 0.3, xmax = 5.5;

  // Collect detections and upper limits
  const points: { wav: number; flux: number; err: number; isACS: boolean; isMedium: boolean; isUL: boolean }[] = [];
  const noData: string[] = [];
  for (const [filt, wav] of Object.entries(FILTER_WAVES)) {
    const f = src.row[`FLUX_${filt}`];
    const e = src.row[`FLUXERR_${filt}`];
    if (f === undefined || e === undefined) continue;
    if (e > 1e6) { noData.push(filt); continue; }   // no-coverage sentinel (flux −1e−4, err 1e12): "no data", not a limit
    points.push({ wav, flux: f, err: e, isACS: ACS_FILTERS.has(filt), isMedium: MEDIUM_FILTERS.has(filt), isUL: f / e < 1 });
  }

  const modelPts: { wav: number; flux: number }[] = Object.entries(src.modelFluxes)
    .filter(([filt]) => FILTER_WAVES[filt])
    .map(([filt, flux]) => ({ wav: FILTER_WAVES[filt], flux }))
    .filter(p => p.flux > 0);

  // Log flux range from the data (detections + 3σ upper limits)
  const vals = [
    ...points.filter(p => !p.isUL).map(p => p.flux).filter(f => f > 0),
    ...points.filter(p => p.isUL).map(p => 3 * p.err).filter(f => f > 0),
  ];
  const dataMax = vals.length ? Math.max(...vals) : 50;
  const dataMin = vals.length ? Math.min(...vals) : 1;
  const yTop = dataMax * 3;
  const yBot = Math.max(0.15, dataMin / 3);
  const lTop = Math.log10(yTop), lBot = Math.log10(yBot);

  const cx = (wav: number) => pad.l + ((Math.log10(wav) - Math.log10(xmin)) / (Math.log10(xmax) - Math.log10(xmin))) * pw;
  const cyRaw = (flux: number) => pad.t + ph - ((Math.log10(flux <= 0 ? yBot : flux) - lBot) / (lTop - lBot)) * ph;
  const cy = (flux: number) => Math.max(pad.t - 3, Math.min(pad.t + ph + 3, cyRaw(flux)));

  const zaVal = src.pz["ZA"] ?? 0;
  const lyaWav = 0.12157 * (1 + zaVal);  // observed Lyα, microns

  // Decade y-ticks
  const decades: number[] = [];
  for (let k = Math.ceil(lBot); k <= Math.floor(lTop); k++) decades.push(k);

  // Build a model-spectrum polyline (clamped so the Lyman break drops to the floor)
  const sedPoly = (sed?: number[]) => {
    if (!sed || !src.sedWave) return "";
    const out: string[] = [];
    for (let i = 0; i < sed.length; i++) {
      const wv = src.sedWave[i];
      if (wv < xmin || wv > xmax) continue;
      out.push(`${cx(wv).toFixed(1)},${cy(Math.max(sed[i], yBot * 0.7)).toFixed(1)}`);
    }
    return out.join(" ");
  };
  const fidPoly = sedPoly(src.sed);
  const lowzPoly = sedPoly(src.sedLowz);

  return (
    <div style={{ width: "100%", maxWidth: w }}>
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ overflow: "visible", display: "block" }}>
        {/* Plot frame */}
        <rect x={pad.l} y={pad.t} width={pw} height={ph} fill="none" stroke="var(--border-bright)" strokeWidth={1}/>
        {/* Y decade gridlines + ticks */}
        {decades.map(k => (
          <g key={k}>
            <line x1={pad.l} x2={pad.l+pw} y1={cy(10**k)} y2={cy(10**k)} stroke="rgba(120,90,170,0.16)" strokeWidth={0.8}/>
            <line x1={pad.l} x2={pad.l-4} y1={cy(10**k)} y2={cy(10**k)} stroke="var(--text-dim)" strokeWidth={0.8}/>
            <text x={pad.l-7} y={cy(10**k)+3.5} textAnchor="end" fontSize={10} fill="var(--text-dim)" fontFamily="monospace">{10**k}</text>
          </g>
        ))}
        {/* Lyα marker */}
        {lyaWav >= xmin && lyaWav <= xmax && (
          <g>
            <line x1={cx(lyaWav)} x2={cx(lyaWav)} y1={pad.t} y2={pad.t+ph} stroke="var(--text-dim)" strokeWidth={0.8} strokeDasharray="2,3"/>
            <text x={cx(lyaWav)+3} y={pad.t+ph-4} fontSize={9} fill="var(--text-dim)" fontFamily="monospace">Lyα</text>
          </g>
        )}
        {/* Model spectra (behind points) */}
        {lowzPoly && <polyline points={lowzPoly} fill="none" stroke={LOWZ_COLOR} strokeWidth={1.3} strokeDasharray="4,3" opacity={0.85}/>}
        {fidPoly && <polyline points={fidPoly} fill="none" stroke={MODEL_COLOR} strokeWidth={1.6} opacity={0.95}/>}
        {/* Model band fluxes — open squares */}
        {modelPts.map((p,i) => (
          <rect key={i} x={cx(p.wav)-5} y={cy(p.flux)-5} width={10} height={10} fill="none" stroke={MODEL_COLOR} strokeWidth={1.6} />
        ))}
        {/* Detections */}
        {points.filter(p=>!p.isUL).map((p,i) => {
          const x = cx(p.wav), y = cy(p.flux);
          const color = p.isACS ? HST_COLOR : JWST_COLOR;
          const r = p.isMedium ? 3 : 5.5;
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={cy(p.flux+p.err)} y2={cy(Math.max(p.flux-p.err, yBot*0.7))} stroke={color} strokeWidth={1.3}/>
              <circle cx={x} cy={y} r={r} fill={color}/>
            </g>
          );
        })}
        {/* Upper limits — downward arrow at 3σ */}
        {points.filter(p=>p.isUL).map((p,i) => {
          const x = cx(p.wav), y = cy(3*p.err);
          const color = p.isACS ? HST_COLOR : JWST_COLOR;
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={y} y2={y+16} stroke={color} strokeWidth={1.4}/>
              <path d={`M${x-4.5},${y+12} L${x},${y+19} L${x+4.5},${y+12} Z`} fill={color}/>
            </g>
          );
        })}
        {/* X axis ticks */}
        {[0.5,1.0,2.0,3.0,4.0,5.0].map(v => (
          <g key={v}>
            <line x1={cx(v)} x2={cx(v)} y1={pad.t+ph} y2={pad.t+ph+5} stroke="var(--text-dim)" strokeWidth={0.8}/>
            <text x={cx(v)} y={pad.t+ph+18} textAnchor="middle" fontSize={11} fill="var(--text-muted)" fontFamily="monospace">{v}</text>
          </g>
        ))}
        {/* Y axis label */}
        <text x={14} y={pad.t+ph/2} textAnchor="middle" fontSize={11} fill="var(--text-muted)" fontFamily="monospace"
          transform={`rotate(-90,14,${pad.t+ph/2})`}>flux (nJy)</text>
        {/* X axis label */}
        <text x={pad.l+pw/2} y={h-6} textAnchor="middle" fontSize={11} fill="var(--text-muted)" fontFamily="monospace">observed wavelength (μm)</text>
        {/* z_a label */}
        <text x={pad.l+pw-6} y={pad.t+12} textAnchor="end" fontSize={13} fill="var(--accent)" fontFamily="monospace">
          z = {zaVal.toFixed(2)}
        </text>
      </svg>
      <SEDLegend hasLowz={!!lowzPoly} noData={noData} />
    </div>
  );
}

// Legend explaining the SED markers.
function SEDLegend({ hasLowz, noData = [] }: { hasLowz: boolean; noData?: string[] }) {
  const item = (glyph: ReactNode, label: string) => (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
      <svg width={18} height={14} style={{ overflow: "visible" }}>{glyph}</svg>{label}
    </span>
  );
  return (
    <div style={{
      display: "flex", flexWrap: "wrap", gap: "6px 14px", marginTop: "8px",
      fontSize: "0.72rem", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace",
    }}>
      {item(<circle cx={8} cy={7} r={5.5} fill={HST_COLOR} />, "HST wide")}
      {item(<circle cx={8} cy={7} r={5.5} fill={JWST_COLOR} />, IS_ROMAN ? "Roman WFI" : "JWST wide")}
      {item(<circle cx={8} cy={7} r={3} fill={JWST_COLOR} />, "medium / narrow")}
      {item(<g><line x1={0} x2={18} y1={7} y2={7} stroke={MODEL_COLOR} strokeWidth={1.8}/></g>, "best-fit model")}
      {hasLowz && item(<g><line x1={0} x2={18} y1={7} y2={7} stroke={LOWZ_COLOR} strokeWidth={1.6} strokeDasharray="4,3"/></g>, "low-z (z<7)")}
      {item(<rect x={4} y={2} width={10} height={10} fill="none" stroke={MODEL_COLOR} strokeWidth={1.6} />, "model flux")}
      {item(<g><line x1={9} x2={9} y1={0} y2={9} stroke={JWST_COLOR} strokeWidth={1.4} /><path d="M5,6 L9,13 L13,6 Z" fill={JWST_COLOR} /></g>, "3σ upper limit")}
      {noData.length > 0 && <span title="No coverage at this position (catalog flux −1e−4, error 1e12) — not a non-detection">no data: {noData.join(", ")}</span>}
    </div>
  );
}

// P(z) plot — fiducial (solid) with the low-z (z<7) alternative overlaid (dashed pink).
// Alt photo-z variant display metadata (label + overplot colour), keyed by the pzAlt keys the
// generator emits. Order here is the toggle-chip order.
export const PZ_ALT_META: Record<string, { label: string; color: string }> = {
  eelg:    { label: "EELG",    color: "#7ecfb0" },
  circles: { label: "Circles", color: "#f0c070" },
  bbonly:  { label: "BB-only", color: "#6fb1ff" },
  wfc3:    { label: "+WFC3",   color: "#ef9fcd" },
  lrd:     { label: "LRD",     color: "#e5645a" },
};
// Expand a sparse peak window { i, p } back into a dense array over the full z-grid (zeros outside).
function densifyPz(sw: { i: number; p: number[] } | undefined, len: number): number[] | undefined {
  if (!sw || !sw.p || !sw.p.length) return undefined;
  const a = new Array(len).fill(0);
  for (let k = 0; k < sw.p.length; k++) { const j = sw.i + k; if (j >= 0 && j < len) a[j] = sw.p[k]; }
  return a;
}

export function PZPlot({ zgrid, pz, za, zgridLowz, pzLowz, alt }: {
  zgrid: number[]; pz: number[]; za: number;
  zgridLowz?: number[]; pzLowz?: number[];
  alt?: { key: string; color: string; pz: number[] }[];
}) {
  const w = 268, h = 300, pad = { t:20, r:14, b:44, l:40 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  if (!pz.length) return null;

  const lowzOk = !!(zgridLowz && pzLowz && pzLowz.length === zgridLowz.length && pzLowz.length);
  // y-axis top = 1.1x the tallest curve shown (fiducial or any enabled alt variant, so nothing clips).
  const arrMax = (a: number[]) => a.reduce((m, v) => (v > m ? v : m), 0);
  let peak = arrMax(pz);
  for (const a of (alt ?? [])) if (a.pz.length === zgrid.length) peak = Math.max(peak, arrMax(a.pz));
  const pzMax = 1.1 * (peak || 1);
  // Extend the x-axis for very-high-z objects so the P(z) peak isn't clamped off the right edge
  // (e.g. z_a ~ 30). Round up to a multiple of 4 for clean ticks; default 16 for normal redshifts.
  const zmax = (Number.isFinite(za) && za > 15) ? Math.ceil((za + 1) / 4) * 4 : 16;
  const cx = (z: number) => pad.l + (Math.min(z,zmax)/zmax)*pw;
  const cy = (p: number) => Math.max(pad.t, Math.min(pad.t + ph, pad.t + ph - (p/pzMax)*ph));

  const pts = zgrid.map((z,i) => `${cx(z)},${cy(pz[i])}`).join(" ");
  const fill = pts + ` ${cx(zgrid[zgrid.length-1])},${cy(0)} ${cx(zgrid[0])},${cy(0)}`;
  const lowzPts = lowzOk ? zgridLowz!.map((z,i) => `${cx(z)},${cy(pzLowz![i])}`).join(" ") : "";

  return (
    <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ maxWidth: w, display: "block" }}>
      <polygon points={fill} fill="rgba(196,144,216,0.18)" />
      {lowzOk && <polyline points={lowzPts} fill="none" stroke={LOWZ_COLOR} strokeWidth={1.5} strokeDasharray="4,3"/>}
      {/* Alt photo-z variants (drawn under the fiducial line so it stays prominent). */}
      {(alt ?? []).filter(a => a.pz.length === zgrid.length).map(a => (
        <polyline key={a.key} points={zgrid.map((z, i) => `${cx(z)},${cy(a.pz[i])}`).join(" ")}
          fill="none" stroke={a.color} strokeWidth={1.4} strokeOpacity={0.9} />
      ))}
      <polyline points={pts} fill="none" stroke="#c490d8" strokeWidth={1.8}/>
      {/* z_a line — label flips to the left of the line near the right edge so it stays on-screen */}
      <line x1={cx(za)} x2={cx(za)} y1={pad.t} y2={pad.t+ph} stroke="var(--accent2)" strokeWidth={1.2} strokeDasharray="3,2"/>
      {(() => {
        const zaX = cx(za), flip = zaX > pad.l + pw * 0.6;
        return <text x={flip ? zaX - 4 : zaX + 4} y={pad.t + 12} textAnchor={flip ? "end" : "start"} fontSize={11} fill="var(--accent2)" fontFamily="monospace">z_a</text>;
      })()}
      {/* Plot frame + Y ticks */}
      <rect x={pad.l} y={pad.t} width={pw} height={ph} fill="none" stroke="var(--border-bright)" strokeWidth={1}/>
      {[0, 0.25, 0.5, 0.75, 1].map(fr => {
        const val = pzMax * fr, y = cy(val);
        return (
          <g key={fr}>
            <line x1={pad.l} x2={pad.l-4} y1={y} y2={y} stroke="var(--text-dim)" strokeWidth={0.8}/>
            <text x={pad.l-6} y={y+3.5} textAnchor="end" fontSize={9} fill="var(--text-dim)" fontFamily="monospace">{val.toFixed(pzMax >= 1 ? 1 : 2)}</text>
          </g>
        );
      })}
      {/* X axis */}
      {[0, zmax / 4, zmax / 2, (3 * zmax) / 4, zmax].map(v => (
        <g key={v}>
          <line x1={cx(v)} x2={cx(v)} y1={pad.t+ph} y2={pad.t+ph+5} stroke="var(--text-dim)" strokeWidth={0.8}/>
          <text x={cx(v)} y={pad.t+ph+18} textAnchor="middle" fontSize={11} fill="var(--text-muted)" fontFamily="monospace">{v}</text>
        </g>
      ))}
      <text x={pad.l+pw/2} y={h-6} textAnchor="middle" fontSize={11} fill="var(--text-muted)" fontFamily="monospace">redshift z</text>
      {/* Y axis label */}
      <text x={12} y={pad.t+ph/2} textAnchor="middle" fontSize={11} fill="var(--text-muted)" fontFamily="monospace"
        transform={`rotate(-90,12,${pad.t+ph/2})`}>P(z)</text>
      {/* Low-z legend hint — second row so it never collides with the z_a label */}
      {lowzOk && <text x={pad.l+pw-4} y={pad.t+26} textAnchor="end" fontSize={9} fill={LOWZ_COLOR} fontFamily="monospace">z&lt;7 alt</text>}
    </svg>
  );
}

// AB magnitude from flux in nJy:  m_AB = 31.40 − 2.5·log10(F / nJy)
function flux2mag(f: number): string {
  if (f <= 0) return "—";
  return (31.4 - 2.5 * Math.log10(f)).toFixed(2);
}

export function ResultCard({ src }: { src: SourceResult }) {
  // Local nickname override so a name the user submits from this card shows instantly
  // (as a ★ label) without a full reload. Falls back to the fetched famous-object label.
  const [nickname, setNickname] = useState<LabelRec | undefined>(src.nickname);
  // A name added elsewhere (Search table / inspector "＋ name"), or matched by position later.
  useEffect(() => onLabelsChanged(() => {
    const l = labelFor(src.field, Number(src.row["ID"]));
    if (l) setNickname(l);
  }), [src]);
  const pz = src.pz;
  const za = pz["ZA"] ?? 0;
  const zl68 = pz["ZL68"] ?? 0;
  const zu68 = pz["ZU68"] ?? 0;
  // Reference bands: F277W/F444W on JWST, F158W/F184W on Roman (F213W where a field has no F184W).
  const rb = refBandsFor(src.field);
  const MID = rb.mid.toUpperCase(), RED = rb.red.toUpperCase();
  const f277 = src.row[`FLUX_${MID}`] ?? 0;
  const f444 = src.row[`FLUX_${RED}`] ?? 0;
  const rh277 = src.row[`RH_${MID}`] ?? 0;
  const rh444 = src.row[`RH_${RED}`] ?? 0;
  const tier = src.row["DEPTHTIER"] ?? 0;

  // Normalize P(z) (fiducial + low-z) to unit integral for display
  const normalize = (arr: number[] | undefined, grid: number[] | undefined) => {
    if (!arr || !grid || arr.length !== grid.length) return undefined;
    const nrm = arr.reduce((s, v, i) => s + v * (grid[i + 1] - grid[i] || 0.02), 0) || 1;
    return arr.map(v => v / nrm);
  };
  const pzNorm = normalize(src.pzArr, src.zgrid) ?? src.pzArr;
  const pzLowzNorm = normalize(src.pzArrLowz, src.zgridLowz);

  // Alt photo-z variants present on this card → overplot toggles. Each is densified from its peak
  // window and normalized to unit integral (same as the fiducial) so the shapes are comparable.
  const altKeys = Object.keys(PZ_ALT_META).filter(k => src.pzAlt?.[k]);
  const [altOn, setAltOn] = useState<Set<string>>(new Set());
  const altCurves = altKeys
    .filter(k => altOn.has(k))
    .map(k => {
      const norm = normalize(densifyPz(src.pzAlt![k], src.zgrid.length), src.zgrid);
      return norm ? { key: k, color: PZ_ALT_META[k].color, pz: norm } : null;
    })
    .filter((a): a is { key: string; color: string; pz: number[] } => a != null);
  const toggleAlt = (k: string) => setAltOn(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const chip = (color: string): CSSProperties => ({
    fontSize: "0.68rem", padding: "2px 9px", borderRadius: "999px",
    color, background: "rgba(255,255,255,0.03)", border: `1px solid ${color}55`,
  });

  return (
    <div className="card-bright m-pad" style={{ padding: "1.25rem", marginBottom: "12px" }}>
      {/* Header row */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem", flexWrap: "wrap", gap: "8px" }}>
        <div>
          {/* Famous-object label (e.g. "Maisie's Galaxy"), plus any user-submitted name */}
          {nickname && (
            <div className="mono" style={{ marginBottom: "6px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span title={[nickname.ref, nickname.reference ? `ref: ${nickname.reference}` : "", nickname.z != null ? `z=${nickname.z}` : "", nickname.note].filter(Boolean).join(" · ")}
                style={{
                  fontSize: "0.9rem", fontWeight: 700, padding: "3px 11px", borderRadius: "999px",
                  background: "linear-gradient(135deg, var(--lavender), var(--pink))", color: "#1a0f2e", letterSpacing: "0.02em",
                }}>
                ★ {nickname.name}
              </span>
              {nickname.ref && <span style={{ fontSize: "0.68rem", color: "var(--text-dim)" }}>{nickname.ref}</span>}
              {nickname.reference && <span style={{ fontSize: "0.68rem", color: "var(--text-dim)" }}>ref: {nickname.reference}</span>}
            </div>
          )}
          {/* Add-a-name control — shown only to logged-in users (see AddNameControl). */}
          <AddNameControl src={src} onAdded={setNickname} />
          {src.interestLabel && (
            <span className="mono" style={{ fontSize: "1rem", fontWeight: 700, color: "var(--accent-bright)", marginRight: "10px" }}>
              {src.interestLabel}
            </span>
          )}
          <span className="mono" style={{ fontSize: "1rem", fontWeight: 700, color: "var(--accent)" }}>
            ID {src.row["ID"]}
          </span>
          {idNameOf(src) && (
            <span className="mono" style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginLeft: "8px" }}>{idNameOf(src)}</span>
          )}
          <span className="mono" style={{
            marginLeft: "12px", fontSize: "0.72rem",
            background: "var(--accent-dim)", color: "var(--accent2)",
            border: "1px solid rgba(239,159,205,0.2)",
            padding: "2px 8px", borderRadius: "3px",
          }}>
            {src.field.toUpperCase()}
          </span>
          {tier > 0 && (
            <span className="mono" style={{
              marginLeft: "6px", fontSize: "0.72rem",
              color: "var(--text-dim)", padding: "2px 8px",
            }}>
              tier{tier}
            </span>
          )}
        </div>
        <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace" }}>
          {Number(src.row["RA"]).toFixed(5)}, {Number(src.row["DEC"]).toFixed(5)}
        </span>
      </div>

      {/* Status badges */}
      {(src.selected != null || (src.inspected != null && src.inspected > 0) || (src.sample != null && src.sample >= 0) || src.zspec != null || src.czspec != null || (src.aperflags != null && src.aperflags > 0)) && (
        <div className="mono" style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "1rem", marginTop: "-4px" }}>
          {src.selected != null && (
            <span style={chip(src.selected ? "var(--amber)" : "var(--text-dim)")}>
              {src.selected ? "★ Selected" : "not selected"}
            </span>
          )}
          {src.sample != null && src.sample >= 0 && (
            <span style={chip("var(--accent)")}>z-sample {src.sample}</span>
          )}
          {src.inspected != null && src.inspected > 0 && (
            <span style={chip("var(--green)")}>inspected</span>
          )}
          {src.zspec != null && (
            <span style={chip("var(--pink)")}>z-spec {src.zspec.toFixed(3)}</span>
          )}
          {/* campfire spec-z — clickable chip linking straight to the object's spectrum page. */}
          {src.czspec != null && src.cid && (
            <a href={campfireUrl(src.cid)} target="_blank" rel="noopener noreferrer"
              title="Open this object's spectrum on campfire (log in on campfire if needed)"
              style={{ ...chip(qualityColor(src.czqual)), textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "5px" }}>
              🔥 campfire z-spec {src.czspec.toFixed(3)}
              {src.czqual != null && <span style={{ opacity: 0.8 }}>· {QUALITY[src.czqual] ?? `q${src.czqual}`}</span>} ↗
            </a>
          )}
          {src.aperflags != null && src.aperflags > 0 && (
            <span style={chip("var(--red)")}>aper-flag {src.aperflags}</span>
          )}
        </div>
      )}

      {/* Why-not-selected breakdown (mirrors the bioplot "Not Selected: ..." line) */}
      {src.selected === 0 && src.selFail && (src.selFail.det || src.selFail.pix || src.selFail.z) && (
        <div className="mono" style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginBottom: "1rem", marginTop: "-4px" }}>
          <span style={{ color: "var(--red)" }}>Fails:</span>{" "}
          {[
            src.selFail.det ? "detection" : null,
            src.selFail.pix ? "image" : null,
            src.selFail.z ? (src.selFail.zsub.length ? `photo-z (${src.selFail.zsub.join(", ")})` : "photo-z") : null,
          ].filter(Boolean).join(" · ")}
        </div>
      )}

      {/* Plots — SED + P(z) shrink together so they stay side-by-side well below the
          SED+P(z) natural width (the SVGs scale via viewBox); wrap only on very narrow screens. */}
      <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ flex: "2 1 300px", minWidth: 0 }}>
          <div className="mono" style={{ fontSize: "0.7rem", color: "var(--text-dim)", marginBottom: "4px" }}>SED</div>
          <SEDPlot src={src} />
        </div>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div className="mono" style={{ fontSize: "0.7rem", color: "var(--text-dim)", marginBottom: "4px" }}>P(z)</div>
          <PZPlot zgrid={src.zgrid} pz={pzNorm} za={za} zgridLowz={src.zgridLowz} pzLowz={pzLowzNorm} alt={altCurves} />
          {altKeys.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "6px" }}>
              {altKeys.map(k => {
                const on = altOn.has(k), meta = PZ_ALT_META[k];
                return (
                  <button key={k} onClick={() => toggleAlt(k)} className="mono"
                    title={`Overplot the ${meta.label} photo-z variant`}
                    style={{ fontSize: "0.66rem", padding: "2px 9px", borderRadius: "999px", cursor: "pointer",
                      color: on ? "#1a0f2e" : meta.color, background: on ? meta.color : "transparent",
                      border: `1px solid ${meta.color}${on ? "" : "66"}` }}>
                    {meta.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* On-the-fly color cutout — rendered live from the field's fitsgl tiles (same
          WebGL trilogy color as /data/map), NOT a pre-baked PNG. Only for fields with
          fitsgl tiles online; others show nothing. */}
      {FITSGL_FIELDS.has(src.field?.toUpperCase?.() ?? "") && src.row["RA"] != null && src.row["DEC"] != null && (
        <FitsglCutout
          field={src.field.toUpperCase()}
          ra={Number(src.row["RA"])}
          dec={Number(src.row["DEC"])}
        />
      )}
      {/* Live per-band cutouts (Worker /stamp) with a stretch slider — same as the inspector;
          falls back to the pre-baked PNG for fields the Worker doesn't serve yet. */}
      {Number.isFinite(Number(src.row["RA"])) && Number.isFinite(Number(src.row["DEC"]))
        ? <LiveStampMontage field={src.field} ra={Number(src.row["RA"])} dec={Number(src.row["DEC"])} bands={CARD_STAMP_BANDS} fallbackUrl={src.stampUrl} aperSNR={src.aperSNR} />
        : (src.stampUrl ? <StampMontage url={src.stampUrl} /> : null)}
      {src.aperSNR && <AperSnrTable snr={src.aperSNR} />}

      {/* Per-object comments — private by default, optional public. Only when we have a
          field + id to key on (RLS scopes reads to the user's own + public rows). */}
      {src.field && src.row["ID"] != null && (
        <Comments
          field={src.field}
          objId={src.row["ID"]}
          ra={Number(src.row["RA"])}
          dec={Number(src.row["DEC"])}
        />
      )}

      {/* Properties — slim multi-column strip */}
      <div style={{ marginTop: "1.25rem" }}>
        <div className="mono" style={{ fontSize: "0.7rem", color: "var(--text-dim)", marginBottom: "8px" }}>PROPERTIES</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(84px, 1fr))", gap: "10px 18px" }}>
          {[
            ["Field",  src.field],
            ...(src.row["TILE"] ? [["Tile", String(src.row["TILE"])]] : []),
            ...(src.row["CELL"] ? [["Sky cell", String(src.row["CELL"])]] : []),
            ["ID",     String(src.row["ID"])],
            ...(idNameOf(src) ? [["IDNAME", idNameOf(src)!]] : []),
            ["RA",     src.row["RA"] != null ? Number(src.row["RA"]).toFixed(6) : "—"],
            ["Dec",    src.row["DEC"] != null ? Number(src.row["DEC"]).toFixed(6) : "—"],
            ["z_a",    za.toFixed(3)],
            ["68% CI", `${zl68.toFixed(2)}–${zu68.toFixed(2)}`],
            ["Δχ²",   src.dchi2 != null ? src.dchi2.toFixed(1) : "—"],
            [IS_ROMAN ? "m₁₅₈" : "m₂₇₇",  flux2mag(f277)],
            [IS_ROMAN ? `m${subDigits(RED.slice(1, 4))}` : "m₄₄₄",  flux2mag(f444)],
            ["M_UV",   src.mabs != null ? src.mabs.toFixed(2) : "—"],
            ["β",      src.beta != null ? src.beta.toFixed(2) : "—"],
            // Dense-Basis physical properties (log10; z_DB = DB photo-z vs fiducial z_a)
            ["log M⋆",     src.db?.mass   != null ? Number(src.db?.mass).toFixed(2)   : "—"],
            ["log SFR₁₀",  src.db?.sfr10  != null ? Number(src.db?.sfr10).toFixed(2)  : "—"],
            ["log SFR₁₀₀", src.db?.sfr100 != null ? Number(src.db?.sfr100).toFixed(2) : "—"],
            ["z_DB",       src.db?.z      != null ? Number(src.db?.z).toFixed(2)      : "—"],
            [IS_ROMAN ? "rh,158" : "rh,277", rh277 > 0 ? `${rh277.toFixed(2)}px` : "—"],
            [IS_ROMAN ? `rh,${RED.slice(1, 4)}` : "rh,444", rh444 > 0 ? `${rh444.toFixed(2)}px` : "—"],
          ].map(([label, val]) => (
            <div key={label}>
              <div className="mono" style={{ fontSize: "0.6rem", color: "var(--text-dim)", letterSpacing: "0.04em", marginBottom: "2px" }}>{label}</div>
              <div className="mono" style={{ fontSize: "0.8rem", color: "var(--text)" }}>{val}</div>
            </div>
          ))}
        </div>
      </div>
      <div style={{ marginTop: "10px", textAlign: "right" }}>
        <button onClick={() => flagSpurious(src)} className="mono" title="Report this source as spurious / an artifact"
          style={{ background: "none", border: "none", color: "var(--text-dim)", fontSize: "0.68rem", cursor: "pointer", letterSpacing: "0.03em" }}>
          ⚑ flag as spurious
        </button>
      </div>
    </div>
  );
}

// ---- "Add name" control ----------------------------------------------------
// Logged-in users can attach a name + reference to an object, straight from its card.
// The row goes into Supabase public.object_labels (RLS: public SELECT, authenticated
// INSERT — the anon client's session JWT satisfies the policy). On success the label
// merges into the By-Name search (loadLabels) and shows immediately as a ★ on the card.
// Hidden entirely when signed out (mirrors the /data/review auth pattern).
function AddNameControl({ src, onAdded }: { src: SourceResult; onAdded: (rec: LabelRec) => void }) {
  const { session, role } = useProfile();
  const email = session?.user.email ?? null;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [reference, setReference] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "done">("idle");
  const [err, setErr] = useState("");

  // Only key/admin may attach names (matches the object_labels insert policy). General &
  // pending users don't see the control at all; signed-out users have no email/role. Never on SPAM.
  if (!email || !canAddLabels(role)) return null;

  const save = async () => {
    setErr(""); setState("saving");
    const ra = src.row["RA"] != null ? Number(src.row["RA"]) : null;
    const dec = src.row["DEC"] != null ? Number(src.row["DEC"]) : null;
    const res = await submitLabel({ field: src.field, id: Number(src.row["ID"]), ra, dec, name, reference, email });
    if ("error" in res) { setErr(res.error); setState("idle"); return; }
    onAdded(res.rec);   // ★ on this card (the cache + other views update via addLabelToCache)
    setState("done"); setOpen(false); setName(""); setReference("");
  };

  const inputStyle: CSSProperties = {
    background: "var(--bg)", border: "1px solid var(--border-bright)", borderRadius: "4px",
    color: "var(--text)", fontFamily: "'Space Mono', monospace", fontSize: "0.72rem", padding: "5px 8px",
  };

  if (!open) {
    return (
      <div style={{ marginBottom: "6px" }}>
        <button onClick={() => { setOpen(true); setState("idle"); }} className="mono"
          title="Attach a name + reference to this object (visible to everyone, searchable by name)"
          style={{ background: "none", border: "1px solid var(--border-bright)", borderRadius: "4px", color: "var(--accent2)", fontSize: "0.68rem", cursor: "pointer", padding: "3px 9px", letterSpacing: "0.03em" }}>
          ＋ Add name
        </button>
        {state === "done" && <span className="mono" style={{ marginLeft: "8px", fontSize: "0.68rem", color: "var(--green)" }}>name added ✓</span>}
      </div>
    );
  }

  return (
    <div className="mono" style={{ marginBottom: "8px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <input style={{ ...inputStyle, width: "160px" }} type="text" placeholder="name (required)" value={name}
        onChange={e => setName(e.target.value)} onKeyDown={e => e.key === "Enter" && save()} autoFocus />
      <input style={{ ...inputStyle, width: "190px" }} type="text" placeholder="reference (paper / arXiv / URL)" value={reference}
        onChange={e => setReference(e.target.value)} onKeyDown={e => e.key === "Enter" && save()} />
      <button onClick={save} disabled={state === "saving"} className="mono"
        style={{ background: "var(--accent-dim)", color: "var(--accent)", border: "1px solid rgba(196,144,216,0.35)", borderRadius: "4px", padding: "5px 11px", cursor: state === "saving" ? "wait" : "pointer", fontSize: "0.7rem" }}>
        {state === "saving" ? "saving…" : "Save"}
      </button>
      <button onClick={() => { setOpen(false); setErr(""); }} className="mono"
        style={{ background: "none", color: "var(--text-muted)", border: "1px solid var(--border-bright)", borderRadius: "4px", padding: "5px 11px", cursor: "pointer", fontSize: "0.7rem" }}>
        Cancel
      </button>
      {err && <span style={{ color: "var(--red)", fontSize: "0.68rem" }}>{err}</span>}
    </div>
  );
}

/** Key/admin may attach names (object_labels insert policy); never on the public SPAM build. */
export function canAddLabels(role: string | null | undefined): boolean {
  return !IS_SPAM && (role === "key" || role === "admin");
}
/** Insert a name into public.object_labels, tagged with the release the id belongs to (+ RA/Dec, so
 *  it follows the object to other releases by position). RA/Dec default to the loaded index's.
 *  On success the label goes into the shared cache (every view showing ★ names re-renders). */
export async function submitLabel(a: {
  field: string; id: number; ra?: number | null; dec?: number | null;
  name: string; reference?: string | null; email: string | null;
}): Promise<{ rec: LabelRec } | { error: string }> {
  if (IS_SPAM) return { error: "Names cannot be added here." };
  const nm = a.name.trim();
  if (!nm) return { error: "A name is required." };
  let ra = a.ra ?? null, dec = a.dec ?? null;
  if (ra == null || dec == null) {
    const idx = _indexCache[a.field];
    const i = idx ? idx.id.indexOf(a.id) : -1;
    if (idx && i >= 0) { ra = idx.ra[i]; dec = idx.dec[i]; }
  }
  if (ra == null || dec == null) return { error: "No RA/Dec for this object (needed to carry the name across releases)." };
  const ref = (a.reference ?? "").trim() || null;
  const version = fieldReleaseVersion(a.field);
  const row = { field: a.field, obj_id: a.id, ra, dec, name: nm, reference: ref, submitted_by: a.email, version };
  let { error } = await supabase.from("object_labels").insert(row);
  if (error && /version/i.test(error.message)) {
    // object_labels.version not added yet (SQL pending): fall back to the old row shape.
    const { version: _v, ...old } = row; void _v;
    ({ error } = await supabase.from("object_labels").insert(old));
  }
  if (error) return { error: error.message };
  const rec: LabelRec = { name: nm, field: a.field, id: a.id, ra, dec, reference: ref ?? undefined };
  addLabelToCache(rec);
  return { rec };
}

// Flag a source as spurious: file it into the Supabase `flags` queue (status 'pending')
// for Steven to triage on /data/review. No email. Anonymous callers can insert only.
export async function flagSpurious(src: SourceResult) {
  const id = Number(src.row["ID"]);
  const ra = src.row["RA"] != null ? Number(src.row["RA"]) : null;
  const dec = src.row["DEC"] != null ? Number(src.row["DEC"]) : null;
  const reason = window.prompt(
    `Flag ${src.field} ${id} as spurious?\nOptionally, why does it look wrong? (OK to submit, Cancel to abort)`,
    "",
  );
  if (reason === null) return;  // cancelled
  const { supabase } = await import("@/lib/supabase");
  const { error } = await supabase.from("flags").insert({
    field: src.field, obj_id: id, ra, dec, reason: reason.trim() || null,
  });
  if (error) { window.alert(`Could not submit the flag: ${error.message}`); return; }
  window.alert(`Flagged ${src.field} ${id} for review — thank you!`);
}
