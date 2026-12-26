import { ROMAN_FIELDS } from "@/lib/romanFields";
// ---- catalog release version (site-wide) -----------------------------------
// The viewer picks ONE release for the whole site (nav menu, default v1.0). A field without that
// release yet serves v0.99, so every field stays searchable. The choice lives in localStorage
// (or a ?v=0.99 link) and is applied by reloading the page, so no module cache ever mixes two
// releases. Add a field (SEARCH_FIELDS[].field name) to V10_FIELDS once its v1.0 search index is
// committed to public/searchindex/ and its Corral Legacy/<dir>/v1.0/ tree is up.
export const CATALOG_VERSIONS = ["1.0", "0.99"];
export const DEFAULT_CATALOG_VERSION = "1.0";
export const V10_FIELDS = new Set<string>(["GOODS-N", "NGDEEP", "CEERS", "EGS", "PRIMER-UDS", "A2744", "GOODS-S", "PRIMER-COSMOS", "COSMOS"]);
// A field whose CURRENT release (served under the "1.0" menu choice) carries another label. GOODS-S:
// the Dec-2026 release was renamed v1.0 → v0.999 on 2026-12-14 (Corral Legacy/GOODSS/v0.999, R2,
// index files) because GOODS-S is being rebuilt as a tiled field that will become its real v1.0.
// When that lands: drop GOODS-S from here (and from SAVED_ALIAS below) and add the new files.
// GOODS-N: same rename on 2026-12-23 (Corral Legacy/GOODSN/v0.999, R2, index files); its CAMPFIRE
// rebuild became the new v1.0 on 2026-12-25 → back to "1.0". GOODS-S's tiled CAMPFIRE v1.0 landed 2026-12-24 → back to "1.0".
// NGDEEP: renamed v1.0 → v0.999 on 2026-12-24 (Steven: NGDEEP has no v1.0).
export const CURRENT_LABEL: Record<string, string> = { "NGDEEP": "0.999" };
/** The label of a field's current release ("1.0", or e.g. "0.999" for GOODS-S / GOODS-N). */
export const currentVersionOf = (field: string): string => CURRENT_LABEL[field] ?? "1.0";
const VERSION_KEY = "unicorn_catalog_version";
// Roman fields have their own fixed release (no v1.0/v0.99 menu) — field name → version, from the
// Roman field manifest (public/searchindex/roman_fields.json via lib/romanFields).
export const ROMAN_FIELD_VERSIONS: Record<string, string> =
  Object.fromEntries(ROMAN_FIELDS.map(f => [f.field, f.version]));
/** Does a saved query (its `fields` list) belong to the Roman side? */
export function isRomanQuery(fields: string[] | null | undefined): boolean {
  return (fields ?? []).some(f => f in ROMAN_FIELD_VERSIONS);
}

export function activeCatalogVersion(): string {
  if (typeof window === "undefined") return DEFAULT_CATALOG_VERSION;
  try {
    const q = new URLSearchParams(window.location.search).get("v");
    if (q && CATALOG_VERSIONS.includes(q)) return q;
  } catch { /* ignore */ }
  try {
    const s = window.localStorage.getItem(VERSION_KEY);
    if (s && CATALOG_VERSIONS.includes(s)) return s;
  } catch { /* storage blocked → default */ }
  return DEFAULT_CATALOG_VERSION;
}

export function setCatalogVersion(v: string) {
  if (!CATALOG_VERSIONS.includes(v)) return;
  try { window.localStorage.setItem(VERSION_KEY, v); } catch { /* ignore */ }
  const u = new URL(window.location.href);
  if (u.searchParams.has("v")) u.searchParams.set("v", v);
  window.location.replace(u.toString());   // full reload → fresh module caches for the new release
}

const _ACTIVE_VERSION = activeCatalogVersion();
// Fields with NO catalog in the current release: their area is inside another field's v1.0 (NGDEEP →
// GOODS-S v1.0 CAMPFIRE, East tile; Steven 2026-12-26). Hidden from every field list while v1.0 is
// chosen (listed again under v0.99); still served as v0.999 so saved queries / inspections resolve.
export const NOT_IN_V10 = new Set<string>(["NGDEEP"]);
/** Is the field offered in field lists (search dropdowns, map, catalogs) under the viewer's release? */
export const fieldListed = (field: string): boolean => !(_ACTIVE_VERSION === "1.0" && NOT_IN_V10.has(field));
/** The release a field serves under the viewer's choice (v0.99 if it has no v1.0 yet). */
export function fieldReleaseVersion(field: string): string {
  if (field in ROMAN_FIELD_VERSIONS) return ROMAN_FIELD_VERSIONS[field];
  return _ACTIVE_VERSION === "1.0" && V10_FIELDS.has(field) ? currentVersionOf(field) : "0.99";
}

// ---- saved queries: which release their object ids belong to ---------------------------------
// saved_queries.catalog_version (text). From 2026-12-03 it records each field's SERVED release:
// one version if all fields agree ("1.0"), else "CEERS:1.0,COSMOS:0.99". Older rows hold one
// plain value: "0.99" (all v0.99 ids), or "1.0" saved 12/2–12/3 while COSMOS was still served at
// v0.99 — so a plain "1.0" means v1.0 only for the fields that were live then (LEGACY_V10).
const LEGACY_V10 = new Set(["GOODS-N", "NGDEEP", "CEERS", "EGS", "PRIMER-UDS", "A2744", "GOODS-S", "PRIMER-COSMOS"]);
export function encodeSavedVersion(fields: string[]): string {
  const vs = fields.map(f => fieldReleaseVersion(f));
  if (vs.length && vs.every(v => v === vs[0])) return vs[0];
  return fields.map((f, i) => `${f}:${vs[i]}`).join(",");
}
// Saved queries recorded before the GOODS-S (2026-12-14) / GOODS-N (2026-12-23) renames say "1.0" for
// ids that are now labelled v0.999 (same catalog, same ids). Remove with the CURRENT_LABEL entry.
// (GOODS-S's alias was dropped 2026-12-24: its old saves were relabelled "GOODS-S:0.999" by
// supabase/goodss_v0999.sql, and a GOODS-S "1.0" now means the new tiled v1.0.)
// (GOODS-N's alias was dropped 2026-12-25 when its CAMPFIRE v1.0 landed: old saves were relabelled
// "GOODS-N:0.999" by supabase/goodsn_v0999.sql, and a GOODS-N "1.0" now means the CAMPFIRE v1.0.)
const SAVED_ALIAS: Record<string, Record<string, string>> = { "NGDEEP": { "1.0": "0.999" } };
export function savedVersionFor(catalogVersion: string | null | undefined, field: string): string {
  const v = savedVersionRaw(catalogVersion, field);
  return SAVED_ALIAS[field]?.[v] ?? v;
}
function savedVersionRaw(catalogVersion: string | null | undefined, field: string): string {
  const cv = catalogVersion || "0.99";
  if (cv.includes(":")) {
    for (const part of cv.split(",")) { const [f, v] = part.split(":"); if (f === field && v) return v; }
    return "0.99";
  }
  if (cv === "1.0") return LEGACY_V10.has(field) ? "1.0" : "0.99";
  return cv;
}
