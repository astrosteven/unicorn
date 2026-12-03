// ---- catalog release version (site-wide) -----------------------------------
// The viewer picks ONE release for the whole site (nav menu, default v1.0). A field without that
// release yet serves v0.99, so every field stays searchable. The choice lives in localStorage
// (or a ?v=0.99 link) and is applied by reloading the page, so no module cache ever mixes two
// releases. Add a field (SEARCH_FIELDS[].field name) to V10_FIELDS once its v1.0 search index is
// committed to public/searchindex/ and its Corral Legacy/<dir>/v1.0/ tree is up.
export const CATALOG_VERSIONS = ["1.0", "0.99"];
export const DEFAULT_CATALOG_VERSION = "1.0";
export const V10_FIELDS = new Set<string>(["GOODS-N", "NGDEEP", "CEERS", "EGS", "PRIMER-UDS", "A2744", "GOODS-S", "PRIMER-COSMOS"]);
const VERSION_KEY = "unicorn_catalog_version";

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
/** The release a field serves under the viewer's choice (v0.99 if it has no v1.0 yet). */
export function fieldReleaseVersion(field: string): string {
  return _ACTIVE_VERSION === "1.0" && V10_FIELDS.has(field) ? "1.0" : "0.99";
}
