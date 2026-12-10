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
  status?: string;          // "live"
  nobj?: number;
  area_arcmin2?: number;
  tiles?: string[];         // sky cells
  bands: string[];          // upper case, e.g. F062W
  rgb?: string[];
  pixscale_arcsec?: number;
  corral: { catalog: string; web?: string; cards?: string; fitsgl: string };
  r2?: { cards?: string; fitsgl?: string };
};

const ALL = ((manifest as { fields?: RomanField[] }).fields ?? []);

/** Live Roman fields, in manifest display order. */
export const ROMAN_FIELDS: RomanField[] = ALL
  .filter(f => (f.status ?? "live") === "live")
  .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));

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
