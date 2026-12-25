import { ROMAN_FIELDS } from "@/lib/romanFields";
// fieldGroups — the sky FIELDS that UNICORN's nine CATALOGS live in.
//
// A field is a region of sky (EGS, COSMOS, GOODS-S, …). A catalog is one reduction + its
// catalog (what users download/search). Some fields hold two catalogs that overlap on the sky:
// a full-field catalog plus a separately reduced sub-region (CEERS ⊂ EGS, PRIMER-COSMOS ⊂ COSMOS,
// NGDEEP ⊂ GOODS-S). Cross-match (0.5″, v0.99): 93% of CEERS sources are in EGS, 88% of
// PRIMER-COSMOS in COSMOS, 92% of NGDEEP in GOODS-S — so "most sources appear in both" holds.
// "Tiles" = how a full-field mosaic was REDUCED (EGS NE+SW, COSMOS 20); each is still released
// as ONE merged catalog, so tiles are a detail of a catalog, never a level of this hierarchy.
//
// Keys are the catalog PREFIX (= SEARCH_FIELDS[].prefix, catalogs-page prefix, fields-page id
// without hyphens). Shared by /data/fields, /data/catalogs and the Search field dropdowns.

export type FieldGroup = { field: string; catalogs: string[] };

// Display order: full-field catalog first, then the sub-region catalog.
export const FIELD_GROUPS: FieldGroup[] = [
  { field: "EGS",        catalogs: ["egs", "ceers"] },
  { field: "COSMOS",     catalogs: ["cosmos", "primercosmos"] },
  { field: "GOODS-S",    catalogs: ["goodss", "ngdeep"] },
  { field: "GOODS-N",    catalogs: ["goodsn"] },
  { field: "UDS",        catalogs: ["primeruds"] },
  { field: "Abell 2744", catalogs: ["a2744"] },
  // Roman fields (only listed on the /roman side), one catalog each, from the Roman field manifest.
  ...ROMAN_FIELDS.map(f => ({ field: f.field, catalogs: [f.prefix] })),
];

export type CatalogNote = {
  // Short tag shown next to the catalog name in lists ("full field · NE + SW tiles", "within EGS").
  tag?: string;
  // The field this catalog sits inside, when it is a sub-region of a larger catalog's field.
  within?: string;
  // The tile of the parent's tiled v1.0 catalog this sub-region falls in (NGDEEP → GOODS-S East).
  tile?: string;
  // Explanatory paragraph(s): how it relates to its sibling catalog, and when to use it.
  about?: string;
};

export const CATALOG_NOTES: Record<string, CatalogNote> = {
  egs: {
    tag: "full field · NE + SW tiles, merged",
    about:
      "Full-field catalog of the EGS. Reduced as two tiles (NE and SW) and released as one merged catalog. " +
      "It includes the CEERS area — see also the separate CEERS catalog.",
  },
  ceers: {
    tag: "within EGS",
    within: "EGS",
    about:
      "Lies within the EGS field. The EGS full-field catalog also covers this area, so most sources appear in both catalogs (with different IDs). " +
      "Use CEERS for investigations where you prefer to stick to the “classical” CEERS region, where the deepest broadband data and the most medium-band coverage exists.",
  },
  cosmos: {
    tag: "full field · 20 tiles, merged",
    about:
      "Full-field COSMOS catalog. Reduced as 20 tiles and released as one merged catalog. " +
      "It includes the PRIMER-COSMOS area — see also the separate PRIMER-COSMOS catalog.",
  },
  primercosmos: {
    tag: "within COSMOS",
    within: "COSMOS",
    about:
      "Lies within the COSMOS field. The COSMOS full-field catalog also covers this area, so most sources appear in both catalogs (with different IDs). " +
      "Use PRIMER-COSMOS for investigations where you prefer to stick to the PRIMER region, where the deepest broadband data in COSMOS exists.",
  },
  goodss: {
    tag: "full field · CAMPFIRE",
    about:
      "Full-field GOODS-S catalog. v1.0 is built on the CAMPFIRE reduction (four tiles: North, South, East and West, merged into one catalog); v0.99 used the JADES DR5 imaging. " +
      "The NGDEEP pointing lies in the East (south-east) tile — see also the NGDEEP page.",
  },
  goodsn: {
    tag: "full field · CAMPFIRE",
    about: "Full-field GOODS-N catalog. v1.0 is built on the CAMPFIRE reduction and adds the F187N and F405N narrow bands; v0.999 and v0.99 used the JADES DR5 imaging.",
  },
  ngdeep: {
    tag: "within GOODS-S · East tile",
    within: "GOODS-S",
    tile: "East tile",
    about:
      "The NGDEEP pointing lies entirely within the East (south-east) tile of the GOODS-S v1.0 catalog, which includes the NGDEEP imaging. " +
      "In v1.0 its sources are part of the GOODS-S catalog; the East tile's segmentation map, PSFs and depth maps are listed with GOODS-S v1.0 on the Catalogs page. " +
      "The separate NGDEEP catalog, built on the NGDEEP team's reduction, is served as v0.999.",
  },
};

/** The field group a catalog prefix belongs to (undefined for an unknown prefix). */
export function fieldOf(prefix: string): string | undefined {
  return FIELD_GROUPS.find((g) => g.catalogs.includes(prefix))?.field;
}

/** Order any list of catalog-like items by FIELD_GROUPS (unknown prefixes last, original order). */
export function groupCatalogs<T>(items: T[], prefixOf: (t: T) => string): { field: string; items: T[] }[] {
  const out: { field: string; items: T[] }[] = [];
  const used = new Set<T>();
  for (const g of FIELD_GROUPS) {
    const its = g.catalogs
      .map((p) => items.find((t) => prefixOf(t) === p))
      .filter((t): t is T => t !== undefined);
    its.forEach((t) => used.add(t));
    if (its.length) out.push({ field: g.field, items: its });
  }
  const rest = items.filter((t) => !used.has(t));
  if (rest.length) out.push({ field: "Other", items: rest });
  return out;
}
