// Roman fields, driven by public/searchindex/roman_fields.json — the manifest the Roman publish script
// (roman_publish/publish_roman.sh) commits with every release. Imported at BUILD time: each publish commit
// redeploys Pages, so the site always matches the manifest. Nothing Roman-field-specific (names, versions,
// counts, areas, tiles, bands, fitsgl bases) is hard-coded anywhere else — read it from here.
import manifest from "@/public/searchindex/roman_fields.json";

export type RomanField = {
  field: string;            // NEP, CAR905 (site field key)
  prefix: string;           // nep, car905 (file prefix)
  title: string;
  description: string;
  program?: string;
  order?: number;
  version: string;          // "0.1"
  status?: string;          // "live" | "soon" (coming soon: overview tile only — no search/map/data yet)
  area_planned_arcmin2?: number;    // "soon" fields: planned area (union of the L2 exposures)
  area_footprint_arcmin2?: number;  // live fields: full observed footprint, when bigger than the released area
  centre_ra?: number;       // deg, overview tile
  centre_dec?: number;
  expected?: string;        // "soon" fields: rough availability, e.g. "January 2027"
  nobj?: number;
  area_arcmin2?: number;
  tiles?: string[];         // sky cells
  bands: string[];          // upper case, e.g. F062W
  rgb?: string[];
  red_band?: string;        // red reference band (m_red, card size/flux), e.g. F213W; default F184W, else F213W
  pixscale_arcsec?: number;
  corral: { catalog: string; web?: string; cards?: string; fitsgl: string };
  r2?: { cards?: string; fitsgl?: string };
  // index files: site-bundle paths ("/searchindex/…"), or absolute URLs for an off-bundle release (R2 Worker; Corral fallback)
  searchindex?: Record<string, string>;
  label?: string;           // short release text for the release drop-down
  notes?: string;           // longer release note (overview card)
  releases?: RomanRelease[];
  /** A bigger release being reduced (live fields): shown as a "coming soon" banner on the overview tile. */
  next_release?: { version: string; expected?: string; area_planned_arcmin2?: number; ncells?: number; bands?: string[]; note?: string };
};

// Manifest schema 2 (2026-12-12): a field may list several releases. Each entry carries the per-release
// keys (version, nobj, tiles, bands, searchindex, corral, r2, …); the field's top-level copies of those
// keys describe the DEFAULT release, so a schema-1 reader still sees one consistent release.
export type RomanRelease = Partial<Omit<RomanField, "field" | "prefix" | "title" | "description" | "program" | "order" | "releases">>
  & { version: string; default?: boolean };

const ALL = ((manifest as { fields?: RomanField[] }).fields ?? []);
const RELEASE_KEY = (field: string) => `unicorn_roman_release_${field}`;

/** A field's LIVE releases (a schema-1 entry = one release, its top-level keys). */
export function romanReleases(f: RomanField): RomanRelease[] {
  const rs = (f.releases ?? []).filter(r => (r.status ?? "live") === "live" && r.version);
  return rs.length ? rs : [{ ...f, version: f.version, default: true }];
}
/** The release a field shows by default: the live one marked default, else the top-level version. */
export function defaultRomanRelease(f: RomanField): string {
  const rs = romanReleases(f);
  return (rs.find(r => r.default) ?? rs.find(r => r.version === f.version) ?? rs[0]).version;
}
/** The viewer's release for a field: ?v=<ver> (if the field has it), else localStorage, else the default.
 *  Read once per page load — switching reloads the page, so no module cache mixes two releases. */
function chosenRomanRelease(f: RomanField): string {
  const def = defaultRomanRelease(f);
  if (typeof window === "undefined") return def;
  const have = new Set(romanReleases(f).map(r => r.version));
  try { const q = new URLSearchParams(window.location.search).get("v"); if (q && have.has(q)) return q; } catch { /* ignore */ }
  try { const s = window.localStorage.getItem(RELEASE_KEY(f.field)); if (s && have.has(s)) return s; } catch { /* ignore */ }
  return def;
}
/** Switch a field's release (stored per field) and reload. */
export function setRomanRelease(field: string, version: string) {
  try { window.localStorage.setItem(RELEASE_KEY(field), version); } catch { /* ignore */ }
  const u = new URL(window.location.href);
  u.searchParams.delete("v");
  window.location.replace(u.toString());
}

/** Fields with the viewer's chosen release applied over the top-level keys. */
function resolveRelease(f: RomanField): RomanField {
  const v = chosenRomanRelease(f);
  const r = romanReleases(f).find(x => x.version === v);
  if (!r || v === f.version) return f;
  const { default: _d, ...keys } = r;   // eslint-disable-line @typescript-eslint/no-unused-vars
  return { ...f, ...keys } as RomanField;
}

/** Live Roman fields, in manifest display order, each resolved to the viewer's release. */
export const ROMAN_FIELDS: RomanField[] = ALL
  .filter(f => (f.status ?? "live") === "live")
  .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
  .map(resolveRelease);
/** Fields being reduced but not yet released (manifest status "soon"): overview tiles only. */
export const ROMAN_UPCOMING: RomanField[] = ALL
  .filter(f => f.status === "soon")
  .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
/** Live fields with more than one live release (they get a release drop-down). */
export const ROMAN_MULTI_RELEASE: RomanField[] = ROMAN_FIELDS.filter(f => romanReleases(f).length > 1);

/** Catalog dir under Corral unicorn/Roman/Catalogs/ (from the manifest's corral.catalog URL). */
export function romanDir(f: RomanField): string {
  return f.corral.catalog.match(/\/Roman\/Catalogs\/([^/]+)\//)?.[1] ?? f.field;
}

/** Corral fitsgl base for a field (the manifest gives …/fitsgl.json). */
export function romanFitsglBase(f: RomanField): string {
  return f.corral.fitsgl.replace(/\/fitsgl\.json$/, "");
}

/** Pivot wavelength (µm) from a WFI/NIRCam-style name: F062W → 0.62, F213W → 2.13. */
export const bandWaveFromName = (b: string): number => {
  const m = b.match(/^f(\d{3})/i);
  return m ? parseInt(m[1], 10) / 100 : 99;
};

/** Union of all live Roman fields' bands (upper case), in wavelength order. */
export const ROMAN_BANDS: string[] = [...new Set(ROMAN_FIELDS.flatMap(f => f.bands.map(b => b.toUpperCase())))]
  .sort((a, b) => bandWaveFromName(a) - bandWaveFromName(b));

/** Roman object name (IDNAME) — "<tile>_<n>": the catalog's IDNAME when the index/card carries one,
 *  else derived from the tile + stable ID (ID = tile-block × 1e6 + per-tile number; 4000129 on T04 → t04_129). */
export function romanIdName(id: unknown, tile: unknown, idname?: unknown): string | null {
  if (typeof idname === "string" && idname.trim()) return idname.trim();
  const n = Number(id);
  if (!Number.isFinite(n) || typeof tile !== "string" || !tile.trim()) return null;
  return `${tile.trim().toLowerCase()}_${n % 1_000_000}`;
}
