"use client";
import { BASE_PATH, IS_SPAM, IS_ROMAN, sidePath } from "@/lib/site";
import { romanIdName } from "@/lib/romanFields";
import { encodeSavedVersion } from "@/lib/catalogVersion";
import VersionMenu from "@/app/data/VersionMenu";
import RomanReleaseMenu from "@/app/data/RomanReleaseMenu";
import { useState, useRef, useEffect, Fragment, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useRouter } from "next/navigation";
import JSZip from "jszip";
import { FITSGL_BASE, CAMPFIRE_TRILOGY } from "@/app/data/_card/FitsglCutout";
import { loadFitsglWithFallback } from "@/lib/fitsglSource";
import { CATALOG_NOTES, groupCatalogs } from "@/lib/fieldGroups";  // fields with a fitsgl map + campfire stretch
import ScatterPlot from "./ScatterPlot";  // interactive SVG scatter of the matched set (Plot view)
import { fetchStamp, type StampResult } from "@/lib/photometry";  // live FITS cutouts (Worker /stamp) for the card download
import { precacheStamp, fetchFitsglStamp, fitsglStampAvailable } from "@/lib/fitsglStamp";  // fitsgl-tile stamps + prefetch
import { logUsage } from "@/lib/usage";  // per-user activity (admin dashboard)
import { supabase } from "@/lib/supabase";  // saved queries (logged-in users)
import type { Session } from "@supabase/supabase-js";
// Shared object-card module (data wiring + card renderer), also used by the Explore/Map page.
import {
  CARD_STAMP_BANDS,
  FILTER_WAVES,
  SEARCH_FIELDS,
  fieldCatDir,
  activeCatalogVersion,
  loadField,
  loadIntPz,
  refreshInspections,
  loadFilters,
  loadSpecz,
  loadDb,
  DB_COLS,
  dbLabel,
  dbValuesFor,
  loadLabels,
  fetchObject,
  corralBase,
  angSep,
  campfireUrl,
  qualityColor,
  QUALITY,
  SEDPlot,
  PZPlot,
  ResultCard,
  canAddLabels,
  type SourceResult,
  type SpeczRec,
  type ZGrid,
  REF_LABEL, refAlias, idNameOf,
} from "@/app/data/_card/objectCard";
import { LabelQuick, useLabelsTick } from "@/app/data/_card/LabelControls";  // ★ names + quick "＋ name" (key/admin)
import { useProfile } from "@/lib/roles";

type SearchMode = "id" | "name" | "radec" | "upload" | "query";
type ResultState = "idle" | "searching" | "found" | "notfound" | "multi" | "table";
type QueryRow = { fc: typeof SEARCH_FIELDS[0]; id: number; za: number | null; m444: number | null; zspec: number | null; selected: number | null; cz: SpeczRec | null; extra: (number | string | null)[]; idname?: string | null };

// ---- SQL-style query over the search index ---------------------------------
type IdxRow = Record<string, number | string | null>;
// Numeric queryable columns (must exist in the index).
// Integrated-P(z) columns (INT_*), lazy-loaded from the <prefix>_intpz sidecar (not the base
// index — there are ~40, too heavy to hold in memory for every field). Queryable like any column.
const INT_PZ_COLS: string[] = [
  "int_cen", "int_zgtza_2",
  ...Array.from({ length: 21 }, (_, i) => `int_pz${i}`),        // int_pz0..int_pz20 (unit-z bins)
  "int_pz9p5_12", "int_pz12_15", "int_pz15_20", "int_pz20_35",  // named high-z ranges
  ...Array.from({ length: 15 }, (_, i) => `int_zgt${i + 1}`),   // int_zgt1..int_zgt15 (P(z>n))
];
const INT_PZ_SET = new Set(INT_PZ_COLS);
const QUERY_NUM = ["za", "zl68", "zu68", "z_lowz", "chia", "chia_lowz", "m277", "m444", "m1500", "m1300", "mabs", "beta", "zspec",
  "czspec", "czqual",
  ...DB_COLS,   // Dense Basis physical properties (all fields except EGS/COSMOS): mass/av/sfr10/sfr100 + _16/_84
  "rh_277", "rh_444", "kron_radius", "a_image", "b_image", "x", "y", "depthtier",
  "ra", "dec", "selected", "inspected", "sample",
  "detflag", "pixflag", "zflag", "zsubbits", "nzfail", "spikeflag"];
const QUERY_STR = ["field", "detectcat", "tile"];

// Per-filter photometry is queryable too. The site stores NATIVE bare flux_<f> + fluxerr_<f>
// (nJy) in a separate lazy-loaded <prefix>_filters file, and derives these on the fly:
//   flux_<filt>  native catalog flux (nJy)          e.g.  flux_f150w > 100
//   mag_<filt>   AB mag = 31.4 − 2.5·log10(flux)     e.g.  mag_f277w < 28
//   snr_<filt>   S/N = flux / fluxerr                e.g.  snr_f444w > 5
//   <filtA>-<filtB>  color = −2.5·log10(fA/fB)       e.g.  f150w-f277w < 0.5
// Colors use a 1σ UPPER LIMIT (flux → fluxerr) for any band with S/N < 1, matching how
// a dropout is treated in the catalog. A field lacking a band yields no match for it.
const KNOWN_FILTERS = new Set(Object.keys(FILTER_WAVES).map(f => f.toLowerCase()));
const RE_MAGSNR = /^(mag|snr|flux|fluxerr)_([a-z0-9]+)$/;
const RE_COLOR  = /^([a-z][a-z0-9]*)-([a-z][a-z0-9]*)$/;
const LIMIT_SNR = 1;   // bands with S/N below this are treated as non-detections in colors
// A fluxerr at/above this is a no-coverage SENTINEL (the catalog fills ~1e12), NOT a real 1σ
// uncertainty. Treat such a band as unavailable so out-of-footprint sources don't get nonsense
// "1σ upper limit = 1e12 nJy" colors or absurd SNRs.
const SENTINEL_ERR = 1e9;

// The photo-z sub-criteria, in zsubBits bit order (bit b set = criterion b FAILS). Identical in every
// v0.99/v1.0 search index (`zsubCriteria`); zflag = 1 exactly when zsubBits = 0.
export const ZSUB_CRITERIA = ["intpz", "chia", "dchi2", "snr_break", "rh", "za", "eelg", "dz_circ"];
const RE_ZCRIT = /^(zfail|sel_no)_([a-z0-9_]+)$/;
const zcritBit = (name: string) => ZSUB_CRITERIA.indexOf(name);
// Is `f` a queryable field name (built-in, per-filter, or color)?
function isKnownField(f: string): boolean {
  if (QUERY_NUM.includes(f) || QUERY_STR.includes(f) || INT_PZ_SET.has(f)) return true;
  let m: RegExpMatchArray | null;
  if ((m = f.match(RE_ZCRIT))) return zcritBit(m[2]) >= 0;
  if ((m = f.match(RE_MAGSNR))) return KNOWN_FILTERS.has(m[2]);
  if ((m = f.match(RE_COLOR)))  return KNOWN_FILTERS.has(m[1]) && KNOWN_FILTERS.has(m[2]);
  return false;
}
// The flux (nJy) to use for a band in a COLOR: the measured flux if S/N ≥ 1, else the
// 1σ upper limit (= fluxerr). Returns null if the band's flux/err aren't available.
function bandColorFlux(r: IdxRow, band: string): number | null {
  const f = r[`flux_${band}`], e = r[`fluxerr_${band}`];
  if (typeof f !== "number" || typeof e !== "number" || !(e > 0) || e >= SENTINEL_ERR) return null;
  const used = (f / e >= LIMIT_SNR) ? f : e;   // non-detection → 1σ limit
  return used > 0 ? used : null;
}
// A value-extractor for a column, all derived from the native stored flux_<f>/fluxerr_<f>.
// (Exported so the Plot view's ScatterPlot can pull arbitrary numeric columns off a row.)
export function colGetter(col: string): (r: IdxRow) => number | string | null {
  let m: RegExpMatchArray | null;
  if ((m = col.match(/^flux_([a-z0-9]+)$/)) && KNOWN_FILTERS.has(m[1])) {
    // No coverage (fluxerr = the ~1e12 sentinel, flux = -0.0001) → missing, not a value: such a
    // source never satisfies a flux comparison, and `flux_<f> = none` finds it.
    const fc = `flux_${m[1]}`, ec = `fluxerr_${m[1]}`;
    return r => { const f = r[fc], e = r[ec]; return (typeof f === "number" && typeof e === "number" && e < SENTINEL_ERR) ? f : null; };
  }
  if ((m = col.match(/^fluxerr_([a-z0-9]+)$/)) && KNOWN_FILTERS.has(m[1])) {
    const ec = `fluxerr_${m[1]}`;
    return r => { const e = r[ec]; return (typeof e === "number" && e < SENTINEL_ERR) ? e : null; };
  }
  // Selection bookkeeping. zfail_<crit> = 1 if that photo-z criterion fails; nzfail = how many fail;
  // sel_no_<crit> = 1 if the source would be `selected` with that ONE criterion dropped
  // (selected = detflag · pixflag · zflag · [depthtier ≠ −1] · [inspected ≠ 0], exact for every v1.0 field).
  if ((m = col.match(RE_ZCRIT)) && zcritBit(m[2]) >= 0) {
    const bit = 1 << zcritBit(m[2]);
    if (m[1] === "zfail") return r => (typeof r.zsubbits === "number" ? ((r.zsubbits & bit) ? 1 : 0) : null);
    return r => {
      const b = r.zsubbits;
      if (typeof b !== "number" || typeof r.detflag !== "number") return null;
      if (r.selected === 1) return 1;
      return (r.detflag === 1 && r.pixflag === 1 && (b & ~bit) === 0 && r.depthtier !== -1 && r.inspected !== 0) ? 1 : 0;
    };
  }
  if (col === "nzfail") return r => {
    let b = r.zsubbits; if (typeof b !== "number") return null;
    let n = 0; while (b) { n += b & 1; b >>>= 1; } return n;
  };
  if ((m = col.match(/^mag_([a-z0-9]+)$/)) && KNOWN_FILTERS.has(m[1])) {
    const fc = `flux_${m[1]}`;
    return r => { const f = r[fc]; return (typeof f === "number" && f > 0) ? 31.4 - 2.5 * Math.log10(f) : null; };
  }
  if ((m = col.match(/^snr_([a-z0-9]+)$/)) && KNOWN_FILTERS.has(m[1])) {
    const fc = `flux_${m[1]}`, ec = `fluxerr_${m[1]}`;
    return r => { const f = r[fc], e = r[ec]; return (typeof f === "number" && typeof e === "number" && e > 0 && e < SENTINEL_ERR) ? f / e : null; };
  }
  if ((m = col.match(RE_COLOR)) && KNOWN_FILTERS.has(m[1]) && KNOWN_FILTERS.has(m[2])) {
    const a = m[1], b = m[2];
    return r => { const fa = bandColorFlux(r, a), fb = bandColorFlux(r, b); return (fa != null && fb != null) ? -2.5 * Math.log10(fa / fb) : null; };
  }
  return r => r[col] ?? null;   // stored built-ins: QUERY_NUM/STR
}
// The raw index columns a query needs attached to each row: the native flux_<f>/fluxerr_<f>
// for every band its mag/snr/flux/color tokens reference (all derived quantities read these).
function neededIndexCols(query: string): string[] {
  const q = query.toLowerCase();
  const bands = new Set<string>();
  for (const m of q.matchAll(/\b(?:mag|snr|flux|fluxerr)_([a-z0-9]+)\b/g)) if (KNOWN_FILTERS.has(m[1])) bands.add(m[1]);
  for (const m of q.matchAll(/\b([a-z][a-z0-9]*)-([a-z][a-z0-9]*)\b/g)) {
    if (KNOWN_FILTERS.has(m[1])) bands.add(m[1]);
    if (KNOWN_FILTERS.has(m[2])) bands.add(m[2]);
  }
  const cols: string[] = [];
  for (const b of bands) cols.push(`flux_${b}`, `fluxerr_${b}`);
  return cols;
}

// Integrated-P(z) columns a query references (as whole words) — attached on-demand from the
// lazy <prefix>_intpz sidecar, exactly like the per-filter fluxes.
function neededIntPz(query: string): string[] {
  const q = query.toLowerCase();
  return INT_PZ_COLS.filter(c => new RegExp(`\\b${c}\\b`).test(q));
}

// Columns the results table always shows; other queried columns are added dynamically.
// Header (and sort key) of the fixed red-reference-band column: m₄₄₄ on JWST, m₁₈₄ on Roman.
const M_RED_HDR = IS_ROMAN ? "m_red" : "m₄₄₄";   // Roman: F184W, or F213W in a field without F184W
const TABLE_FIXED_COLS = new Set(["id", "za", "m444", "zspec", "selected"]);
const TABLE_CAP = 500;   // rows rendered in the results table (full set is retained separately)
// Which queryable columns a query references (as whole words), minus the fixed ones —
// these get added to the results table so you see what you filtered on. Includes the
// per-filter mag/snr/flux columns and color terms.
function queriedColumns(query: string): string[] {
  const q = query.toLowerCase();
  const out: string[] = [];
  const add = (c: string) => { if (!TABLE_FIXED_COLS.has(c) && !out.includes(c)) out.push(c); };
  for (const c of [...QUERY_NUM, ...QUERY_STR, ...INT_PZ_COLS]) if (new RegExp(`\\b${c}\\b`).test(q)) add(c);
  for (const m of q.matchAll(/\b(?:mag|snr|flux)_[a-z0-9]+\b/g)) { const c = m[0]; if (isKnownField(c)) add(c); }
  for (const m of q.matchAll(/\b[a-z][a-z0-9]*-[a-z][a-z0-9]*\b/g)) { const c = m[0]; if (isKnownField(c)) add(c); }
  return out;
}

// Compact cell formatter for the dynamic columns.
function fmtCell(v: number | string | null): string {
  if (v == null) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(+v.toFixed(3));
  return String(v);
}

// Parse an uploaded list into [ra,dec] pairs (decimal deg) for "plot as-is" mode. Mirrors the
// upload cross-match parser's header logic: a first row that NAMES columns auto-maps RA/Dec;
// otherwise bare "RA Dec" lines. Lines that don't yield two finite numbers (e.g. ID-only) are
// skipped — an all-ID file yields [].
const UPLOAD_RA_NAMES = new Set(["ra", "raj2000", "radeg", "ra2000", "alpha", "alphaj2000", "rightascension", "raj", "cra"]);
const UPLOAD_DEC_NAMES = new Set(["dec", "de", "decj2000", "decdeg", "dec2000", "delta", "deltaj2000", "declination", "cdec"]);
function parseUploadCoords(text: string): [number, number][] {
  const splitRow = (l: string) => l.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  const rawLines = text.split("\n").map(l => l.trim()).filter(Boolean);
  if (!rawLines.length) return [];
  let raCol = -1, decCol = -1, headerConsumed = false;
  const head = splitRow(rawLines[0].replace(/^#+\s*/, ""));
  if (head.length > 0 && head.every(t => !Number.isFinite(parseFloat(t)))) {
    head.forEach((t, i) => {
      const k = t.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (raCol < 0 && UPLOAD_RA_NAMES.has(k)) raCol = i;
      else if (decCol < 0 && UPLOAD_DEC_NAMES.has(k)) decCol = i;
    });
    headerConsumed = true;
  }
  const dataLines = (headerConsumed ? rawLines.slice(1) : rawLines).filter(l => !l.startsWith("#"));
  const out: [number, number][] = [];
  for (const line of dataLines) {
    const parts = splitRow(line);
    const ra = raCol >= 0 && decCol >= 0 ? parseFloat(parts[raCol]) : (parts.length >= 2 ? parseFloat(parts[0]) : NaN);
    const dec = raCol >= 0 && decCol >= 0 ? parseFloat(parts[decCol]) : (parts.length >= 2 ? parseFloat(parts[1]) : NaN);
    if (Number.isFinite(ra) && Number.isFinite(dec)) out.push([ra, dec]);
  }
  return out;
}

// ---- Sortable results table -------------------------------------------------
// One entry of the FULL retained match set (queryAllRef): field cfg + index row + campfire.
// (Exported so the Plot view can scatter the full matched set.)
export type MatchEntry = { fc: typeof SEARCH_FIELDS[0]; id: number; r: IdxRow; cz: SpeczRec | null };
type SortState = { col: string | null; dir: "asc" | "desc" };

// When the SAME object appears in overlapping fields, keep the preferred field's copy: CEERS over
// EGS, PRIMER-COSMOS over COSMOS. Higher number wins a positional collision; default 0 (fields that
// don't overlap never collide, so their rank is irrelevant).
const FIELD_PRIORITY: Record<string, number> = { "CEERS": 2, "EGS": 1, "PRIMER-COSMOS": 2, "COSMOS": 1 };
const fieldRank = (f: string) => FIELD_PRIORITY[f] ?? 0;

// De-duplicate matches by sky position — the SAME object appears in overlapping fields (EGS↔CEERS,
// COSMOS↔PRIMER-COSMOS). Two entries within `radiusArcsec` are treated as one; the higher-priority
// field wins (ties → first in list order). Implemented as: run the grid dedup over a copy ordered by
// (priority desc, original index asc) so the winner is kept, then restore original list order for
// display. A small angular grid keeps this O(N): bins are sized to the match radius in angular
// degrees (RA scaled by cos δ), so a true match always lands in the 3×3 neighbourhood of a kept point.
function dedupeByPosition(all: MatchEntry[], radiusArcsec: number): MatchEntry[] {
  const cell = radiusArcsec / 3600;               // bin size in degrees (angular)
  const r2 = radiusArcsec * radiusArcsec;
  const grid = new Map<string, { ra: number; dec: number; cosd: number }[]>();
  // Process highest-priority first so it claims the position; ties keep original order.
  const order = all.map((m, i) => i).sort((a, b) => {
    const d = fieldRank(all[b].fc.field) - fieldRank(all[a].fc.field);
    return d !== 0 ? d : a - b;
  });
  const keep = new Array<boolean>(all.length).fill(false);
  for (const idx of order) {
    const m = all[idx];
    const ra = m.r.ra, dec = m.r.dec;
    if (typeof ra !== "number" || typeof dec !== "number") { keep[idx] = true; continue; }  // no position → can't dedupe
    const cosd = Math.cos((dec * Math.PI) / 180) || 1e-6;
    const gx = Math.floor((ra * cosd) / cell), gy = Math.floor(dec / cell);
    let dup = false;
    for (let ix = gx - 1; ix <= gx + 1 && !dup; ix++) {
      for (let iy = gy - 1; iy <= gy + 1 && !dup; iy++) {
        const bucket = grid.get(`${ix}:${iy}`);
        if (!bucket) continue;
        for (const p of bucket) {
          const dRa = (ra - p.ra) * cosd * 3600, dDec = (dec - p.dec) * 3600;
          if (dRa * dRa + dDec * dDec <= r2) { dup = true; break; }
        }
      }
    }
    if (dup) continue;
    keep[idx] = true;
    const k = `${gx}:${gy}`;
    let b = grid.get(k); if (!b) grid.set(k, b = []); b.push({ ra, dec, cosd });
  }
  // Restore original list order for the kept entries.
  return all.filter((_, i) => keep[i]);
}
const DEDUP_RADIUS_ARCSEC = 0.05;
// Upload-List RA/Dec match radius (arcsec). Fixed (the upload box has no per-entry radius field,
// unlike By-RA/Dec); each coord takes the single best match within this radius. Keep in sync with
// the "Accepted formats" help text under the upload box.
const UPLOAD_MATCH_RADIUS = 0.5;
// Results-table column carrying the angular separation (arcsec) from the searched position —
// set on each row's index record by the By-RA/Dec cone search and Upload-List RA/Dec matches.
const SEP_COL = "sep_arcsec";

// Angular units for the By-RA/Dec radius / box inputs (value × factor = arcsec).
type AngUnit = "arcsec" | "arcmin" | "deg";
const ANG_UNITS: { u: AngUnit; label: string; toArcsec: number }[] = [
  { u: "arcsec", label: "″ arcsec", toArcsec: 1 },
  { u: "arcmin", label: "′ arcmin", toArcsec: 60 },
  { u: "deg",    label: "° deg",    toArcsec: 3600 },
];
const isAngUnit = (v: unknown): v is AngUnit => v === "arcsec" || v === "arcmin" || v === "deg";
const toArcsec = (v: number, u: AngUnit) => v * (ANG_UNITS.find(a => a.u === u)?.toArcsec ?? 1);
const fmtAng = (arcsec: number, u: AngUnit) => {
  const v = +(arcsec / (ANG_UNITS.find(a => a.u === u)?.toArcsec ?? 1)).toPrecision(6);
  return u === "deg" ? `${v}°` : u === "arcmin" ? `${v}′` : `${v}″`;
};
const D2R = Math.PI / 180, R2AS = 180 / Math.PI * 3600;
// Exact great-circle separation (haversine; stable at both tiny and large angles), arcsec.
function greatCircleArcsec(ra1: number, dec1: number, ra2: number, dec2: number): number {
  const s1 = Math.sin((dec2 - dec1) * D2R / 2), s2 = Math.sin((ra2 - ra1) * D2R / 2);
  const h = s1 * s1 + Math.cos(dec1 * D2R) * Math.cos(dec2 * D2R) * s2 * s2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h))) * R2AS;
}
// Gnomonic (tangent-plane) offsets of (ra,dec) about (ra0,dec0), arcsec: xi toward +RA (east),
// eta toward +Dec — the standard image-plane projection, so a box is a true on-sky rectangle at
// any size. null for points ≥ 90° away (behind the tangent plane).
function gnomonicArcsec(ra0: number, dec0: number, ra: number, dec: number): { xi: number; eta: number } | null {
  const d0 = dec0 * D2R, d = dec * D2R, da = (ra - ra0) * D2R;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(da);
  if (cosc <= 0) return null;
  return {
    xi: (Math.cos(d) * Math.sin(da) / cosc) * R2AS,
    eta: ((Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(da)) / cosc) * R2AS,
  };
}
// Value-extractor for a sortable column, keyed by the header label / dynamic queryCol name.
// Fixed columns read the fixed fields; dynamic queryCols use colGetter on the index row.
function sortValueGetter(col: string): (m: MatchEntry) => number | string | null {
  switch (col) {
    case "ID":       return m => m.id;
    case "field":    return m => m.fc.field;
    case "z_a":      return m => (typeof m.r.za === "number" ? m.r.za : null);
    case M_RED_HDR:  return m => (typeof m.r.m444 === "number" ? m.r.m444 : null);
    case "zspec":    return m => (typeof m.r.zspec === "number" && m.r.zspec > 0 ? m.r.zspec : null);
    case "campfire": return m => (m.cz && typeof m.cz.z === "number" ? m.cz.z : null);
    case "selected": return m => (typeof m.r.selected === "number" ? m.r.selected : null);
    default: { const g = colGetter(col); return m => g(m.r); }   // dynamic queryCol
  }
}
// Non-sortable header labels (links / expand arrow — no meaningful order).
const UNSORTABLE_COLS = new Set(["", "map"]);
// Sort a copy of the full match set by `col`/`dir`; nulls always sort to the END.
function sortMatches(all: MatchEntry[], col: string, dir: "asc" | "desc"): MatchEntry[] {
  const get = sortValueGetter(col);
  const sign = dir === "asc" ? 1 : -1;
  const keyed = all.map(m => ({ m, v: get(m) }));
  keyed.sort((a, b) => {
    const av = a.v, bv = b.v;
    if (av == null && bv == null) return 0;
    if (av == null) return 1;    // nulls last, both directions
    if (bv == null) return -1;
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * sign;
    return String(av).localeCompare(String(bv)) * sign;
  });
  return keyed.map(k => k.m);
}

// ---- dist(...): angular distance (arcsec) from a position or a catalog object (2026-12-04) ----
//   dist(189.4540, 62.2026) < 3        decimal degrees
//   dist(12:37:49.0, +62:12:09.5) < 3  sexagesimal (RA in hours)
//   dist(goods-n 67798) < 2            a catalog object: field then ID (also goodsn:67798) — resolved to its
//                                      RA/Dec by resolveDistRefs() before the query runs (Search only)
const RE_DIST = /dist\s*\(([^()]*)\)/gi;
function parseSexOrDeg(s: string, isRa: boolean): number | null {
  s = s.trim();
  if (/^[+-]?\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const m = s.match(/^([+-]?)(\d+)[:h\s]+(\d+)[:m\s]+(\d+(?:\.\d+)?)s?$/);
  if (!m) return null;
  const v = parseInt(m[2], 10) + parseInt(m[3], 10) / 60 + parseFloat(m[4]) / 3600;
  return (m[1] === "-" ? -v : v) * (isRa ? 15 : 1);
}
// "ra, dec" → [ra, dec] in degrees; anything else (a field + ID reference) → null
function parseDistCoords(arg: string): [number, number] | null {
  const parts = arg.includes(",") ? arg.split(",") : arg.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const ra = parseSexOrDeg(parts[0], parts[0].includes(":") || /h/i.test(parts[0]));
  const dec = parseSexOrDeg(parts[1], false);
  if (ra == null || dec == null || !(ra >= 0 && ra < 360) || !(dec >= -90 && dec <= 90)) return null;
  return [ra, dec];
}
// Replace every dist(<field> <id>) with dist(<ra>, <dec>) of that object, looked up in the field's
// index. Returns the rewritten query, or an error naming the reference that couldn't be resolved.
export async function resolveDistRefs(query: string): Promise<{ q: string } | { error: string }> {
  const refs = [...query.matchAll(RE_DIST)].filter(m => !parseDistCoords(m[1]));
  let out = query;
  for (const m of refs) {
    const ref = m[1].trim().match(/^([a-z][a-z0-9 _-]*?)\s*[:,\s]\s*(\d+)$/i);
    if (!ref) return { error: `dist(${m[1]}): give "ra, dec" in degrees (or hh:mm:ss ±dd:mm:ss) or "field id", e.g. dist(goods-n 67798)` };
    const norm = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "");
    const fc = SEARCH_FIELDS.find(f => norm(f.field) === norm(ref[1]) || f.prefix === norm(ref[1]));
    if (!fc) return { error: `dist(${m[1]}): unknown field "${ref[1]}"` };
    const { idx } = await loadField(fc);
    const want = parseInt(ref[2], 10);
    const i = idx.id.indexOf(want);
    if (i < 0) return { error: `dist(${m[1]}): no object ${want} in ${fc.field}` };
    out = out.replace(m[0], `dist(${idx.ra[i]}, ${idx.dec[i]})`);
  }
  return { q: out };
}

// Parse a WHERE-style expression into a predicate + the raw index columns it needs attached.
// Supports AND/OR with parentheses for grouping (AND binds tighter than OR, standard),
// e.g.  za > 12 and selected = 1 and (snr_f277w >= 10 or snr_f356w >= 10). Leaf conditions:
// numeric fields > < >= <= = != and `between a and b`; string fields (field, detectcat, tile)
// = / !=; `= none` tests a missing value. Per-filter mag_/snr_/flux_ and colors <a>-<b>.
type Pred = (r: IdxRow) => boolean;
export function makePredicate(query: string): { test: Pred; need: string[] } | { error: string } {
  let q = refAlias(query).trim().toLowerCase();   // Roman: m158/m184 → m277/m444
  if (!q) return { error: "Type a condition, e.g.  za > 9 and m444 < 28" };
  // dist(...) terms → placeholder columns dist__0, dist__1, … (their parentheses would otherwise be
  // read as grouping). Coordinates only here; Search resolves dist(field id) first (resolveDistRefs).
  const distAt: [number, number][] = [];
  let distErr: string | null = null;
  q = q.replace(RE_DIST, (_all, arg: string) => {
    const c = parseDistCoords(arg);
    if (!c) { distErr = distErr ?? `dist(${arg}): use "ra, dec" here (an object reference like dist(goods-n 67798) works in Search)`; return "dist__x"; }
    distAt.push(c); return `dist__${distAt.length - 1}`;
  });
  if (distErr) return { error: distErr };
  const known = (f: string) => /^dist__\d+$/.test(f) || isKnownField(f);
  const getter = (f: string): ((r: IdxRow) => number | string | null) => {
    const dm = f.match(/^dist__(\d+)$/);
    if (!dm) return colGetter(f);
    const [ra0, dec0] = distAt[parseInt(dm[1], 10)];
    return r => { const ra = r.ra, dec = r.dec; return (typeof ra === "number" && typeof dec === "number") ? greatCircleArcsec(ra0, dec0, ra, dec) : null; };
  };
  // Protect the "and" inside `between a and b` so tokenizing on AND/OR won't split it.
  // "__and__" has no \band\b boundary (underscores are word chars), so the tokenizer skips it.
  const NUM_RE = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?";   // plain or scientific (1e12, 2.5e-3)
  q = q.replace(new RegExp(`between\\s+(${NUM_RE})\\s+and\\s+(${NUM_RE})`, "g"), "between $1 __and__ $2");

  const FIELD = "([a-z][\\w]*(?:-[a-z0-9]+)?)";
  // Parse ONE leaf condition -> predicate (or an error).
  function parseLeaf(raw: string): Pred | { error: string } {
    const part = raw.replace(/__and__/g, "and").trim();
    let m: RegExpMatchArray | null;
    if ((m = part.match(new RegExp(`^${FIELD}\\s+between\\s+(${NUM_RE})\\s+and\\s+(${NUM_RE})$`)))) {
      const f = m[1], lo = parseFloat(m[2]), hi = parseFloat(m[3]);
      if (!known(f)) return { error: `Unknown field "${f}"` };
      if (QUERY_STR.includes(f)) return { error: `"${f}" can't use between (not numeric)` };
      const get = getter(f);
      return r => { const v = get(r); return typeof v === "number" && v >= lo && v <= hi; };
    }
    if ((m = part.match(new RegExp(`^${FIELD}\\s*(>=|<=|!=|==|=|>|<)\\s*(.+)$`)))) {
      const f = m[1], op = m[2], valraw = m[3].trim().replace(/^['"]|['"]$/g, "");
      if (!known(f)) return { error: `Unknown field "${f}"` };
      if (QUERY_STR.includes(f)) {
        if (op !== "=" && op !== "==" && op !== "!=") return { error: `use = or != on "${f}"` };
        // Field names compare separator-insensitively (so `field = goodss` matches "GOODS-S"),
        // matching the single-field fast-path; other string columns compare literally.
        const norm = (s: string) => (f === "field" ? s.toLowerCase().replace(/[\s_-]/g, "") : s.toLowerCase());
        const want = norm(valraw);
        return r => { const v = r[f]; if (v == null) return false; const eq = norm(String(v)) === want; return op === "!=" ? !eq : eq; };
      }
      if (valraw === "none" || valraw === "null") {   // missing-value test, e.g. czspec = none
        if (op !== "=" && op !== "==" && op !== "!=") return { error: `use = or != with "none"` };
        const get = getter(f);
        return r => { const v = get(r); const missing = v == null || (typeof v === "number" && !Number.isFinite(v)); return op === "!=" ? !missing : missing; };
      }
      // Reject trailing garbage so a missing space (e.g. `za>8and selected=1`) errors instead of
      // silently parsing as 8 and dropping the rest of the query.
      if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(valraw))
        return { error: `"${valraw}" isn't a plain number — check for a missing space around and/or (e.g. "za > 8 and selected = 1")` };
      const x = parseFloat(valraw);
      if (!Number.isFinite(x)) return { error: `"${valraw}" is not a number` };
      const get = getter(f);
      return r => {
        const v = get(r);
        if (typeof v !== "number" || !Number.isFinite(v)) return false;
        switch (op) {
          case ">": return v > x; case "<": return v < x;
          case ">=": return v >= x; case "<=": return v <= x;
          case "!=": return v !== x; default: return v === x;
        }
      };
    }
    return { error: `Could not parse "${part}". Try  field op value  (e.g. za > 9).` };
  }

  // Tokenize into ( ) and or, plus condition strings between them.
  type Tok = { t: "(" | ")" | "and" | "or" } | { t: "cond"; v: string };
  const toks: Tok[] = [];
  const re = /(\()|(\))|\b(and)\b|\b(or)\b/g;
  let last = 0, mm: RegExpExecArray | null;
  while ((mm = re.exec(q)) !== null) {
    const c = q.slice(last, mm.index).trim();
    if (c) toks.push({ t: "cond", v: c });
    toks.push({ t: (mm[1] ? "(" : mm[2] ? ")" : mm[3] ? "and" : "or") } as Tok);
    last = re.lastIndex;
  }
  const tail = q.slice(last).trim();
  if (tail) toks.push({ t: "cond", v: tail });

  // Recursive descent:  or := and (or and)* ;  and := factor (and factor)* ;  factor := ( or ) | cond
  let pos = 0, parseErr: string | null = null;
  const peek = () => toks[pos];
  function parseOr(): Pred | null {
    const first = parseAnd(); if (!first) return null;
    let node: Pred = first;
    while (peek()?.t === "or") { pos++; const rhs = parseAnd(); if (!rhs) return null; const l: Pred = node; node = r => l(r) || rhs(r); }
    return node;
  }
  function parseAnd(): Pred | null {
    const first = parseFactor(); if (!first) return null;
    let node: Pred = first;
    while (peek()?.t === "and") { pos++; const rhs = parseFactor(); if (!rhs) return null; const l: Pred = node; node = r => l(r) && rhs(r); }
    return node;
  }
  function parseFactor(): Pred | null {
    const tk = peek();
    if (!tk) { parseErr = "Unexpected end of query."; return null; }
    if (tk.t === "(") {
      pos++;
      const inner = parseOr(); if (!inner) return null;
      if (peek()?.t !== ")") { parseErr = "Missing ')'."; return null; }
      pos++;
      return inner;
    }
    if (tk.t === "cond") {
      pos++;
      const leaf = parseLeaf(tk.v);
      if (typeof leaf !== "function") { parseErr = leaf.error; return null; }
      return leaf;
    }
    parseErr = `Unexpected "${tk.t}".`;
    return null;
  }

  const tree = parseOr();
  if (!tree) return { error: parseErr ?? "Could not parse the query." };
  if (pos !== toks.length) return { error: "Unbalanced parentheses in the query." };
  return { test: tree, need: neededIndexCols(query) };
}

// Rasterize a live on-page <svg> (with CSS-variable colors resolved via getComputedStyle)
// to a PNG blob, for bundling plots into the results download. No external refs → no taint.
async function svgToPngBlob(svg: SVGSVGElement, scale = 2): Promise<Blob | null> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const live = svg.querySelectorAll("*");
  const cl = clone.querySelectorAll("*");
  const inline = (l: Element, c: Element) => {
    const cs = getComputedStyle(l);
    (["fill", "stroke", "color", "stop-color"] as const).forEach(p => {
      const v = cs.getPropertyValue(p);
      if (v && v !== "none" && !v.includes("var(")) c.setAttribute(p, v);
    });
  };
  inline(svg, clone);
  live.forEach((n, i) => { if (cl[i]) inline(n, cl[i]); });
  const vb = svg.viewBox.baseVal;
  const w = vb && vb.width ? vb.width : (svg.clientWidth || 480);
  const h = vb && vb.height ? vb.height : (svg.clientHeight || 300);
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(h));
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("width", "100%"); bg.setAttribute("height", "100%");
  bg.setAttribute("fill", getComputedStyle(document.body).backgroundColor || "#0b0817");
  clone.insertBefore(bg, clone.firstChild);
  const xml = new XMLSerializer().serializeToString(clone);
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  const img = new Image();
  try {
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(); img.src = url; });
  } catch { return null; }
  const cv = document.createElement("canvas");
  cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0);
  return await new Promise<Blob | null>(res => cv.toBlob(b => res(b), "image/png"));
}

// Load a Blob into an <img> (for canvas compositing).
// Render a Worker /stamp result into ONE montage image (labelled grayscale grid), so the card
// download can build stamps live from the FITS mosaics — same recipe as the inspector's
// LiveStampMontage/StampCell: symmetric range [-k·noise, +k·noise], inverted (dark = flux),
// NaN (off-image) → white, nearest-neighbor upscale. Returns null if there are no bands.
async function liveStampMontageImage(stamp: StampResult, k: number): Promise<HTMLImageElement | null> {
  const bands = stamp.bands;
  if (!bands.length) return null;
  const CELL = 72, LABEL_H = 14, GAP = 5, PAD = 4;
  const cols = Math.min(bands.length, 8);
  const rows = Math.ceil(bands.length / cols);
  const cellW = CELL, cellH = CELL + LABEL_H;
  const W = PAD * 2 + cols * cellW + (cols - 1) * GAP;
  const H = PAD * 2 + rows * cellH + (rows - 1) * GAP;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  const cs = getComputedStyle(document.body);
  ctx.fillStyle = cs.backgroundColor || "#0b0817";
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "top";
  ctx.font = "10px 'Space Mono', monospace";
  const off = document.createElement("canvas");
  const octx = off.getContext("2d")!;
  bands.forEach((b, idx) => {
    const cx = PAD + (idx % cols) * (cellW + GAP);
    const cy = PAD + Math.floor(idx / cols) * (cellH + GAP);
    // Label
    ctx.fillStyle = cs.color || "#e8e2f2";
    ctx.fillText(b.band.toUpperCase(), cx, cy);
    // Cell: native float patch → grayscale ImageData → nearest-neighbor upscale into the cell.
    const lo = -k * b.noise, span = 2 * k * b.noise || 1;
    const img = octx.createImageData(b.w, b.h);
    const d = img.data;
    for (let i = 0; i < b.pixels.length; i++) {
      const v = b.pixels[i];
      let g: number;
      if (Number.isNaN(v)) { g = 255; }
      else { let t = (v - lo) / span; if (t < 0) t = 0; else if (t > 1) t = 1; g = Math.round((1 - t) * 255); }
      const o = i * 4; d[o] = g; d[o + 1] = g; d[o + 2] = g; d[o + 3] = 255;
    }
    off.width = b.w; off.height = b.h;
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, b.w, b.h, cx, cy + LABEL_H, CELL, CELL);
  });
  const blob = await new Promise<Blob | null>(res => cv.toBlob(b => res(b), "image/png"));
  if (!blob) return null;
  try { return await blobToImage(blob); } catch { return null; }
}

function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = e => { URL.revokeObjectURL(url); rej(e); };
    img.src = url;
  });
}

// Compose ONE image per object: a header line, SED + P(z) (+ the on-the-fly color
// cutout) side-by-side, and the stamp montage below — so the card download is one
// self-describing file per source.
async function composeCardImage(src: SourceResult, sed: HTMLImageElement | null, pz: HTMLImageElement | null, stamp: HTMLImageElement | null, color: HTMLImageElement | null): Promise<Blob | null> {
  const pad = 18, gap = 16, headerH = 36;
  // Top row = SED + P(z) + square color cutout, all scaled to a common height so the SED
  // (natively the tallest) doesn't dominate. Then the stamp filmstrip is scaled to the
  // full row width below, so the per-band grid is large and legible instead of a thumbnail.
  const TOP_H = 290;                       // target height of the plots/color row
  const colLabelH = color ? 16 : 0;
  const scaleW = (img: HTMLImageElement | null, h: number) =>
    img && img.height > 0 ? img.width * (h / img.height) : 0;
  const sedW = scaleW(sed, TOP_H);
  const pzW = scaleW(pz, TOP_H);
  const colSide = color ? TOP_H - colLabelH : 0;   // square, same height as the plots
  const topH = TOP_H;
  const topW = sedW
    + (pz ? (sed ? gap : 0) + pzW : 0)
    + (color ? ((sed || pz) ? gap : 0) + colSide : 0);
  // Stamp filmstrip: scale to span the whole top-row width (upscaled — the stamps are low
  // signal-to-noise cutouts, so a soft enlargement reads fine and beats a tiny grid).
  const stampDrawW = stamp ? topW : 0;
  const stampDrawH = stamp && stamp.width > 0 ? stamp.height * (topW / stamp.width) : 0;
  const contentW = Math.max(topW, stampDrawW);
  const W = contentW + pad * 2;
  const H = pad + headerH + topH + (stamp ? gap + stampDrawH : 0) + pad;
  if (contentW < 10 || H < 60) return null;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const cs = getComputedStyle(document.body);
  ctx.fillStyle = cs.backgroundColor || "#0b0817";
  ctx.fillRect(0, 0, W, H);
  // Header
  const za = src.pz?.["ZA"], ra = src.row?.["RA"], dec = src.row?.["DEC"];
  const hdr = `ID ${src.row?.["ID"]} · ${src.field}`
    + (za != null ? ` · z_a=${Number(za).toFixed(2)}` : "")
    + (src.mabs != null ? ` · M_UV=${Number(src.mabs).toFixed(2)}` : "")
    + (ra != null && dec != null ? `   ${Number(ra).toFixed(5)}, ${Number(dec).toFixed(5)}` : "");
  ctx.fillStyle = cs.color || "#e8e2f2";
  ctx.font = "bold 15px 'Space Mono', monospace";
  ctx.textBaseline = "top";
  ctx.fillText(hdr, pad, pad);
  // Plots row (all scaled to TOP_H)
  const topY = pad + headerH;
  let x = pad;
  if (sed) { ctx.drawImage(sed, x, topY, sedW, TOP_H); x += sedW + gap; }
  if (pz)  { ctx.drawImage(pz, x, topY, pzW, TOP_H); x += pzW + gap; }
  // Color cutout, square, same height as the plots, with a small label.
  if (color && colSide > 0) {
    ctx.fillStyle = cs.color || "#e8e2f2";
    ctx.font = "11px 'Space Mono', monospace";
    ctx.fillText("COLOR", x, topY);
    ctx.drawImage(color, x, topY + colLabelH, colSide, colSide);
  }
  // Stamp filmstrip, full width below.
  if (stamp) ctx.drawImage(stamp, pad, topY + topH + gap, stampDrawW, stampDrawH);
  return await new Promise<Blob | null>(res => cv.toBlob(b => res(b), "image/png"));
}

// The SED + P(z) plots for one object, rendered off-screen so the download can rasterize
// them. Mirrors ResultCard's P(z) normalization.
function CardPlots({ src }: { src: SourceResult }) {
  const za = src.pz["ZA"] ?? 0;
  const normalize = (arr: number[] | undefined, grid: number[] | undefined) => {
    if (!arr || !grid || arr.length !== grid.length) return undefined;
    const nrm = arr.reduce((s, v, i) => s + v * (grid[i + 1] - grid[i] || 0.02), 0) || 1;
    return arr.map(v => v / nrm);
  };
  const pzNorm = normalize(src.pzArr, src.zgrid) ?? src.pzArr;
  const pzLowzNorm = normalize(src.pzArrLowz, src.zgridLowz);
  return (
    <div style={{ width: 500 }}>
      {/* data-plot wrappers so the download grabs the MAIN plot svg, not the SED legend's glyph svgs */}
      <div data-plot="sed"><SEDPlot src={src} /></div>
      <div data-plot="pz"><PZPlot zgrid={src.zgrid} pz={pzNorm} za={za} zgridLowz={src.zgridLowz} pzLowz={pzLowzNorm} /></div>
    </div>
  );
}

// ---- On-the-fly color cutout capture (for the download) ---------------------
// The card's color panel is a live WebGL viewer (@fitsgl/core FitsViewer) with NO
// pre-baked PNG for most fields. To fold that color into the composed download image
// we render a throwaway off-screen FitsViewer at the object's sky position, apply the
// SAME campfire trilogy the /data/map + card use, wait for the first correctly-placed
// frame, then grab a PNG via the core viewer's exportPNG(). exportPNG() forces a
// synchronous draw()+readPixels() in one task BEFORE the browser composites, so it
// returns a real (non-blank) image even though the viewer's WebGL2 context is created
// WITHOUT preserveDrawingBuffer — a naive canvas.toDataURL() here would read blank.
//
// Everything is loaded lazily (dynamic import inside the click handler) so the WebGL
// bundle never touches page prerender and only loads when a download is requested.

// The @fitsgl/core pieces we need, resolved once per download run via dynamic import.
type FitsglMod = {
  FitsViewer: ComponentType<any>;
  loadFitsglConfig: (url: string) => Promise<any>;
  skyToPix: (wcs: any, ra: number, dec: number) => { x: number; y: number };
  DEFAULT_TRILOGY_PARAMS: any;
  explorerBandsFromConfig: (c: any) => any;
  defaultViewFromConfig: (c: any) => any;
  defaultExplorerState: (eb: any, view: any) => any;
  deriveViewerConfig: (eb: any, state: any) => any;
};
async function loadFitsgl(): Promise<FitsglMod> {
  const [core, react] = await Promise.all([import("@fitsgl/core"), import("@fitsgl/core/react")]);
  return {
    FitsViewer: react.FitsViewer as unknown as ComponentType<any>,
    loadFitsglConfig: core.loadFitsglConfig,
    skyToPix: core.skyToPix,
    DEFAULT_TRILOGY_PARAMS: core.DEFAULT_TRILOGY_PARAMS,
    explorerBandsFromConfig: react.explorerBandsFromConfig,
    defaultViewFromConfig: react.defaultViewFromConfig,
    defaultExplorerState: react.defaultExplorerState,
    deriveViewerConfig: react.deriveViewerConfig,
  };
}

// A field's derived ViewerConfig + campfire trilogy params + per-band stats, cached for
// the run (mirrors FitsglCutout.prepare, so one field is set up at most once per zip).
type ColorPrep = { viewer: any; params: any; single: boolean; stats: any[] | null; pixelScale: number };
async function prepareColor(mod: FitsglMod, base: string): Promise<ColorPrep> {
  const { config: fitsgl } = await loadFitsglWithFallback(base);   // R2 first, Corral fallback
  const eb = mod.explorerBandsFromConfig(fitsgl);
  const state = mod.defaultExplorerState(eb, mod.defaultViewFromConfig(fitsgl));
  const viewer = mod.deriveViewerConfig(eb, state);
  const params = { ...mod.DEFAULT_TRILOGY_PARAMS, ...state.trilogyParams, ...CAMPFIRE_TRILOGY };
  const v = viewer.view;
  const names: string[] =
    v.mode === "single" ? [v.band] : v.mode === "rgb" ? [v.r, v.g, v.b] : v.bands.map((b: any) => b.band);
  const raw = names.map((n) => eb.find((b: any) => b.name === n)?.trilogy);
  const stats = raw.every((s: any) => s !== undefined) ? raw : null;
  const g = fitsgl.dataset.bands[0]?.grid?.pixelScaleArcsec;
  return { viewer, params, single: v.mode === "single", stats, pixelScale: g && g > 0 ? g : 0.03 };
}

// Reproduce FitsExplorer's applyTrilogyFromStats on the bare core viewer.
function applyColorTrilogy(viewer: any, prep: ColorPrep): boolean {
  if (prep.stats === null) return false;
  const expectedMode = prep.single ? "single" : "multiband";
  if (viewer.sourceMode !== expectedMode) return false;
  viewer.applyTrilogy(prep.single ? prep.stats[0] : prep.stats, prep.params);
  viewer.setStretchMode("trilogy");
  return true;
}

const COLOR_CAPTURE_PX = 200;      // backing size of the throwaway viewer (CSS px)
const COLOR_FOV_ARCSEC = 2.4;      // matches the card / retired static RGB stamp

// One throwaway off-screen viewer that renders the object's color, then hands its PNG
// data URL back via onDone (exactly once — captured or, on prop-driven timeout, null).
// Rendered into the shared holder root, one object at a time (serial), so we never
// exceed the browser's WebGL context cap.
function ColorCapture({ mod, prep, ra, dec, onDone }: {
  mod: FitsglMod; prep: ColorPrep; ra: number; dec: number; onDone: (url: string | null) => void;
}) {
  const handleRef = useRef<any>(null);
  const doneRef = useRef(false);
  const placedRef = useRef(false);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hardRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finish = (url: string | null) => {
    if (settleRef.current) { clearTimeout(settleRef.current); settleRef.current = null; }
    if (hardRef.current) { clearTimeout(hardRef.current); hardRef.current = null; }
    if (!doneRef.current) { doneRef.current = true; onDone(url); }
  };
  useEffect(() => () => {
    if (settleRef.current) clearTimeout(settleRef.current);
    if (hardRef.current) clearTimeout(hardRef.current);
  }, []);

  // Center on the target and zoom to COLOR_FOV_ARCSEC across COLOR_CAPTURE_PX. Same math
  // as FitsglCutout.placeCamera. Returns false until wcs is available.
  const place = (): boolean => {
    const h = handleRef.current;
    if (!h) return false;
    const viewer = h.getViewer?.();
    if (!viewer) return false;
    const wcs = viewer.getWcs?.();
    if (!wcs) return false;
    const px = mod.skyToPix(wcs, ra, dec);
    if (!Number.isFinite(px.x) || !Number.isFinite(px.y)) return false;
    h.setCenter(px.x, px.y);
    const nativeAcross = COLOR_FOV_ARCSEC / prep.pixelScale;
    if (nativeAcross > 0) h.setZoom(COLOR_CAPTURE_PX / nativeAcross);
    return true;
  };

  const onReady = (h: any) => {
    handleRef.current = h;
    const viewer = h.getViewer?.();
    if (viewer) applyColorTrilogy(viewer, prep);
    place();
  };

  // Grab the PNG synchronously (exportPNG forces draw()+readPixels() in one task, so the
  // drawing buffer is valid without preserveDrawingBuffer).
  const grab = () => {
    if (doneRef.current) return;
    try {
      const url = handleRef.current?.exportPNG?.() ?? null;
      finish(url);   // even a partial paint beats no color; null is handled upstream
    } catch { finish(null); }
  };

  // On the first correctly-placed frame, arm a short settle so the newly-centered tiles
  // have time to stream in before we read the buffer, then capture. (Well within the
  // per-object timeout enforced by the caller.)
  // Tiled fields (EGS/COSMOS) stream tiles in over several frames after the camera is
  // placed; grabbing on a fixed short delay caught a half-loaded pyramid (a diagonal
  // olive/black split). Instead, once placed, (re)arm a short quiescence timer on EVERY
  // frame — each newly-arrived tile fires another frame and pushes the grab back — so we
  // only capture once the tiles have stopped arriving. A hard cap guarantees completion.
  const armQuiesce = () => {
    if (settleRef.current) clearTimeout(settleRef.current);
    settleRef.current = setTimeout(grab, 550);   // grab ~0.55s after the last frame
  };
  const onFrame = () => {
    if (doneRef.current) return;
    if (!placedRef.current) {
      const viewer = handleRef.current?.getViewer?.();
      if (viewer) applyColorTrilogy(viewer, prep);
      if (place()) {
        placedRef.current = true;
        armQuiesce();
        // Hard cap: if frames never quiet down (continuous redraw), grab anyway — by now
        // the tiles are certainly resident.
        hardRef.current = setTimeout(grab, 3200);
      }
    } else {
      armQuiesce();   // reset the quiescence window while tiles are still streaming
    }
  };

  const FitsViewer = mod.FitsViewer;
  return (
    <FitsViewer
      config={prep.viewer}
      onReady={onReady}
      onFrame={onFrame}
      onError={() => finish(null)}
      style={{ width: COLOR_CAPTURE_PX, height: COLOR_CAPTURE_PX, pointerEvents: "none" }}
    />
  );
}

export default function SearchPage() {
  const [mode, setMode] = useState<SearchMode>("id");
  // Logged-in session (for "Save query" — anonymous users see a sign-in hint instead).
  const [session, setSession] = useState<Session | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);
  // Named-object labels in the results table: ★ for everyone; "＋ name" for key/admin (never SPAM).
  const { role } = useProfile();
  const labelAdd = canAddLabels(role);
  useLabelsTick();
  const [idInput, setIdInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [coordInput, setCoordInput] = useState("");   // single "RA, Dec" (deg) entry
  const [radiusInput, setRadiusInput] = useState("0.2");
  // By-RA/Dec shape: "circle" (cone, radiusInput) or "box" (width × height in arcsec, centered on
  // the position, edges along RA/Dec).
  const [shapeInput, setShapeInput] = useState<"circle" | "box">("circle");
  const [boxWInput, setBoxWInput] = useState("10");
  const [boxHInput, setBoxHInput] = useState("10");
  const [radiusUnit, setRadiusUnit] = useState<AngUnit>("arcsec");
  const [boxWUnit, setBoxWUnit] = useState<AngUnit>("arcsec");
  const [boxHUnit, setBoxHUnit] = useState<AngUnit>("arcsec");
  const [uploadText, setUploadText] = useState("");
  // Upload "plot as-is": skip the UNICORN cross-match and drop the raw RA/Dec straight on a
  // chosen field's map (a general MSA-planning canvas for any external target list).
  const [uploadRaw, setUploadRaw] = useState(false);
  const [uploadRawField, setUploadRawField] = useState<string>(() => {
    const f = SEARCH_FIELDS.find(x => x.available && FITSGL_BASE[x.field]);
    return f ? f.field : "";
  });
  const [queryInput, setQueryInput] = useState(() =>
    (typeof window !== "undefined" && localStorage.getItem("unicorn_lastQuery")) || "za > 9 and m444 < 28 and selected = 1");
  const [viewColsInput, setViewColsInput] = useState("");   // extra columns to SHOW (not filter on)
  const [queryRows, setQueryRows] = useState<QueryRow[]>([]);
  const [queryCols, setQueryCols] = useState<string[]>([]);
  const [sort, setSort] = useState<SortState>({ col: null, dir: "asc" });
  const [resultView, setResultView] = useState<"table" | "plot">("table");   // results table vs. scatter plot
  const [defsOpen, setDefsOpen] = useState(false);
  const [zipping, setZipping] = useState<string | null>(null);

  // Bundle a "result card" per shown row into one zip: the stamp montage (from Corral),
  // the SED and P(z) plots rasterized to PNG, and the on-the-fly WebGL color cutout.
  // Per-object detail is fetched concurrently; the plots are rendered off-screen and
  // rasterized serially (shared React root), and the color is captured serially in the
  // same root (one WebGL context at a time). Runs over the FULL matched set.
  async function downloadResultStamps() {
    if (!queryAllRef.current.length || zipping) return;
    const zip = new JSZip();
    // FULL matched set (every object, not just the ≤500 rendered in the table).
    const rows = queryAllRef.current.map(m => ({ fc: m.fc, id: m.id }));
    const total = rows.length;
    logUsage("download", { kind: "cards", n: total });   // per-user activity (admin dashboard)
    setZipping(`0/${total}`);
    // Live-stamp stretch: reuse the inspector's persisted "hardness" (unicorn_stampStretch) so
    // the downloaded montages match what the user sees; default 2.5σ.
    let stampK = 2.5;
    try { const v = Number(window.localStorage.getItem("unicorn_stampStretch")); if (Number.isFinite(v) && v >= 1 && v <= 12) stampK = v; } catch { /* private mode */ }

    // 1) Fetch per-object detail concurrently.
    const srcs: (SourceResult | null)[] = new Array(total).fill(null);
    const queue = rows.map((_, i) => i);
    let fetched = 0;
    async function fetchWorker() {
      while (queue.length) {
        const i = queue.shift()!;
        try {
          const { zg } = await loadField(rows[i].fc);
          srcs[i] = await fetchObject(rows[i].fc, rows[i].id, zg);
        } catch { /* skip */ }
        fetched++; if (fetched % 5 === 0 || fetched === total) setZipping(`fetch ${fetched}/${total}`);
      }
    }
    await Promise.all(Array.from({ length: 6 }, fetchWorker));

    // 1b) Color-cutout setup. Only if some matched field has fitsgl tiles. Load the WebGL
    // bundle once, and prepare (derive ViewerConfig + trilogy stats) each such field once.
    // Any failure here degrades gracefully — the cards just compose without color.
    const wantColor = rows.some(r => FITSGL_BASE[r.fc.field]);
    let fitsglMod: FitsglMod | null = null;
    const prepCache = new Map<string, ColorPrep | null>();   // field → prep (null = unavailable)
    if (wantColor) {
      try { fitsglMod = await loadFitsgl(); } catch { fitsglMod = null; }
    }
    async function getPrep(field: string): Promise<ColorPrep | null> {
      if (!fitsglMod) return null;
      const base = FITSGL_BASE[field];
      if (!base) return null;
      if (prepCache.has(field)) return prepCache.get(field)!;
      let p: ColorPrep | null = null;
      try { p = await prepareColor(fitsglMod, base); } catch { p = null; }
      prepCache.set(field, p);
      return p;
    }

    // 2) Compose ONE image per object: header + SED + P(z) + color + stamp montage (serial).
    const holder = document.createElement("div");
    holder.style.cssText = "position:fixed;left:-99999px;top:0;width:520px;pointer-events:none;";
    document.body.appendChild(holder);
    const root = createRoot(holder);
    const COLOR_TIMEOUT_MS = 4500;   // per-object cap (> ColorCapture's 3.2s hard grab) so
                                     // one slow cutout can't stall the zip, yet the internal
                                     // quiescence/hard-grab returns a full frame first

    // Capture the color for one object into `imgOut`, rendered in the shared root. Resolves
    // to an <img> (or null) within COLOR_TIMEOUT_MS. Fast-path: a pre-baked static RGB PNG
    // (CEERS only) is fetched directly; otherwise render a throwaway FitsViewer + exportPNG().
    async function captureColor(src: SourceResult, fc: typeof rows[0]["fc"]): Promise<HTMLImageElement | null> {
      const id = Number(src.row["ID"]);
      const ra = Number(src.row["RA"]), dec = Number(src.row["DEC"]);
      // Fast path: pre-baked static RGB PNG. Only CEERS has these baked (verified 200 for
      // CEERS, 404 elsewhere), so we only probe it there — cheap fetch → image.
      if (fc.field === "CEERS") {
        const rgbUrl = src.rgbUrl ?? `${corralBase()}/${fieldCatDir(fc)}/web/rgb/${fc.prefix}_${id}.png`;
        try {
          const resp = await fetch(rgbUrl);
          if (resp.ok) { const b = await resp.blob(); if (b.size > 0) return await blobToImage(b); }
        } catch { /* fall through to WebGL */ }
      }
      // WebGL path.
      if (!fitsglMod || !Number.isFinite(ra) || !Number.isFinite(dec)) return null;
      const prep = await getPrep(fc.field);
      if (!prep) return null;
      const mod = fitsglMod;
      const url = await new Promise<string | null>((resolve) => {
        let settled = false;
        const done = (u: string | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve(u); } };
        const timer = setTimeout(() => done(null), COLOR_TIMEOUT_MS);
        flushSync(() => root.render(
          <ColorCapture mod={mod} prep={prep} ra={ra} dec={dec} onDone={done} />
        ));
      });
      // Unmount the viewer (render an empty slot) so its WebGL context is freed before the
      // next object mounts a new one — browsers cap live contexts.
      flushSync(() => root.render(<Fragment />));
      if (!url) return null;
      try { return await blobToImage(await (await fetch(url)).blob()); } catch { return null; }
    }

    let ok = 0, skippedNoData = 0, skippedErr = 0, skippedNoFetch = 0;
    for (let i = 0; i < total; i++) {
      const src = srcs[i]; const r = rows[i];
      if (!src) { skippedNoFetch++; }
      if (src) {
        const base = `${r.fc.field}_${r.id}`;
        // Stamp montage: build it LIVE, matching the card display — fitsgl fpack tiles first
        // (works for every field with a fitsgl build, incl. COSMOS which the Worker can't serve),
        // then the Worker /stamp path (native mosaics), and only then the pre-baked PNG.
        let stampImg: HTMLImageElement | null = null;
        const ra = Number(src.row["RA"]), dec = Number(src.row["DEC"]);
        if (Number.isFinite(ra) && Number.isFinite(dec)) {
          let s: StampResult | null = null;
          if (fitsglStampAvailable(r.fc.field)) {
            try { const fs = await fetchFitsglStamp(r.fc.field, ra, dec, CARD_STAMP_BANDS, 25); if (fs.bands.length) s = fs; } catch { /* → Worker */ }
          }
          if (!s) { try { const ws = await fetchStamp(r.fc.field, ra, dec, undefined, CARD_STAMP_BANDS); if (ws.bands.length) s = ws; } catch { /* → PNG */ } }
          if (s) { try { stampImg = await liveStampMontageImage(s, stampK); } catch { /* → PNG */ } }
        }
        if (!stampImg) {
          try {
            const resp = await fetch(src.stampUrl ?? `${corralBase()}/${fieldCatDir(r.fc)}/web/stamps/${r.fc.prefix}_${r.id}.png`);
            if (resp.ok) stampImg = await blobToImage(await resp.blob());
          } catch { /* field w/o stamps (live or baked): skip */ }
        }
        let sedImg: HTMLImageElement | null = null, pzImg: HTMLImageElement | null = null;
        try {
          flushSync(() => root.render(<CardPlots src={src} />));
          // The MAIN svg per wrapper (not the SED legend's small glyph svgs).
          const sedSvg = holder.querySelector('[data-plot="sed"] svg') as SVGSVGElement | null;
          const pzSvg  = holder.querySelector('[data-plot="pz"] svg')  as SVGSVGElement | null;
          if (sedSvg) { const b = await svgToPngBlob(sedSvg); if (b) sedImg = await blobToImage(b); }
          if (pzSvg)  { const b = await svgToPngBlob(pzSvg);  if (b) pzImg = await blobToImage(b); }
        } catch { /* rasterize failure: skip plots */ }
        // Color cutout (fast-path RGB, else WebGL capture; capped per object).
        let colorImg: HTMLImageElement | null = null;
        if (wantColor) { try { colorImg = await captureColor(src, r.fc); } catch { colorImg = null; } }
        // NEVER let one object abort the whole batch: a compose throw (tainted canvas,
        // OOM, bad image) here used to propagate out of the loop and truncate the zip to
        // whatever had been added so far ("only the first few download"). Guard it.
        let png: Blob | null = null, threw = false;
        try { png = await composeCardImage(src, sedImg, pzImg, stampImg, colorImg); }
        catch { png = null; threw = true; skippedErr++; }
        if (png) { zip.file(`${base}.png`, png); ok++; }
        else if (!threw) { skippedNoData++; }   // all sub-images null → composeCardImage returned null
      }
      if (i % 3 === 0 || i === total - 1) setZipping(`render${wantColor ? "+color" : ""} ${i + 1}/${total}`);
    }
    root.unmount();
    holder.remove();

    if (skippedNoFetch || skippedNoData || skippedErr) {
      console.warn(`[card download] zipped ${ok}/${total}. skipped: ${skippedNoFetch} card-fetch fail, ${skippedNoData} no-imagery, ${skippedErr} compose-error.`);
    }
    if (ok === 0) { setZipping(null); return; }
    setZipping("zipping…");
    const blob = await zip.generateAsync({ type: "blob" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `unicorn_cards_${ok}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    setZipping(null);
  }
  const [queryTotal, setQueryTotal] = useState(0);
  const [queryCard, setQueryCard] = useState<SourceResult | null>(null);
  // Keyed by "field:id" — a bare id collides across fields (an all-fields ID search can match e.g.
  // CEERS 6613 AND GOODS-S 6613, which would open/toggle both rows and mismatch the card).
  const [queryCardId, setQueryCardId] = useState<string | null>(null);
  const queryCardReqRef = useRef<string | null>(null);   // latest requested key — guards a slow fetch from overwriting a newer click
  // Field scope is PER-TAB: each search mode keeps its own field selection, so picking a field on
  // the ID (or Name) tab doesn't silently scope the Upload / coord / query tabs — those have no
  // field selector and must stay "all". Keyed by mode; a missing entry → "all".
  const [searchFieldByMode, setSearchFieldByMode] = useState<Record<string, string>>({});
  const searchField = searchFieldByMode[mode] ?? "all";
  const setSearchField = (v: string) => setSearchFieldByMode(prev => ({ ...prev, [mode]: v }));
  const [status, setStatus] = useState<ResultState>("idle");
  const [results, setResults] = useState<SourceResult[]>([]);
  const [matchSummary, setMatchSummary] = useState("");
  // Per-field search progress (drives the progress bar): how many field indices have loaded of
  // the total this search will touch. null → indeterminate (single-field / instant searches).
  const [searchProgress, setSearchProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [autoRun, setAutoRun] = useState(false);      // set by the ?q= init effect → runs doSearch once state has settled
  const [linkCopied, setLinkCopied] = useState(false); // "🔗 Copy link" → "copied!" flash
  const didInitRef = useRef(false);                    // guards the ?q= init effect so it fires once
  const fileRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLTableRowElement>(null);
  // Every matched object (index row + campfire match), retained for the FULL-list
  // download — not just the ≤500 rendered in the table.
  const queryAllRef = useRef<MatchEntry[]>([]);
  const router = useRouter();

  // "Remove duplicates" toggle: collapse the same object seen in overlapping fields
  // (EGS↔CEERS, COSMOS↔PRIMER-COSMOS) by sky position. queryRawRef holds the pre-dedup set so
  // toggling re-derives the table/count/handoffs WITHOUT re-running the query. The last commit's
  // display cols / getters / summary are stashed so a toggle can rebuild identically.
  const [dedupe, setDedupe] = useState(false);
  const dedupeRef = useRef(dedupe); dedupeRef.current = dedupe;
  const queryRawRef = useRef<MatchEntry[]>([]);
  const lastColsRef = useRef<string[]>([]);
  const lastGettersRef = useRef<((r: IdxRow) => number | string | null)[]>([]);
  const lastSummaryRef = useRef<(shown: number) => string>(() => "");
  const lastRawTotalRef = useRef<number | undefined>(undefined);

  // ---- Map → Search handoff ("open in table") -------------------------------
  // The color map's MSA-quadrant tool stashes its matched objects in localStorage["searchQueue"]
  // ({ label, ts, objects:[{field,id,ra,dec}] }) and opens /data/search?queue=1 in a new tab —
  // the mirror of the map's own localStorage["mapQueue"] handoff, in the other direction. On
  // load, if ?queue=1 and a FRESH (<1h) searchQueue exists, read + clear it and render those
  // objects in the SAME sortable results table the Upload-List / Query modes use: match each
  // {field,id} to its index position (indexRowAt → toQueryRow), exactly like showMatchTable.
  const SEARCH_QUEUE_MAX_AGE_MS = 60 * 60 * 1000;   // 1 h — stale handoffs are ignored
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("queue") !== "1") return;
    // Read but do NOT remove yet: the auth layout can remount this page as the profile
    // resolves, and removing on read would let the second mount find nothing → a blank page.
    // We clear searchQueue only after the table is successfully built (below).
    let raw: string | null = null;
    try { raw = localStorage.getItem("searchQueue"); } catch { return; }
    if (!raw) return;
    let q: { label?: string; ts?: number; where?: string; objects?: { field: string; id: number; ra: number | null; dec: number | null }[] };
    try { q = JSON.parse(raw); } catch { return; }
    if (!q || !Array.isArray(q.objects) || !q.objects.length) return;
    if (typeof q.ts === "number" && Date.now() - q.ts > SEARCH_QUEUE_MAX_AGE_MS) return;
    const label = q.label || "queued objects";

    let cancelled = false;
    (async () => {
      setStatus("searching");
      // Group the queued objects by field so each field's index + spec-z sidecar loads once.
      const byField = new Map<string, number[]>();   // field → ids (in queued order)
      const order: string[] = [];                    // fields in first-seen order
      for (const o of q.objects!) {
        if (!o || typeof o.field !== "string" || !Number.isFinite(o.id)) continue;
        if (!byField.has(o.field)) { byField.set(o.field, []); order.push(o.field); }
        byField.get(o.field)!.push(o.id);
      }
      const CAP = TABLE_CAP;
      const rows: QueryRow[] = [];
      const all: MatchEntry[] = [];
      let total = 0;
      for (const fieldName of order) {
        const fc = SEARCH_FIELDS.find(f => f.field === fieldName);
        if (!fc) continue;
        const { idx } = await loadField(fc);
        if (cancelled) return;
        const sz = await loadSpecz(fc);
        if (cancelled) return;
        // id → index position, so each queued id resolves to its row (indexRowAt) directly.
        const pos = new Map<number, number>();
        for (let i = 0; i < idx.id.length; i++) pos.set(idx.id[i], i);
        for (const id of byField.get(fieldName)!) {
          const i = pos.get(id);
          if (i == null) continue;
          const cz = sz[String(id)] ?? null;
          const r = indexRowAt(idx, i, cz);
          total++;
          if (rows.length < CAP) rows.push(toQueryRow(fc, id, r, cz, []));
          all.push({ fc, id, r, cz });
        }
      }
      if (cancelled) return;
      commitMatches(all, [], [], (n) => n === 0
        ? `No matched sources for "${label}".`
        : `${n.toLocaleString()} source${n === 1 ? "" : "s"} ${q.where ? `from "${label}"` : "in the MSA quadrants"}${n > CAP ? ` — showing first ${CAP}` : ""}.`);
      // Success — now it's safe to clear the handoff so a manual reload doesn't re-trigger it.
      try { localStorage.removeItem("searchQueue"); } catch { /* ignore */ }
    })().catch(() => { if (!cancelled) setStatus("idle"); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Shareable query links: consume ?q= on load ---------------------------
  // A query run writes ?q=<expr>[&cols=<extra>] into the URL (see doSearch's query
  // branch). On a fresh load, if ?q= is present, switch to query mode, seed the box
  // (OVERRIDING the localStorage["unicorn_lastQuery"] preload), and auto-run once state
  // has settled (setState is async, so we flag autoRun and fire from the effect below).
  // Coexists with the ?queue=1 MSA handoff: queue wins if both are present (its own effect
  // already renders a table), so we skip ?q= in that case to avoid a double search.
  useEffect(() => {
    if (didInitRef.current) return;   // once only
    didInitRef.current = true;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("queue") === "1") return;   // let the MSA handoff take precedence
    const q = params.get("q");
    if (q) {
      setMode("query");
      setQueryInput(q);
      const cols = params.get("cols");
      if (cols) setViewColsInput(cols);
      setAutoRun(true);
      return;
    }
    // ?field=<FIELD> (e.g. from the Roman overview cards): open the Query tab with `field = <prefix>`
    // pre-filled (visible + editable; not run). Query mode itself always spans all fields.
    const pf = params.get("field");
    const pfc = pf ? SEARCH_FIELDS.find(f => f.field === pf) : undefined;
    if (pfc) {
      setMode("query");
      setQueryInput(`field = ${pfc.prefix} and `);
      return;
    }
    // No ?q= / ?queue= handoff — restore the last search (its inputs) so returning to this
    // tab from the map/inspector doesn't lose it. Matters most for UPLOAD (its file content
    // has no URL form), but restores every mode. autoRun re-runs it against the cached indices.
    try {
      const raw = sessionStorage.getItem("unicorn_searchState");
      if (raw) {
        const s = JSON.parse(raw) as Record<string, unknown>;
        if (s && typeof s === "object") {
          if (typeof s.mode === "string") setMode(s.mode as SearchMode);
          if (typeof s.idInput === "string") setIdInput(s.idInput);
          if (typeof s.nameInput === "string") setNameInput(s.nameInput);
          if (typeof s.coordInput === "string") setCoordInput(s.coordInput);
          if (typeof s.radiusInput === "string") setRadiusInput(s.radiusInput);
          if (s.shapeInput === "circle" || s.shapeInput === "box") setShapeInput(s.shapeInput);
          if (typeof s.boxWInput === "string") setBoxWInput(s.boxWInput);
          if (typeof s.boxHInput === "string") setBoxHInput(s.boxHInput);
          if (isAngUnit(s.radiusUnit)) setRadiusUnit(s.radiusUnit);
          if (isAngUnit(s.boxWUnit)) setBoxWUnit(s.boxWUnit);
          if (isAngUnit(s.boxHUnit)) setBoxHUnit(s.boxHUnit);
          if (typeof s.uploadText === "string") setUploadText(s.uploadText);
          if (typeof s.queryInput === "string") setQueryInput(s.queryInput);
          if (typeof s.viewColsInput === "string") setViewColsInput(s.viewColsInput);
          if (s.searchFieldByMode && typeof s.searchFieldByMode === "object")
            setSearchFieldByMode(s.searchFieldByMode as Record<string, string>);
          else if (typeof s.searchField === "string" && typeof s.mode === "string")
            setSearchFieldByMode({ [s.mode]: s.searchField });   // migrate old single-value snapshots
          setAutoRun(true);
        }
      }
    } catch { /* ignore malformed snapshot */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fire an auto-run search once state has settled. Two triggers set autoRun: a ?q= link
  // (wait until queryInput matches the URL before firing) and the restore-on-mount above
  // (any mode — fire as soon as the restored inputs are in). Runs once, then clears autoRun.
  useEffect(() => {
    if (!autoRun) return;
    const urlQ = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("q") : null;
    if (urlQ != null && !(mode === "query" && queryInput === urlQ)) return;  // ?q= not settled yet
    setAutoRun(false);
    doSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, mode, queryInput, uploadText, coordInput, idInput, nameInput, radiusInput, shapeInput, boxWInput, boxHInput, radiusUnit, boxWUnit, boxHUnit]);

  // Hand the current query's matched objects to the visual inspector in a NEW TAB (so the
  // query results stay open behind it). localStorage — not sessionStorage — because the new
  // tab is a separate session; the inspector consumes + clears the key on load.
  const INSPECT_HANDOFF_CAP = 10000;
  function sendToInspector() {
    const objs = queryAllRef.current.slice(0, INSPECT_HANDOFF_CAP).map(m => ({
      field: m.fc.field, id: m.id,
      ra: typeof m.r.ra === "number" ? m.r.ra : null,
      dec: typeof m.r.dec === "number" ? m.r.dec : null,
      za: typeof m.r.za === "number" ? m.r.za : null,
      mabs: typeof m.r.mabs === "number" ? m.r.mabs : null,
    }));
    if (!objs.length) return;
    try { localStorage.setItem("inspectQueue", JSON.stringify({ label: queryInput, ts: Date.now(), objects: objs })); } catch { /* quota */ }
    window.open(`${BASE_PATH}${sidePath("/data/inspect")}`, "_blank");
  }

  // Save the current query to the signed-in user's PRIVATE list (public.saved_queries) for later
  // personal inspection. Snapshots the matched ids at save time (frozen set; catalog_version records each
  // field's served release, so the inspector can translate the ids if a field's release changes). Capped so a
  // pathological "everything" query can't blow the row size. RLS scopes the row to this user.
  const SAVE_CAP = 50000;
  async function saveQuery() {
    if (!session) { window.alert("Sign in (Access Data) to save queries to your list."); return; }
    const all = queryAllRef.current;
    if (!all.length) { window.alert("Run a query with results first."); return; }
    const name = window.prompt("Name this saved query:", (mode === "query" ? queryInput : `${mode} search`).slice(0, 80));
    if (!name) return;
    const byField: Record<string, number[]> = {};
    let n = 0;
    for (const m of all) { if (n >= SAVE_CAP) break; (byField[m.fc.field] ??= []).push(m.id); n++; }
    const kept = Math.min(all.length, SAVE_CAP);
    setSaveState("saving");
    const { error } = await supabase.from("saved_queries").insert({
      user_id: session.user.id, name,
      fields: Object.keys(byField),
      where_expr: mode === "query" ? queryInput : `[${mode}]`,
      obj_ids: byField, catalog_version: encodeSavedVersion(Object.keys(byField)), n_results: kept,
    });
    if (error) { setSaveState("error"); window.alert("Save failed: " + error.message); return; }
    logUsage("save_query", { n: kept });
    setSaveState("saved"); setTimeout(() => setSaveState("idle"), 2500);
    window.alert(`Saved "${name}" — ${kept.toLocaleString()} sources (v${encodeSavedVersion(Object.keys(byField))})${all.length > SAVE_CAP ? ` (capped from ${all.length.toLocaleString()})` : ""}. Open it under “My Queries”.`);
  }

  // Hand the current query's matched objects to the color map (via localStorage — must
  // survive a NEW TAB, so not sessionStorage). The map reads "mapQueue", picks the field
  // with the most queued objects, filters its Kron-ellipse overlay to just those ids, and
  // auto-fits to their bounding box. Capped so a huge query can't blow the storage quota.
  const MAP_HANDOFF_CAP = 50000;
  function viewOnMap() {
    logUsage("handoff", { to: "map" });
    const objects = queryAllRef.current.slice(0, MAP_HANDOFF_CAP)
      .map(m => ({
        field: m.fc.field, id: m.id,
        ra: typeof m.r.ra === "number" ? m.r.ra : null,
        dec: typeof m.r.dec === "number" ? m.r.dec : null,
      }))
      // Only objects on a field that actually has a fitsgl map are useful on /data/map.
      .filter(o => FITSGL_BASE[o.field]);
    if (!objects.length) return;
    try {
      localStorage.setItem("mapQueue", JSON.stringify({ label: queryInput, ts: Date.now(), objects }));
    } catch { /* quota — open the map anyway (it'll just show all sources) */ }
    window.open(`${BASE_PATH}${sidePath("/data/map")}?queued=1`, "_blank");
  }

  // How many matched objects land on a fitsgl-mapped field (what "view on map" can show).
  const mappableCount = queryAllRef.current.reduce((n, m) => n + (FITSGL_BASE[m.fc.field] ? 1 : 0), 0);

  // Download a DS9 region file for the matched objects: a 0.5" green circle per source
  // in fk5 (ra,dec), width 2, labelled with the object ID.
  function downloadRegion() {
    logUsage("download", { kind: "ds9" });
    const lines = [
      "# Region file format: DS9 version 4.1",
      'global color=green dashlist=8 3 width=2 font="helvetica 10 normal roman" select=1 highlite=1 dash=0 fixed=0 edit=1 move=1 delete=1 include=1 source=1',
      "fk5",
    ];
    let n = 0;
    for (const m of queryAllRef.current) {
      const ra = m.r.ra, dec = m.r.dec;
      if (typeof ra === "number" && typeof dec === "number") {
        lines.push(`circle(${ra},${dec},0.5") # text={${m.fc.field} ${m.id}}`);
        n++;
      }
    }
    if (!n) return;
    downloadText(lines.join("\n") + "\n", `unicorn_regions_${n}.reg`);
  }

  // Build one displayed table row from a full-match entry — same shape the query loop produces.
  function displayRow(m: MatchEntry, cols: string[]): QueryRow {
    return {
      fc: m.fc, id: m.id,
      za: (typeof m.r.za === "number" ? m.r.za : null),
      m444: (typeof m.r.m444 === "number" ? m.r.m444 : null),
      zspec: (typeof m.r.zspec === "number" ? m.r.zspec : null),
      selected: (typeof m.r.selected === "number" ? m.r.selected : null),
      cz: m.cz,
      extra: cols.map(c => colGetter(c)(m.r)),
      idname: IS_ROMAN ? romanIdName(m.id, m.r.tile, m.r.idname) : null,
    };
  }

  // Toggle sort on a header click and rebuild the displayed rows from the FULL match set:
  // sort queryAllRef (all matches, not just the visible 500) → take the top CAP. A third
  // click on the active column clears the sort back to match order.
  function onSortClick(col: string) {
    if (UNSORTABLE_COLS.has(col)) return;
    let next: SortState;
    if (sort.col !== col) next = { col, dir: "asc" };
    else if (sort.dir === "asc") next = { col, dir: "desc" };
    else next = { col: null, dir: "asc" };   // third click → clear
    setSort(next);
    const all = queryAllRef.current;
    const ordered = next.col ? sortMatches(all, next.col, next.dir) : all;
    setQueryRows(ordered.slice(0, TABLE_CAP).map(m => displayRow(m, queryCols)));
  }

  async function viewQueryRow(fc: typeof SEARCH_FIELDS[0], id: number) {
    const key = `${fc.field}:${id}`;
    if (queryCardId === key) { setQueryCard(null); setQueryCardId(null); queryCardReqRef.current = null; return; }  // toggle off
    setQueryCard(null); setQueryCardId(key); queryCardReqRef.current = key;   // loading slot under the row
    logUsage("card", { field: fc.field, id });
    const { zg } = await loadField(fc);
    const src = await fetchObject(fc, id, zg);
    if (src && queryCardReqRef.current === key) {   // ignore a stale fetch if the user has since clicked elsewhere
      setQueryCard(src);
      requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    }
  }

  // Build a SourceResult from an index row alone (no per-object fetch) so the FULL
  // matched set is downloadable. Covers every scalar column; m277/m444 carry a flux
  // recovered from the index mag so the existing getters work unchanged. Per-filter
  // flux GROUPS (kron/aper/fwhm) need real detail — see resolveQueryRows(needDetail).
  function idxToSource(m: { fc: typeof SEARCH_FIELDS[0]; id: number; r: IdxRow; cz: SpeczRec | null }): SourceResult {
    const r = m.r;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const s = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const fluxOfMag = (mag: unknown) => (typeof mag === "number" && Number.isFinite(mag) ? Math.pow(10, (31.4 - mag) / 2.5) : undefined);
    return {
      field: m.fc.field,   // canonical site name (the index/card store "PRIMERUDS"; the site uses "PRIMER-UDS")
      row: {
        ID: m.id, RA: n(r.ra), DEC: n(r.dec), X: n(r.x), Y: n(r.y), TILE: s(r.tile), IDNAME: s(r.idname),
        FLUX_F277W: fluxOfMag(r.m277), FLUX_F444W: fluxOfMag(r.m444),
        RH_F277W: n(r.rh_277), RH_F444W: n(r.rh_444), DEPTHTIER: n(r.depthtier),
        KRON_RADIUS: n(r.kron_radius), A_IMAGE: n(r.a_image), B_IMAGE: n(r.b_image), DETECTCAT: s(r.detectcat),
        SEP_ARCSEC: n(r[SEP_COL]),
      },
      pz: { ZA: n(r.za), ZL68: n(r.zl68), ZU68: n(r.zu68), Z_LOWZ: n(r.z_lowz), CHIA: n(r.chia) },
      modelFluxes: {}, zgrid: [], pzArr: [],
      mabs: n(r.mabs), m1500: n(r.m1500), m1300: n(r.m1300), beta: n(r.beta),
      selected: n(r.selected) ?? null, sample: n(r.sample) ?? null, zspec: n(r.zspec),
      czspec: n(r.czspec), czqual: n(r.czqual),
    };
  }

  // Resolve the FULL matched set for download. Without a per-filter flux group, build
  // straight from the retained index rows (instant, any size). With a flux group,
  // fetch per-object detail for the whole set (slower) to get the real per-filter fluxes.
  async function resolveQueryRows(needDetail: boolean): Promise<SourceResult[]> {
    const all = queryAllRef.current;
    if (!needDetail) return all.map(idxToSource);
    const out: SourceResult[] = [];
    const CH = 24;
    for (let i = 0; i < all.length; i += CH) {
      const chunk = all.slice(i, i + CH);
      const res = await Promise.all(chunk.map(m => loadField(m.fc).then(({ zg }) => fetchObject(m.fc, m.id, zg))));
      res.forEach((s, j) => {
        if (!s) return;
        const sep = chunk[j].r[SEP_COL];
        if (typeof sep === "number") s.row = { ...s.row, SEP_ARCSEC: sep };   // keep the cone/upload separation
        out.push(s);
      });
    }
    return out;
  }

  // Assemble one index row (the shape MatchEntry.r / the query loop's `r`) from a
  // loaded field index at position `i`, plus this object's campfire spec-z. Same
  // columns the query loop fills — shared by query mode and the upload → table path.
  // (Per-filter flux_<f>/fluxerr_<f> are attached separately, only when a query needs them.)
  function indexRowAt(idx: Awaited<ReturnType<typeof loadField>>["idx"], i: number, cz: SpeczRec | null): IdxRow {
    return {
      field: idx.field, za: idx.za[i], ra: idx.ra[i], dec: idx.dec[i],
      m277: idx.m277?.[i] ?? null, m444: idx.m444?.[i] ?? null,
      m1500: idx.m1500?.[i] ?? null, m1300: idx.m1300?.[i] ?? null, mabs: idx.mabs?.[i] ?? null, beta: idx.beta?.[i] ?? null,
      zl68: idx.zl68?.[i] ?? null, zu68: idx.zu68?.[i] ?? null, z_lowz: idx.z_lowz?.[i] ?? null,
      chia: idx.chia?.[i] ?? null, chia_lowz: idx.chia_lowz?.[i] ?? null,
      zspec: idx.zspec?.[i] ?? null,
      czspec: cz?.z ?? null, czqual: cz?.q ?? null,
      rh_277: idx.rh_277?.[i] ?? null, rh_444: idx.rh_444?.[i] ?? null,
      kron_radius: idx.kron_radius?.[i] ?? null, a_image: idx.a_image?.[i] ?? null, b_image: idx.b_image?.[i] ?? null,
      x: idx.x?.[i] ?? null, y: idx.y?.[i] ?? null, depthtier: idx.depthtier?.[i] ?? null,
      detectcat: idx.detectcat?.[i] ?? null, tile: idx.tile?.[i] ?? null,
      idname: idx.idname?.[i] ?? null, cell: idx.cell?.[i] ?? null,
      selected: idx.selected?.[i] ?? null, inspected: idx.inspected?.[i] ?? null,
      sample: idx.sample?.[i] ?? null,
      detflag: idx.detflag?.[i] ?? null, pixflag: idx.pixflag?.[i] ?? null, zflag: idx.zflag?.[i] ?? null,
      zsubbits: idx.zsubBits?.[i] ?? null, spikeflag: idx.spikeflag?.[i] ?? null,
    };
  }
  // Build a displayed table row from an index row `r`, evaluating the dynamic columns
  // via their getters. Same fixed fields the query loop / displayRow produce.
  function toQueryRow(fc: typeof SEARCH_FIELDS[0], id: number, r: IdxRow, cz: SpeczRec | null, getters: ((r: IdxRow) => number | string | null)[]): QueryRow {
    return {
      fc, id,
      za: (typeof r.za === "number" ? r.za : null),
      m444: (typeof r.m444 === "number" ? r.m444 : null),
      zspec: (typeof r.zspec === "number" ? r.zspec : null),
      selected: (typeof r.selected === "number" ? r.selected : null),
      cz, extra: getters.map(g => g(r)),
      idname: IS_ROMAN ? romanIdName(id, r.tile, r.idname) : null,
    };
  }

  // Single funnel every result-producing mode uses to publish its matched set: applies the
  // de-dup toggle, retains the raw set for re-toggling, (re)builds the ≤500-row table, and sets
  // count / status / summary. `summary(shown)` returns the header text for the effective count.
  // `rawTotal` is the true match count when it can exceed the retained set (query mode caps the
  // retained `all` at 100k for download); the header shows it when dedup is OFF. With dedup ON we
  // After a query commits, warm the stamp cache for the first handful of results in the background
  // (fitsgl tiles → Worker /stamp — the same path a card/inspector will use), so opening those is
  // instant. Best-effort: a short delay lets the table paint first, then a few warmers run in parallel.
  function precacheResults(items: MatchEntry[]) {
    const list = items.slice(0, 12).filter(m => typeof m.r.ra === "number" && typeof m.r.dec === "number");
    let i = 0;
    const warm = async () => {
      while (i < list.length) {
        const m = list[i++];
        await precacheStamp(m.fc.field, m.r.ra as number, m.r.dec as number, CARD_STAMP_BANDS);
      }
    };
    setTimeout(() => { for (let k = 0; k < 3; k++) warm(); }, 300);
  }

  // can only collapse what we retained, so the shown count is the deduped retained length.
  function commitMatches(
    all: MatchEntry[],
    cols: string[],
    getters: ((r: IdxRow) => number | string | null)[],
    summary: (shown: number) => string,
    rawTotal?: number,
  ): void {
    queryRawRef.current = all;
    lastColsRef.current = cols;
    lastGettersRef.current = getters;
    lastSummaryRef.current = summary;
    lastRawTotalRef.current = rawTotal;
    const eff = dedupeRef.current ? dedupeByPosition(all, DEDUP_RADIUS_ARCSEC) : all;
    queryAllRef.current = eff;
    const shown = dedupeRef.current ? eff.length : (rawTotal ?? all.length);
    setSort({ col: null, dir: "asc" });
    setResults([]); setQueryCard(null); setQueryCardId(null); queryCardReqRef.current = null;
    setQueryRows(eff.slice(0, TABLE_CAP).map(m => toQueryRow(m.fc, m.id, m.r, m.cz, getters)));
    setQueryCols(cols);
    setQueryTotal(shown);
    setStatus(shown === 0 ? "notfound" : "table");
    setMatchSummary(summary(shown));
    precacheResults(eff);
  }

  // Re-derive the published set when the de-dup toggle flips — no re-query; reuse the raw set
  // and the last commit's cols / getters / summary.
  useEffect(() => {
    if (!queryRawRef.current.length) return;
    const eff = dedupe ? dedupeByPosition(queryRawRef.current, DEDUP_RADIUS_ARCSEC) : queryRawRef.current;
    queryAllRef.current = eff;
    const shown = dedupe ? eff.length : (lastRawTotalRef.current ?? queryRawRef.current.length);
    setQueryRows(eff.slice(0, TABLE_CAP).map(m => toQueryRow(m.fc, m.id, m.r, m.cz, lastGettersRef.current)));
    setQueryCols(lastColsRef.current);
    setQueryTotal(shown);
    setMatchSummary(lastSummaryRef.current(shown));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dedupe]);

  // Fetches the per-field search index (once, cached) from Corral, matches the
  // query, then pulls per-object detail JSON for each hit to build a SourceResult.
  // Per-field progress helpers (drive the progress bar). tickField advances one field.
  function beginProgress(total: number) { setSearchProgress({ done: 0, total, label: "" }); }
  function tickField(label: string) {
    setSearchProgress(p => (p ? { done: Math.min(p.done + 1, p.total), total: p.total, label } : p));
  }
  // loadField wrapper that advances the progress bar as each field's index resolves.
  const loadFieldTracked = async (fc: typeof SEARCH_FIELDS[0]) => {
    const r = await loadField(fc);
    tickField(fc.field);
    return r;
  };

  async function doSearch() {
    logUsage("search", { mode, field: searchField });   // per-user activity (admin dashboard)
    setStatus("searching");
    setSearchProgress(null);
    setResultView("table");   // a new search starts on the table; plot re-derives from queryAllRef
    setResults([]);
    setMatchSummary("");
    // Persist exactly what was searched so returning to this tab (e.g. after opening the map)
    // restores it and re-runs — otherwise an UPLOADED list is lost and must be re-uploaded.
    try {
      sessionStorage.setItem("unicorn_searchState", JSON.stringify({
        mode, idInput, nameInput, coordInput, radiusInput, shapeInput, boxWInput, boxHInput, radiusUnit, boxWUnit, boxHUnit, uploadText, queryInput, viewColsInput, searchFieldByMode,
      }));
    } catch { /* quota — non-fatal */ }

    // Upload "plot as-is": no cross-match, no index load — parse the coords and hand them to the
    // chosen field's map (new tab), where MapViewer draws them as bright diamonds over the
    // instrument footprints. ID-only files can't be plotted this way (no coordinates).
    if (mode === "upload" && uploadRaw) {
      const coords = parseUploadCoords(uploadText);
      if (!coords.length) {
        setStatus("notfound");
        setMatchSummary("No RA/Dec found — need RA/Dec columns or 'RA Dec' lines (ID-only lists can't be plotted as-is).");
        return;
      }
      if (!uploadRawField) {
        setStatus("notfound");
        setMatchSummary("Pick a field to plot the coordinates on.");
        return;
      }
      try {
        localStorage.setItem("mapRawMarkers", JSON.stringify({ field: uploadRawField, ts: Date.now(), coords }));
      } catch { /* quota — non-fatal */ }
      logUsage("upload_raw", { field: uploadRawField, n: coords.length });
      window.open(`${BASE_PATH}${sidePath("/data/map")}?field=${encodeURIComponent(uploadRawField)}&raw=1`, "_blank");
      setStatus("idle");
      setMatchSummary(`Plotting ${coords.length} coordinate${coords.length === 1 ? "" : "s"} on the ${uploadRawField} map (new tab) ↗`);
      return;
    }

    const avail = SEARCH_FIELDS.filter(f => f.available);
    // Query mode has no field selector: it always spans every field on this side (narrow with
    // `field = …` in the query itself). Other modes honor their visible field dropdown.
    const fields = (mode === "query" || searchField === "all") ? avail : avail.filter(f => f.field === searchField);
    // Re-apply LIVE inspection decisions to any already-loaded indices so a fresh Search picks up
    // classifications made since load — including in a separate inspector TAB, whose cache-clear
    // never reached this tab. Cheap (Supabase read + array pass); no index re-download.
    await refreshInspections(fields);

    // Every result-producing mode funnels its matched (field, index-position) pairs through
    // this so ID / Name / RA-Dec / Upload all render the SAME sortable, clickable table
    // (map↗, inspect, download, click-a-row bio plot). speczByfield loaded on demand.
    const showMatchTable = async (
      matches: { fc: typeof SEARCH_FIELDS[0]; idx: Awaited<ReturnType<typeof loadField>>["idx"]; i: number }[],
      label: (total: number) => string,
    ) => {
      const CAP = TABLE_CAP;
      const speczByField = new Map<string, Awaited<ReturnType<typeof loadSpecz>>>();
      const rows: QueryRow[] = [];
      const all: MatchEntry[] = [];
      let total = 0;
      for (const m of matches) {
        if (!speczByField.has(m.fc.field)) speczByField.set(m.fc.field, await loadSpecz(m.fc));
        const id = m.idx.id[m.i];
        const cz = speczByField.get(m.fc.field)?.[String(id)] ?? null;
        const r = indexRowAt(m.idx, m.i, cz);
        total++;
        if (rows.length < CAP) rows.push(toQueryRow(m.fc, id, r, cz, []));
        all.push({ fc: m.fc, id, r, cz });
      }
      commitMatches(all, [], [], (n) => label(n) + (n > CAP ? ` — showing first ${CAP}` : "") + ".");
    };
    if (fields.length === 0) {
      setStatus("notfound");
      setMatchSummary("No fields are connected yet.");
      return;
    }

    try {
      // Query mode: filter the index by a WHERE-style expression → results table
      if (mode === "query") {
        const rq = await resolveDistRefs(queryInput);   // dist(field id) → dist(ra, dec)
        if ("error" in rq) { setStatus("notfound"); setMatchSummary(rq.error); return; }
        const pred = makePredicate(rq.q);
        if ("error" in pred) { setStatus("notfound"); setMatchSummary(pred.error); return; }
        // Persist the query so the box comes back pre-filled next visit (user request).
        try { localStorage.setItem("unicorn_lastQuery", queryInput); } catch {}
        // Reflect the query in the URL so it's shareable (colleague opens the link → same
        // table auto-runs; see the ?q= init effect). Query-mode only — leave id/name/radec/
        // upload/queue URLs untouched. replaceState (not push) so it doesn't spam history.
        try {
          const sp = new URLSearchParams();
          sp.set("q", queryInput);
          if (viewColsInput.trim()) sp.set("cols", viewColsInput.trim());
          window.history.replaceState(null, "", `${window.location.pathname}?${sp.toString()}`);
        } catch {}
        // Columns to SHOW without filtering on them (e.g. flux/mag values a colleague
        // wants to eyeball). Same tokens as query fields; unioned into the table columns.
        const viewCols = viewColsInput.split(/[,\s]+/).map(s => s.trim().toLowerCase())
          .filter(Boolean).filter(c => isKnownField(c) && !TABLE_FIXED_COLS.has(c));
        const cols = [...new Set([...queriedColumns(queryInput), ...viewCols])];
        const need = [...new Set([...pred.need, ...neededIndexCols(viewCols.join(" "))])];  // flux cols to attach
        const needDb = DB_COLS.some(c => cols.includes(c));   // physical-properties sidecar (CEERS)
        const needIntPz = cols.filter(c => INT_PZ_SET.has(c));   // integrated-P(z) sidecar cols referenced
        const getters = cols.map(c => colGetter(c));   // value-extractors for the dynamic table cols
        const CAP = TABLE_CAP;        // rows rendered in the table
        const DL_CAP = 100000;        // rows retained for the full-list download
        const rows: QueryRow[] = [];
        const all: { fc: typeof SEARCH_FIELDS[0]; id: number; r: IdxRow; cz: SpeczRec | null }[] = [];
        let total = 0;
        // Fast path: if the query pins ONE field (e.g. `field = ceers`) as a pure-AND term,
        // only load THAT index instead of all 9 — avoids fetching the big COSMOS/EGS indices
        // for a single-field query. Skipped if the query has any `or` (then the field clause
        // may not be a global constraint), so correctness is never traded for speed.
        let qFields = fields;
        if (!/\bor\b/i.test(queryInput)) {
          const fm = queryInput.match(/\bfield\s*==?\s*["']?([A-Za-z0-9_-]+)["']?/i);
          if (fm) {
            const tok = fm[1].toLowerCase().replace(/[\s_-]/g, "");
            const only = fields.find(f =>
              f.field.toLowerCase().replace(/[\s_-]/g, "") === tok || f.prefix.toLowerCase() === tok);
            if (only) qFields = [only];
          }
        }
        beginProgress(qFields.length);
        for (const fc of qFields) {
          const { idx } = await loadFieldTracked(fc);
          // Only fetch the (larger) per-filter flux table when the query needs it.
          const fx = need.length ? await loadFilters(fc) : null;
          // campfire spec-z sidecar (small, cached) — so czspec/czqual are queryable and
          // each row carries its campfire match for the results table.
          const sz = await loadSpecz(fc);
          // dense-basis physical properties (parallel arrays aligned to index order), on demand.
          const db = needDb ? await loadDb(fc) : null;
          const ip = needIntPz.length ? await loadIntPz(fc) : null;   // integrated-P(z) sidecar, on demand
          for (let i = 0; i < idx.n; i++) {
            const cz = sz[String(idx.id[i])] ?? null;
            const r = indexRowAt(idx, i, cz);
            if (fx) for (const c of need) r[c] = fx[c]?.[i] ?? null;   // native flux/fluxerr for this query
            if (db) for (const c of DB_COLS) r[c] = db[c]?.[i] ?? null;  // mass/av/sfr...
            if (ip) for (const c of needIntPz) r[c] = ip[c]?.[i] ?? null;  // int_pz*/int_zgt*...
            if (pred.test(r)) {
              total++;
              const id = idx.id[i];
              if (rows.length < CAP) rows.push(toQueryRow(fc, id, r, cz, getters));
              if (all.length < DL_CAP) all.push({ fc, id, r, cz });
            }
          }
        }
        commitMatches(all, cols, getters, (n) => n === 0
          ? "No sources match that query."
          : `${n.toLocaleString()} source${n === 1 ? "" : "s"} match${n > CAP ? ` — showing first ${CAP}` : ""}.`, total);
        return;
      }

      // Name mode: match the typed text against the curated famous-object labels — a tiny JSON, so
      // the search itself is instant. Render results STRAIGHT from that names DB (make_labels.py
      // enriches each with za/m444/zspec/selected), so no multi-MB field index is downloaded. Only
      // an un-enriched entry (e.g. a name just added by a user) falls back to loading its field.
      if (mode === "name") {
        const q = nameInput.trim().toLowerCase();
        if (!q) { setStatus("notfound"); setMatchSummary("Type a name, e.g. Maisie or GN-z11."); return; }
        const labels = await loadLabels({ resolveAll: true });   // incl. names made on another release
        const hits = labels.filter(l =>
          l.name.toLowerCase().includes(q) || (l.aka ?? []).some(a => a.toLowerCase().includes(q)));
        const entries: MatchEntry[] = [];
        const speczByField = new Map<string, Awaited<ReturnType<typeof loadSpecz>>>();
        // Always resolve each named hit against the FULL field index — the enriched label carries
        // only za/m444/zspec/selected, so a label-only row has no RA/Dec (or other columns), which
        // left name-search results with blank RA/Dec: broke the CSV download, the "inspect these"
        // handoff, and the position-based "remove duplicates". Name hits are few → cheap to load.
        for (const l of hits) {
          const fc = avail.find(f => f.field === l.field);
          if (!fc) continue;
          const { idx } = await loadField(fc);
          const i = idx.id.indexOf(l.id);
          if (i < 0) continue;   // id not in the current index (stale label) → skip
          if (!speczByField.has(fc.field)) speczByField.set(fc.field, await loadSpecz(fc));
          const cz = speczByField.get(fc.field)?.[String(l.id)] ?? null;
          entries.push({ fc, id: l.id, r: indexRowAt(idx, i, cz), cz });
        }
        if (entries.length === 0) { setStatus("notfound"); setMatchSummary(`No named object matches "${nameInput.trim()}".`); return; }
        commitMatches(entries, [], [], t => `${t.toLocaleString()} named match${t === 1 ? "" : "es"} for "${nameInput.trim()}"`);
        return;
      }

      const found: SourceResult[] = [];
      let requested = 1;

      if (mode === "id") {
        // Accept an optional field prefix, e.g. "ceers 1019", "CEERS-1019",
        // "primer-uds 55". A recognised field restricts the search to it; the trailing
        // number is the id. A bare "1019" searches the dropdown's field(s) as before.
        const raw = idInput.trim();
        // Roman IDNAME ("t04_129", "261p72x68y60_2" = <tile>_<n>): find it by tile + per-tile number.
        const nm = IS_ROMAN ? raw.match(/^([a-z0-9]+)_(\d+)$/i) : null;
        if (nm && !avail.some(f => f.prefix.toLowerCase() === nm[1].toLowerCase() || f.field.toLowerCase() === nm[1].toLowerCase())) {
          const want = raw.toLowerCase();
          const matches: { fc: typeof SEARCH_FIELDS[0]; idx: Awaited<ReturnType<typeof loadField>>["idx"]; i: number }[] = [];
          beginProgress(fields.length);
          for (const fc of fields) {
            const { idx } = await loadFieldTracked(fc);
            const tl = idx.tile ?? [];
            for (let i = 0; i < idx.id.length; i++)
              if (romanIdName(idx.id[i], tl[i], idx.idname?.[i])?.toLowerCase() === want) matches.push({ fc, idx, i });
          }
          if (matches.length === 0) { setStatus("notfound"); setMatchSummary(`No source named ${raw}.`); return; }
          await showMatchTable(matches, t => `${t.toLocaleString()} match${t === 1 ? "" : "es"} for ${raw}`);
          return;
        }
        let idFields = fields;
        let idStr = raw;
        const pm = raw.match(/^(.+?)[\s_-]+(\d+)$/);
        if (pm) {
          idStr = pm[2];
          const tok = pm[1].toLowerCase().replace(/[\s_-]/g, "");
          const fc = avail.find(f =>
            f.prefix.toLowerCase() === tok || f.field.toLowerCase().replace(/[\s_-]/g, "") === tok);
          if (fc) idFields = [fc];
          else {
            // Not a field name → don't silently look up the trailing number (2026-12-09: "za > 6"
            // typed into the ID box returned object 6). Query-like text → point at the Query tab.
            setStatus("notfound");
            setMatchSummary(/[<>=!]|\b(and|or|not)\b/i.test(raw)
              ? `"${raw}" looks like a query — use the Query tab. The ID tab takes an object ID, e.g. "${avail[0]?.field ?? "CEERS"} 1019".`
              : `Unknown field "${pm[1]}". Enter an object ID, optionally with a field name, e.g. "${avail[0]?.field ?? "CEERS"} 1019".`);
            return;
          }
        } else if (!/^\d+$/.test(raw)) {
          setStatus("notfound");
          setMatchSummary(/[<>=!]/.test(raw)
            ? `"${raw}" looks like a query — use the Query tab.`
            : `Enter an object ID — optionally field-prefixed, e.g. "${avail[0]?.field ?? "CEERS"} 1019".`);
          return;
        }
        const id = parseInt(idStr, 10);
        if (!Number.isFinite(id)) {
          setStatus("notfound");
          setMatchSummary("Enter an object ID — optionally field-prefixed, e.g. \"CEERS 1019\".");
          return;
        }
        const matches: { fc: typeof SEARCH_FIELDS[0]; idx: Awaited<ReturnType<typeof loadField>>["idx"]; i: number }[] = [];
        beginProgress(idFields.length);
        for (const fc of idFields) {
          const { idx } = await loadFieldTracked(fc);
          const i = idx.id.indexOf(id);
          if (i >= 0) matches.push({ fc, idx, i });
        }
        if (matches.length === 0) {
          setStatus("notfound");
          setMatchSummary(`No source with ID ${id}${idFields.length === 1 ? ` in ${idFields[0].field}` : ""}.`);
          return;
        }
        await showMatchTable(matches, t => `${t.toLocaleString()} match${t === 1 ? "" : "es"} for ID ${id}`);
        return;
      } else if (mode === "radec") {
        // Cone or box search → the SAME sortable results table Query/Upload use (map↗, inspect,
        // downloads, click-a-row bio plot), rows ordered by separation (closest first).
        // One box: "RA, Dec" (comma or whitespace separated), decimal degrees.
        // Sizes take arcsec / arcmin / deg (converted to arcsec). Circle = exact great-circle
        // distance. Box = width (along RA) × height (along Dec), centered on the position, as a
        // rectangle in the gnomonic tangent plane (like an image cutout) — correct at any size.
        const nums = coordInput.trim().split(/[\s,]+/).map(s => parseFloat(s)).filter(n => Number.isFinite(n));
        const ra = nums[0], dec = nums[1];
        const isBox = shapeInput === "box";
        const radius = toArcsec(Math.abs(parseFloat(radiusInput)) || 0.2, radiusUnit);   // arcsec
        const boxW = toArcsec(Math.abs(parseFloat(boxWInput)) || 10, boxWUnit);          // arcsec
        const boxH = toArcsec(Math.abs(parseFloat(boxHInput)) || 10, boxHUnit);          // arcsec
        const inBox = (ra2: number, dec2: number) => {
          const g = gnomonicArcsec(ra, dec, ra2, dec2);
          return !!g && Math.abs(g.xi) <= boxW / 2 && Math.abs(g.eta) <= boxH / 2;
        };
        const where = isBox
          ? `in a ${fmtAng(boxW, boxWUnit)} × ${fmtAng(boxH, boxHUnit)} box centered on`
          : `within ${fmtAng(radius, radiusUnit)} of`;
        if (nums.length < 2 || !Number.isFinite(ra) || !Number.isFinite(dec)) {
          setStatus("notfound");
          setMatchSummary("Enter coordinates as 'RA, Dec' in degrees — e.g. 150.102626, 2.249597.");
          return;
        }
        beginProgress(fields.length);
        const loaded = await Promise.all(fields.map(async fc => ({ fc, ...(await loadFieldTracked(fc)) })));
        const speczByField = new Map<string, Awaited<ReturnType<typeof loadSpecz>>>();
        for (const L of loaded) speczByField.set(L.fc.field, await loadSpecz(L.fc));
        const hits: { L: typeof loaded[0]; i: number; sep: number }[] = [];
        for (const L of loaded) {
          for (let i = 0; i < L.idx.n; i++) {
            if (isBox && !inBox(L.idx.ra[i], L.idx.dec[i])) continue;
            const sep = greatCircleArcsec(ra, dec, L.idx.ra[i], L.idx.dec[i]);
            if (isBox || sep <= radius) hits.push({ L, i, sep });
          }
        }
        hits.sort((a, b) => a.sep - b.sep);
        if (hits.length === 0) {
          setStatus("notfound");
          setMatchSummary(`No sources ${where} ${ra.toFixed(5)}, ${dec.toFixed(5)}.`);
          return;
        }
        const CAP = TABLE_CAP;
        const rows: QueryRow[] = [];
        const all: MatchEntry[] = [];
        let total = 0;
        const KEEP_CAP = 100000;   // rows retained for table/download (same cap as Query mode)
        for (const h of hits) {
          if (all.length >= KEEP_CAP) { total = hits.length; break; }
          const id = h.L.idx.id[h.i];
          const cz = speczByField.get(h.L.fc.field)?.[String(id)] ?? null;
          const r = indexRowAt(h.L.idx, h.i, cz);
          r[SEP_COL] = h.sep;
          total++;
          if (rows.length < CAP) rows.push(toQueryRow(h.L.fc, id, r, cz, []));
          all.push({ fc: h.L.fc, id, r, cz });
        }
        commitMatches(all, [SEP_COL], [colGetter(SEP_COL)], (n) => `${n.toLocaleString()} match${n === 1 ? "" : "es"} ${where} ${ra.toFixed(5)}, ${dec.toFixed(5)}${n > CAP ? ` — showing first ${CAP}` : ""}${total > all.length ? ` (closest ${all.length.toLocaleString()} kept for download)` : ""}.`, total);
        return;
      } else {
        // upload: one entry per line, either "ID" or "RA Dec". Resolve each entry to a
        // matched (field, index-position) pair, then render the SAME sortable results
        // table Query mode uses (map↗ links, sorting, click-a-row card, downloads,
        // "inspect these"). Upload order is preserved — the user can sort in the table.
        // Column names we recognise as RA / Dec / ID in a header row (normalized: lowercased,
        // stripped to a-z0-9 so "RA_deg", "RAJ2000", "obj_id" all match).
        const RA_NAMES  = new Set(["ra", "raj2000", "radeg", "ra2000", "alpha", "alphaj2000", "rightascension", "raj", "cra"]);
        const DEC_NAMES = new Set(["dec", "de", "decj2000", "decdeg", "dec2000", "delta", "deltaj2000", "declination", "cdec"]);
        const ID_NAMES  = new Set(["id", "objid", "objectid", "sourceid", "srcid", "number", "num", "index", "idx"]);
        const splitRow = (l: string) => l.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);

        // Smart header handling: if the first row is column NAMES (optionally with a leading
        // '#'), auto-map the RA/Dec/ID columns so a headered CSV/whitespace table "just works".
        // Otherwise fall back to the bare per-line "ID" or "RA Dec" format.
        const rawLines = uploadText.split("\n").map(l => l.trim()).filter(Boolean);
        let raCol = -1, decCol = -1, idCol = -1, headerConsumed = false;
        if (rawLines.length) {
          const head = splitRow(rawLines[0].replace(/^#+\s*/, ""));
          const isHeader = head.length > 0 && head.every(t => !Number.isFinite(parseFloat(t)));
          if (isHeader) {
            head.forEach((t, i) => {
              const k = t.toLowerCase().replace(/[^a-z0-9]/g, "");
              if (raCol < 0 && RA_NAMES.has(k)) raCol = i;
              else if (decCol < 0 && DEC_NAMES.has(k)) decCol = i;
              else if (idCol < 0 && ID_NAMES.has(k)) idCol = i;
            });
            headerConsumed = true;
          }
        }
        const dataLines = (headerConsumed ? rawLines.slice(1) : rawLines).filter(l => !l.startsWith("#"));
        requested = dataLines.length;

        beginProgress(fields.length);
        const loaded = await Promise.all(fields.map(async fc => ({ fc, ...(await loadFieldTracked(fc)) })));
        const speczByField = new Map<string, Awaited<ReturnType<typeof loadSpecz>>>();
        for (const L of loaded) speczByField.set(L.fc.field, await loadSpecz(L.fc));

        const CAP = TABLE_CAP;
        const rows: QueryRow[] = [];
        const all: MatchEntry[] = [];
        let total = 0;
        // Resolve one matched (field index L, position i) → a table row + full match entry.
        let anySep = false;
        const pushMatch = (L: typeof loaded[0], i: number, sep?: number) => {
          const id = L.idx.id[i];
          const cz = speczByField.get(L.fc.field)?.[String(id)] ?? null;
          const r = indexRowAt(L.idx, i, cz);
          if (sep !== undefined) { r[SEP_COL] = sep; anySep = true; }
          total++;
          if (rows.length < CAP) rows.push(toQueryRow(L.fc, id, r, cz, []));
          all.push({ fc: L.fc, id, r, cz });
        };
        const matchById = (id: number) => {
          if (!Number.isFinite(id)) return;
          for (const L of loaded) { const i = L.idx.id.indexOf(id); if (i >= 0) { pushMatch(L, i); return; } }
        };
        // One match per uploaded coordinate, within UPLOAD_MATCH_RADIUS. In the overlap regions
        // (PRIMER-COSMOS↔COSMOS, CEERS↔EGS) a coord matches BOTH catalogs; rather than "whichever
        // source is marginally closer" (which looked random to users), give deterministic precedence
        // to the preferred field (FIELD_PRIORITY: PRIMER-COSMOS>COSMOS, CEERS>EGS), nearest breaking
        // ties within the same rank. Non-overlapping fields have equal rank → still nearest-wins.
        const matchByRaDec = (ra: number, dec: number) => {
          if (!Number.isFinite(ra) || !Number.isFinite(dec)) return;
          let best: { L: typeof loaded[0]; i: number; sep: number } | null = null;
          for (const L of loaded) {
            for (let i = 0; i < L.idx.n; i++) {
              const sep = angSep(ra, dec, L.idx.ra[i], L.idx.dec[i]);
              if (sep > UPLOAD_MATCH_RADIUS) continue;
              if (!best) { best = { L, i, sep }; continue; }
              const dRank = fieldRank(L.fc.field) - fieldRank(best.L.fc.field);
              if (dRank > 0 || (dRank === 0 && sep < best.sep)) best = { L, i, sep };
            }
          }
          if (best) pushMatch(best.L, best.i, best.sep);
        };

        for (const line of dataLines) {
          const parts = splitRow(line);
          // Headered file: pick the mapped columns (RA/Dec preferred over ID when both exist).
          if (raCol >= 0 && decCol >= 0) { matchByRaDec(parseFloat(parts[raCol]), parseFloat(parts[decCol])); continue; }
          if (idCol >= 0) { matchById(parseInt(parts[idCol], 10)); continue; }
          // No header: bare "ID" (one token) or "RA Dec" (two).
          if (parts.length === 1) matchById(parseInt(parts[0], 10));
          else matchByRaDec(parseFloat(parts[0]), parseFloat(parts[1]));
        }

        if (total === 0) {
          setStatus("notfound");
          setMatchSummary(`No matches among ${requested} entries.`);
          return;
        }
        const sepCols = anySep ? [SEP_COL] : [];
        commitMatches(all, sepCols, sepCols.map(colGetter), (n) => `${n.toLocaleString()} match${n === 1 ? "" : "es"} from ${requested} entr${requested === 1 ? "y" : "ies"}${n > CAP ? ` — showing first ${CAP}` : ""}.`);
        return;
      }

      const matched = found.length;
      if (matched === 0) {
        setStatus("notfound");
        setMatchSummary(requested > 1 ? `No matches among ${requested} entries.` : "No source found for that query.");
        return;
      }
      setResults(found);
      if (matched === 1 && requested <= 1) {
        setStatus("found");
      } else {
        setStatus("multi");
        const frac = requested > 1 ? ` from ${requested} entries` : "";
        setMatchSummary(`${matched} match${matched === 1 ? "" : "es"}${frac}.`);
      }
    } catch {
      setStatus("notfound");
      setMatchSummary("Could not load the catalog index. Please try again.");
    }
  }

  function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => setUploadText(ev.target?.result as string ?? "");
    reader.readAsText(file);
  }

  return (
    <main className="m-main" style={{ padding: "3rem 2rem", maxWidth: "960px", margin: "0 auto" }}>

      {/* Data-release note (Steven's wording, 2026-12-03; both UNICORN and SPAM). */}
      <div role="note" style={{
        marginBottom: "1.5rem", padding: "0.7rem 1rem", borderRadius: "6px",
        borderLeft: "3px solid var(--accent)", background: "var(--accent-dim)",
        fontSize: "0.88rem", lineHeight: 1.55, color: "var(--text)",
      }}>
        <b>v1.0</b> available Dec 3rd, 2026. Includes improved astrometry in NIRCam images, and more
        accurate flux uncertainties. <b>v0.99</b> still available.
      </div>

      {/* Header */}
      <div style={{ marginBottom: "2.5rem" }}>
        <h1 className="page-title" style={{ fontSize: "2rem", color: "var(--text)", marginBottom: "6px" }}>
          {IS_SPAM ? "Query" : "Search"}
        </h1>
        <p style={{ color: "var(--text-muted)", fontSize: "0.95rem" }}>
          {IS_SPAM ? "Search the SPAM catalog" : "Search across all UNICORN fields"} by ID, position, uploaded source list, or a
          SQL-style query on redshift and magnitude. Each match shows photometry, photo-z,
          and a bio plot with the best-fit and low-z model spectra.
        </p>
        <p style={{ color: "var(--text-dim)", fontSize: "0.8rem", marginTop: "10px", lineHeight: 1.7 }}>
          <span style={{ color: "var(--amber)", fontWeight: 700 }}>Note on precision:</span> query values are rounded
          for fast in-browser search — per-filter queries use the native catalog flux to 4 significant figures
          (derived mag/S/N/color match the catalog to ≲10⁻³; colors use a 1σ upper limit where S/N&lt;1); redshifts,
          M_UV, β and sizes to 3–4 decimals. For full-precision, science-grade values use the FITS catalogs on the{" "}
          <a href={`${BASE_PATH}/data/catalogs`} style={{ color: "var(--accent2)" }}>Catalogs</a> page. See “Field Search Options”
          below for the per-quantity detail.
        </p>
      </div>

      {/* Search card */}
      <div className="card-bright m-pad" style={{ padding: "1.5rem", marginBottom: "2rem" }}>

        {/* Mode tabs + catalog release (applies to every search mode) */}
        <div style={{ display: "flex", alignItems: "center", gap: "4px", marginBottom: "1.5rem", flexWrap: "wrap" }}>
          {([
            { key: "id",     label: "By ID" },
            { key: "name",   label: "By Name" },
            { key: "radec",  label: "By RA/Dec" },
            { key: "upload", label: "Upload List" },
            { key: "query",  label: "Query" },
          ] as const).map(tab => (
            <button key={tab.key} onClick={() => setMode(tab.key)} style={{
              padding: "7px 18px",
              borderRadius: "4px",
              border: `1px solid ${mode === tab.key ? "var(--border-bright)" : "var(--border)"}`,
              background: mode === tab.key ? "rgba(176,124,198,0.12)" : "transparent",
              color: mode === tab.key ? "var(--accent)" : "var(--text-muted)",
              fontFamily: "'Space Mono', monospace",
              fontSize: "0.8rem",
              cursor: "pointer",
            }}>
              {tab.label}
            </button>
          ))}
          <span style={{ marginLeft: "auto" }}>{IS_ROMAN ? <RomanReleaseMenu /> : <VersionMenu />}</span>
        </div>

        {/* ID input */}
        {mode === "id" && (
          <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
            <FieldSelect value={searchField} onChange={setSearchField} includeAll={true} />
            <div style={{ flex: 1, minWidth: "200px" }}>
              <label style={{ display: "block", fontSize: "0.72rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.1em", marginBottom: "6px" }}>
                OBJECT ID
              </label>
              <input
                type="text"
                value={idInput}
                onChange={e => setIdInput(e.target.value)}
                onKeyDown={e => e.key === "Enter" && doSearch()}
                placeholder="e.g. 6613, or CEERS 1019"
                style={{
                  width: "100%", background: "var(--bg)", border: "1px solid var(--border-bright)",
                  borderRadius: "4px", padding: "9px 12px", color: "var(--text)",
                  fontSize: "0.95rem", fontFamily: "'Space Mono', monospace", outline: "none",
                }}
              />
            </div>
            <SearchButton onClick={doSearch} loading={status === "searching"} />
          </div>
        )}

        {/* Name input — famous named objects (Maisie's Galaxy, GN-z11, …) */}
        {mode === "name" && (
          <div>
            <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: "220px" }}>
                <label style={{ display: "block", fontSize: "0.72rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.1em", marginBottom: "6px" }}>
                  OBJECT NAME
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={e => setNameInput(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && doSearch()}
                  placeholder="e.g. Maisie, GN-z11, MoM-z14"
                  style={{
                    width: "100%", background: "var(--bg)", border: "1px solid var(--border-bright)",
                    borderRadius: "4px", padding: "9px 12px", color: "var(--text)",
                    fontSize: "0.95rem", fontFamily: "'Space Mono', monospace", outline: "none",
                  }}
                />
              </div>
              <SearchButton onClick={doSearch} loading={status === "searching"} />
            </div>
            <p style={{ marginTop: "10px", fontSize: "0.75rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>
              Searches a curated list of famous objects across the fields by nickname / alias.
            </p>
          </div>
        )}

        {/* RA/Dec input — row 1: field + position; row 2: shape + size(s) with units + search */}
        {mode === "radec" && (() => {
          const LBL: React.CSSProperties = { display: "block", fontSize: "0.72rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.1em", marginBottom: "6px" };
          const INP: React.CSSProperties = {
            flex: "1 1 auto", minWidth: 0, width: "100%", background: "var(--bg)", border: "1px solid var(--border-bright)",
            borderRadius: "4px", padding: "9px 12px", color: "var(--text)",
            fontSize: "0.95rem", fontFamily: "'Space Mono', monospace", outline: "none",
          };
          const sizes = shapeInput === "box"
            ? [
                { label: "Width (RA)",   val: boxWInput, set: setBoxWInput, ph: "10", unit: boxWUnit, setUnit: setBoxWUnit },
                { label: "Height (Dec)", val: boxHInput, set: setBoxHInput, ph: "10", unit: boxHUnit, setUnit: setBoxHUnit },
              ]
            : [{ label: "Radius", val: radiusInput, set: setRadiusInput, ph: "0.2", unit: radiusUnit, setUnit: setRadiusUnit }];
          return (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
              <FieldSelect value={searchField} onChange={setSearchField} includeAll={true} />
              <div style={{ flex: "3 1 240px", minWidth: 0 }}>
                <label style={LBL}>RA, DEC (DEG)</label>
                <input type="text" value={coordInput} onChange={e => setCoordInput(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && doSearch()} placeholder="e.g. 150.102626, 2.249597" style={INP} />
              </div>
            </div>
            <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
              <div style={{ flex: "0 0 auto" }}>
                <label style={LBL}>SHAPE</label>
                <div style={{ display: "inline-flex", border: "1px solid var(--border-bright)", borderRadius: "4px", overflow: "hidden" }}>
                  {(["circle", "box"] as const).map(sh => (
                    <button key={sh} type="button" onClick={() => setShapeInput(sh)} className="mono"
                      title={sh === "circle" ? "Cone search: all sources within a radius" : "Box search: all sources in a width × height box centered on the position, edges along RA/Dec"}
                      style={{ padding: "9px 12px", fontSize: "0.8rem", border: "none", cursor: "pointer",
                        background: shapeInput === sh ? "var(--accent-dim)" : "var(--bg)",
                        color: shapeInput === sh ? "var(--accent)" : "var(--text-dim)" }}>
                      {sh === "circle" ? "○ circle" : "□ box"}
                    </button>
                  ))}
                </div>
              </div>
              {sizes.map(field => (
                <div key={field.label} style={{ flex: "0 1 220px", minWidth: 0 }}>
                  <label style={LBL}>{field.label.toUpperCase()}</label>
                  <div style={{ display: "flex", gap: "4px" }}>
                    <input type="text" value={field.val} onChange={e => field.set(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && doSearch()} placeholder={field.ph} style={INP} />
                    <select value={field.unit} onChange={e => field.setUnit(e.target.value as AngUnit)}
                      aria-label={`${field.label} units`} className="mono"
                      style={{ flex: "0 0 auto", background: "var(--bg)", border: "1px solid var(--border-bright)",
                        borderRadius: "4px", padding: "0 6px", color: "var(--text)", fontSize: "0.8rem", cursor: "pointer" }}>
                      {ANG_UNITS.map(a => <option key={a.u} value={a.u}>{a.label}</option>)}
                    </select>
                  </div>
                </div>
              ))}
              <SearchButton onClick={doSearch} loading={status === "searching"} />
            </div>
          </div>
          );
        })()}

        {/* Upload list */}
        {mode === "upload" && (
          <div>
            <p style={{ fontSize: "0.83rem", color: "var(--text-muted)", marginBottom: "0.6rem" }}>
              Upload (or paste) a text/CSV file, one entry per line. A header row naming the columns
              (ra, dec, id) is auto-detected; otherwise 2 numbers = RA/Dec, 1 number = ID. Accepted formats:
            </p>
            <div style={{ display: "flex", gap: "1rem", marginBottom: "0.6rem", fontSize: "0.8rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>
              <span>• RA/Dec: <span style={{ color: "var(--text-muted)" }}>214.943 52.942</span></span>
              <span>• ID list: <span style={{ color: "var(--text-muted)" }}>6613</span></span>
            </div>
            <p style={{ fontSize: "0.74rem", color: "var(--text-dim)", marginBottom: "1rem", lineHeight: 1.6 }}>
              RA/Dec entries match the nearest source in the selected catalog release within <b>{UPLOAD_MATCH_RADIUS}&Prime;</b> (one match per
              coordinate; in the overlap regions <b>PRIMER-COSMOS</b> and <b>CEERS</b> take precedence over COSMOS / EGS).
              ID entries match across all fields — note IDs are <b>not unique between fields</b>, so a bare ID resolves to the
              first field that contains it — set the <b>Field</b> menu below (or use RA/Dec) to disambiguate.
            </p>

            {/* Optional field restriction: limits the cross-match to one catalog (default: all fields,
                with overlap precedence). The matcher already honors searchFieldByMode["upload"] via
                `fields`, so this just drives that. Hidden in plot-as-is mode (that uses its own field). */}
            {!uploadRaw && (
              <div style={{ marginBottom: "1rem" }}>
                <FieldSelect value={searchField} onChange={setSearchField} includeAll={true} />
                <p style={{ fontSize: "0.72rem", color: "var(--text-dim)", marginTop: "5px" }}>
                  Optional — restrict matching to a single catalog (default <b>All fields</b>). Pin to one field
                  to resolve overlap ambiguity or to make an ID list unambiguous.
                </p>
              </div>
            )}

            {/* Cross-match (default) vs. plot-as-is. As-is skips the UNICORN cross-match and drops
                the raw RA/Dec straight on a chosen field's map — for planning against footprints. */}
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: uploadRaw ? 10 : "1rem", fontSize: "0.82rem", color: "var(--text-muted)", cursor: "pointer" }}>
              <input type="checkbox" checked={uploadRaw} onChange={e => setUploadRaw(e.target.checked)}
                style={{ accentColor: "var(--accent)", width: 15, height: 15 }} />
              Plot coordinates as-is on the map <span style={{ color: "var(--text-dim)" }}>(skip cross-match — for MSA/footprint planning)</span>
            </label>
            {uploadRaw && (
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: "1rem", flexWrap: "wrap" }}>
                <span style={{ fontSize: "0.78rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>Plot on field:</span>
                <select value={uploadRawField} onChange={e => setUploadRawField(e.target.value)}
                  style={{ background: "var(--bg)", border: "1px solid var(--border-bright)", borderRadius: 4,
                    padding: "7px 10px", color: "var(--text)", fontSize: "0.82rem", fontFamily: "'Space Mono', monospace", cursor: "pointer" }}>
                  {groupCatalogs(SEARCH_FIELDS.filter(f => f.available && FITSGL_BASE[f.field]), f => f.prefix).map(g => (
                    <optgroup key={g.field} label={`${g.field} field`}>
                      {g.items.map(f => <option key={f.field} value={f.field}>{fieldOptionLabel(f.field, f.prefix)}</option>)}
                    </optgroup>
                  ))}
                </select>
              </div>
            )}

            <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
              <input ref={fileRef} type="file" accept=".txt,.csv,.cat" onChange={handleUpload} style={{ display: "none" }} />
              <button onClick={() => fileRef.current?.click()} style={{
                background: "var(--accent-dim)", color: "var(--accent)",
                border: "1px solid rgba(196,144,216,0.3)", borderRadius: "4px",
                padding: "9px 18px", fontFamily: "'Space Mono', monospace",
                fontSize: "0.8rem", cursor: "pointer",
              }}>
                Choose File
              </button>
              {uploadText && (
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace" }}>
                  {uploadText.trim().split("\n").length} entries loaded
                </span>
              )}
              {uploadRaw ? (
                <button onClick={doSearch} disabled={status === "searching" || !uploadText}
                  style={{
                    background: !uploadText ? "var(--bg-card2)" : "linear-gradient(135deg, var(--purple-mid), var(--lavender))",
                    color: !uploadText ? "var(--text-dim)" : "var(--text)", border: "none", borderRadius: 4,
                    padding: "9px 24px", fontFamily: "'Space Mono', monospace", fontSize: "0.85rem", fontWeight: 700,
                    cursor: !uploadText ? "not-allowed" : "pointer", whiteSpace: "nowrap",
                  }}>
                  ▸ Plot on map ↗
                </button>
              ) : (
                <SearchButton onClick={doSearch} loading={status === "searching"} />
              )}
            </div>
          </div>
        )}

        {/* Query */}
        {mode === "query" && (
          <div>
            <label style={{ display: "block", fontSize: "0.72rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.1em", marginBottom: "6px" }}>
              WHERE
            </label>
            <input
              type="text"
              value={queryInput}
              onChange={e => setQueryInput(e.target.value)}
              onKeyDown={e => e.key === "Enter" && doSearch()}
              placeholder={IS_ROMAN ? "za > 6 and m158 < 26" : "za > 9 and m444 < 28"}
              style={{
                width: "100%", background: "var(--bg)", border: "1px solid var(--border-bright)",
                borderRadius: "4px", padding: "10px 12px", color: "var(--text)",
                fontSize: "0.95rem", fontFamily: "'Space Mono', monospace", outline: "none",
              }}
            />
            {/* Extra columns to display in the results table (no filtering) — see the values in-browser without downloading. */}
            <label style={{ display: "block", fontSize: "0.72rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.1em", margin: "12px 0 6px" }}>
              ALSO SHOW COLUMNS <span style={{ color: "var(--text-dim)", letterSpacing: 0, textTransform: "none" }}>(optional — displayed in the table, not filtered)</span>
            </label>
            <input
              type="text"
              value={viewColsInput}
              onChange={e => setViewColsInput(e.target.value)}
              onKeyDown={e => e.key === "Enter" && doSearch()}
              placeholder="e.g. mag_f150w, flux_f277w, snr_f444w, f150w-f277w, beta"
              style={{
                width: "100%", background: "var(--bg)", border: "1px solid var(--border)",
                borderRadius: "4px", padding: "8px 12px", color: "var(--text)",
                fontSize: "0.85rem", fontFamily: "'Space Mono', monospace", outline: "none",
              }}
            />
            <div style={{ marginTop: "10px", fontSize: "0.75rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", lineHeight: 1.9 }}>
              <div style={{ marginBottom: "6px" }}>
                ops: <span style={{ color: "var(--text-muted)" }}>&gt; &lt; &gt;= &lt;= = != between…and</span> · combine with <span style={{ color: "var(--text-muted)" }}>and</span> / <span style={{ color: "var(--text-muted)" }}>or</span> · <span style={{ color: "var(--text-muted)" }}>= none</span> tests a missing value (e.g. <span style={{ color: "var(--text-muted)" }}>czspec = none</span>)
              </div>
              <div style={{ background: "rgba(176,124,198,0.07)", border: "1px solid var(--border)", borderRadius: "6px", padding: "7px 12px" }}>
              <button onClick={() => setDefsOpen(o => !o)} style={{ background: "none", border: "none", padding: "2px 0", color: "var(--accent2)", fontFamily: "'Space Mono', monospace", fontSize: "0.82rem", fontWeight: 700, cursor: "pointer", letterSpacing: "0.04em", display: "flex", alignItems: "center", gap: "8px", width: "100%", textAlign: "left" }}>
                <span style={{ fontSize: "1.05rem", lineHeight: 1 }}>{defsOpen ? "▾" : "▸"}</span> Field Search Options
              </button>
              {defsOpen && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "1px 16px", color: "var(--text-muted)", marginTop: "8px" }}>
                {([
                  ["za", "photometric redshift (best fit)"],
                  ["zl68 / zu68", "68% credible interval on za"],
                  ["z_lowz", "best z of the low-z (z<7) solution"],
                  ["chia", "χ² of the best fit"],
                  ["chia_lowz", "χ² of the low-z (z<7) solution — compare to chia for high-z confidence"],
                  ["int_pz0 … int_pz20", "integrated P(z) in unit-z bins: int_pzN = P(N−0.5 < z < N+0.5); int_pz0 = P(z<0.5)"],
                  ["int_pz9p5_12 / _12_15 / _15_20 / _20_35", "integrated P(z) in the labeled high-z range, e.g. int_pz15_20 = P(15<z<20)"],
                  ["int_zgt1 … int_zgt15", "integrated P(z > n), up to z=35 — e.g. int_zgt10 = P(z>10)"],
                  ["int_cen", "P(z) within ±0.15(1+za) of the best-fit za (peakiness / confidence)"],
                  ["int_zgtza_2", "integrated P(z > za−2) — probability at or above the best fit"],
                  IS_ROMAN ? ["m158 / mred", "AB mag (Kron): F158W / the red reference band — F184W, or F213W in a field without F184W (A3128). m184, m213, m062 … = that band (same as mag_f184w …)"] : ["m277 / m444", "AB mag, F277W / F444W (Kron)"],
                  ["mabs", "absolute UV magnitude M_UV (rest 1500 Å)"],
                  ["m1500 / m1300", "apparent AB mag at rest 1500 / 1300 Å"],
                  ["beta", "rest-UV continuum slope β"],
                  ["zspec", "spectroscopic redshift (>0 if known)"],
                  ["czspec", "campfire spec-z (has a campfire spectrum)"],
                  ["czqual", "campfire z quality 0–4 (4=Secure, 3=Probable)"],
                  ["mass", "log₁₀ stellar mass (Dense Basis: all fields except EGS/COSMOS); mass_16/mass_84 = 16/84th %ile"],
                  ["av", "dust attenuation A_V (mag); av_16/av_84 too"],
                  ["sfr10 / sfr100", "log SFR over 10/100 Myr (Dense Basis); each has _16/_84"],
                  ["rh_277 / rh_444", "half-light radius (pixels)"],
                  ["kron_radius", "Kron radius (pixels)"],
                  ["a_image / b_image", "major / minor axis (pixels)"],
                  ["ra / dec", "J2000, decimal degrees"],
                  ["x / y", "pixel position on the mosaic"],
                  ["depthtier", "imaging depth tier (integer)"],
                  ["selected / inspected / sample", "flags (0 or 1)"],
                  ["detflag / pixflag / zflag", "the three selection groups (1 = passes): detection, pixel, photo-z; selected = all three, depthtier ≠ −1, not removed by inspection"],
                  ["zfail_<crit>", `1 if that photo-z criterion fails; crit = ${ZSUB_CRITERIA.join(", ")}`],
                  ["nzfail", "number of photo-z criteria failed (0 ⇔ zflag = 1)"],
                  ["spikeflag", "diffraction-spike flag, summed bits: 1 strong streak, 2 collinear chain (1 and 2 already fail pixflag), 4 weak streak (not used by selected), 8 Roman ray segment (always with 1); 0 = clean, so spikeflag = 0 drops every flagged source"],
                  ["sel_no_<crit>", "1 if the source would be selected with that one criterion dropped, e.g. sel_no_dchi2 = 1 and selected = 0"],
                  ["field", "field name, e.g. CEERS"],
                  ["detectcat", "detection catalog: cold / hot"],
                  ["tile", "mosaic tile (COSMOS, EGS), e.g. A1 / NE"],
                  ["flux_<filt>", "native flux (nJy); queryable bands only (list below). No coverage = missing (flux_<filt> = none)"],
                  ["fluxerr_<filt>", "native 1σ flux error (nJy); no-coverage sentinel (1e12) reads as missing"],
                  ["mag_<filt>", "AB mag = 31.4 − 2.5·log(flux), e.g. mag_f277w"],
                  ["snr_<filt>", "S/N = flux / fluxerr, e.g. snr_f444w"],
                  ["dist(ra, dec)", "angular distance in arcsec from a position: decimal degrees or hh:mm:ss ±dd:mm:ss, e.g. dist(189.4540, 62.2026) < 3"],
                  ["dist(field id)", "angular distance in arcsec from a catalog object, e.g. dist(goods-n 67798) < 2 (also goodsn:67798)"],
                  ["<filtA>-<filtB>", "color −2.5·log(fA/fB); 1σ limit if S/N<1"],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k}><span style={{ color: "var(--accent)" }}>{k}</span> — {v}</div>
                ))}
              </div>
              )}
              {defsOpen && (
                <div style={{ marginTop: "8px", color: "var(--text-dim)", fontSize: "0.72rem", lineHeight: 1.7 }}>
                  Per-filter names use the filter&apos;s lowercase label. Queryable bands are the broadband set
                  only — ACS f435w/f606w/f814w and NIRCam f090w/f115w/f150w/f200w/f277w/f356w/f444w. Medium
                  bands and other filters (f410m, f335m, …) appear on an object&apos;s card but are NOT queryable.
                  A field that lacks a band returns no match for it. (The per-filter flux table loads on demand
                  the first time you run a filter/color query.)
                </div>
              )}
              {defsOpen && (
                <div style={{ marginTop: "8px", padding: "7px 10px", background: "rgba(196,144,216,0.06)", border: "1px solid var(--border)", borderRadius: "6px", color: "var(--text-dim)", fontSize: "0.72rem", lineHeight: 1.7 }}>
                  <span style={{ color: "var(--accent)", fontWeight: 700 }}>Colors &amp; upper limits.</span>{" "}
                  A color <span className="mono">fA-fB</span> is <span className="mono">−2.5·log₁₀(fluxA / fluxB)</span>,
                  computed from the native catalog fluxes. When a band has <span className="mono">S/N &lt; 1</span> (a
                  non-detection / dropout), its flux is replaced by the <b>1σ upper limit</b> (= that band&apos;s
                  <span className="mono"> FLUXERR</span>) before the color is formed — so e.g. a source undetected in
                  F444W gives a proper limiting color rather than a noise-driven value. For detected bands the color
                  equals the magnitude difference <span className="mono">magA − magB</span>. S/N is
                  <span className="mono"> flux/fluxerr</span> on the same native fluxes.
                </div>
              )}
              {defsOpen && (
                <div style={{ marginTop: "8px", padding: "7px 10px", background: "rgba(240,192,112,0.06)", border: "1px solid rgba(240,192,112,0.22)", borderRadius: "6px", color: "var(--text-dim)", fontSize: "0.72rem", lineHeight: 1.7 }}>
                  <span style={{ color: "var(--amber)", fontWeight: 700 }}>Precision:</span> per-filter queries use the
                  native catalog flux (bare <span className="mono">FLUX_&lt;f&gt;</span>/<span className="mono">FLUXERR</span>),
                  stored to 4 significant figures — derived mag/S/N/color match the catalog to ≲10⁻³. Because of the
                  rounding, prefer &gt;/&lt;/between over exact <span className="mono">=</span> on measured values. Bands with
                  no coverage (catalog FLUXERR = 1e12, FLUX = −0.0001) read as <i>missing</i>: they never pass a
                  flux/mag/S/N/color cut, and <span className="mono">flux_f150w = none</span> lists them. Numbers may be
                  written in scientific notation (1e12, 2.5e-3). Redshifts, M_UV,
                  β, sizes and positions are stored to 3–4 decimals. Colors use a 1σ upper limit for any band with
                  S/N&lt;1. For full-precision values use the FITS catalogs on the{" "}
                  <a href={`${BASE_PATH}/data/catalogs`} style={{ color: "var(--accent2)" }}>Catalogs</a> page.
                </div>
              )}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }}>
                {[
                  "za > 9",
                  "za between 8 and 12",
                  "m444 < 27 and za > 6",
                  "selected = 1 and za > 8",
                  "detectcat = cold and zspec > 0",
                  "czqual >= 3 and za > 5",
                  "czspec = none and za > 9",
                  "mass > 10 and za > 6",
                  "mag_f277w < 28 and snr_f277w > 5",
                  "dist(goods-n 67798) < 3",
                  "f150w-f277w < 0.5 and za > 6",
                  "sel_no_dchi2 = 1 and selected = 0",
                ].map(ex => (
                  <button key={ex} onClick={() => setQueryInput(ex)} style={{
                    background: "var(--accent-dim)", color: "var(--accent)",
                    border: "1px solid rgba(196,144,216,0.25)", borderRadius: "999px",
                    padding: "4px 12px", fontFamily: "'Space Mono', monospace",
                    fontSize: "0.72rem", cursor: "pointer",
                  }}>
                    {ex}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ marginTop: "1rem" }}>
              <SearchButton onClick={doSearch} loading={status === "searching"} />
            </div>
          </div>
        )}
      </div>

      {/* Results */}
      {status === "searching" && (
        <div style={{ padding: "3rem", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace", fontSize: "0.85rem" }}>
          <div style={{ textAlign: "center", marginBottom: "0.9rem" }}>
            {searchProgress
              ? `Loading fields… ${searchProgress.done}/${searchProgress.total}${searchProgress.label ? `  (${searchProgress.label})` : ""}`
              : "Searching…"}
          </div>
          {/* Determinate bar once we know the field count; before that a subtle indeterminate sweep. */}
          <div style={{ maxWidth: "420px", margin: "0 auto", height: "8px", borderRadius: "5px", background: "var(--bg)", border: "1px solid var(--border)", overflow: "hidden" }}>
            <div style={{
              height: "100%", borderRadius: "5px",
              background: "linear-gradient(90deg, var(--accent), var(--accent2))",
              width: searchProgress && searchProgress.total
                ? `${Math.round((searchProgress.done / searchProgress.total) * 100)}%`
                : "35%",
              transition: "width 220ms ease",
              animation: searchProgress ? undefined : "unicornIndet 1.1s ease-in-out infinite alternate",
            }} />
          </div>
          <style>{"@keyframes unicornIndet { from { margin-left: 0; width: 25%; } to { margin-left: 75%; width: 25%; } }"}</style>
        </div>
      )}

      {status === "notfound" && (
        <div className="card" style={{
          padding: "1.25rem", borderLeft: "3px solid var(--amber)",
          background: "rgba(240,192,112,0.05)", color: "var(--text-muted)", fontSize: "0.85rem",
        }}>
          <span className="mono" style={{ color: "var(--amber)", marginRight: "10px", fontSize: "0.75rem" }}>NO MATCH</span>
          {matchSummary}
        </div>
      )}

      {status === "found" && (
        <>
          <DownloadControls resolveRows={async () => results} count={results.length} />
          {results.map((src) => <ResultCard key={`${src.field}_${src.row["ID"]}`} src={src} />)}
        </>
      )}

      {status === "multi" && (
        <div>
          <div className="card" style={{ padding: "1rem 1.25rem", marginBottom: "1rem", borderLeft: "3px solid var(--green)", background: "rgba(126,207,176,0.05)" }}>
            <span className="mono" style={{ color: "var(--green)", fontSize: "0.75rem", marginRight: "10px" }}>RESULTS</span>
            <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>{matchSummary}</span>
          </div>
          <DownloadControls resolveRows={async () => results} count={results.length} />
          {results.map((src) => <ResultCard key={`${src.field}_${src.row["ID"]}`} src={src} />)}
        </div>
      )}

      {status === "table" && (
        <div>
          <div className="card" style={{ padding: "1rem 1.25rem", marginBottom: "1rem", borderLeft: "3px solid var(--green)", background: "rgba(126,207,176,0.05)", display: "flex", alignItems: "flex-start", gap: "14px", flexWrap: "wrap" }}>
            <span style={{ flex: "1 1 320px" }}>
              <span className="mono" style={{ color: "var(--green)", fontSize: "0.75rem", marginRight: "10px" }}>QUERY</span>
              <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
                {sort.col
                  ? `${queryTotal.toLocaleString()} source${queryTotal === 1 ? "" : "s"} match — sorted by ${sort.col} ${sort.dir === "asc" ? "▲" : "▼"}${queryTotal > queryRows.length ? ` — showing top ${queryRows.length}` : ""}. `
                  : `${matchSummary} `}
                Click a column header to sort; click a row to view its bio plot.
              </span>
            </span>
            <label className="mono" title={`Collapse the same object seen in overlapping fields (EGS↔CEERS, COSMOS↔PRIMER-COSMOS) — sky matches within ${DEDUP_RADIUS_ARCSEC}″ count once`}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.72rem", color: "var(--text-muted)", cursor: "pointer", whiteSpace: "nowrap" }}>
              <input type="checkbox" checked={dedupe} onChange={e => setDedupe(e.target.checked)} />
              remove duplicates ({DEDUP_RADIUS_ARCSEC}″)
            </label>
          </div>

          {/* Table ⇄ Plot view toggle — the Plot view scatters the FULL matched set. */}
          <div style={{ display: "flex", gap: "4px", marginBottom: "1rem" }}>
            {([
              { key: "table", label: "▤ Table" },
              { key: "plot",  label: "▦ Plot" },
            ] as const).map(v => (
              <button key={v.key} onClick={() => setResultView(v.key)} className="mono" style={{
                padding: "6px 16px", borderRadius: "4px",
                border: `1px solid ${resultView === v.key ? "var(--border-bright)" : "var(--border)"}`,
                background: resultView === v.key ? "rgba(196,144,216,0.14)" : "transparent",
                color: resultView === v.key ? "var(--accent)" : "var(--text-muted)",
                fontSize: "0.78rem", cursor: "pointer",
              }}>
                {v.label}
              </button>
            ))}
          </div>

          {resultView === "plot" ? (
            <ScatterPlot matches={queryAllRef.current} queryCols={queryCols} />
          ) : (
          <>
          <DownloadControls
            resolveRows={resolveQueryRows}
            count={queryTotal}
            note={queryTotal > queryRows.length ? `full list — all ${queryTotal.toLocaleString()} matches (table shows first ${queryRows.length})` : undefined}
          />

          <div style={{ margin: "-0.25rem 0 1rem" }}>
            <button onClick={downloadResultStamps} disabled={!!zipping} className="mono"
              title="Download a zip of result cards — ONE combined image per object (stamp montage + SED + P(z))"
              style={{ background: "var(--accent-dim)", color: "var(--accent)", border: "1px solid rgba(196,144,216,0.3)", borderRadius: "5px", padding: "7px 14px", fontSize: "0.75rem", cursor: zipping ? "wait" : "pointer" }}>
              {zipping ? `${zipping}…` : `↓ download result cards — 1 image / object (${queryTotal.toLocaleString()})`}
            </button>
            {/* Login-only handoffs (visual inspector, saved queries) — not on the public SPAM site. On the
                Roman side they open the Roman inspector / My Queries (sidePath). */}
            {!IS_SPAM && <>
            {role === "admin" && <button onClick={sendToInspector} className="mono"
              title="Open these matched objects in the visual inspector"
              style={{ marginLeft: "8px", background: "var(--accent-dim)", color: "var(--accent2)", border: "1px solid rgba(239,159,205,0.3)", borderRadius: "5px", padding: "7px 14px", fontSize: "0.75rem", cursor: "pointer" }}>
              ⇢ inspect these ({Math.min(queryTotal, INSPECT_HANDOFF_CAP).toLocaleString()})
            </button>}
            <button onClick={saveQuery} className="mono"
              title={session ? "Save this query to your private list for later personal inspection" : "Sign in (Access Data) to save queries"}
              style={{ marginLeft: "8px", background: "var(--accent-dim)", color: "var(--amber)", border: "1px solid rgba(240,192,112,0.3)", borderRadius: "5px", padding: "7px 14px", fontSize: "0.75rem", cursor: "pointer", opacity: session ? 1 : 0.6 }}>
              {saveState === "saving" ? "saving…" : saveState === "saved" ? "✓ saved" : "★ save query"}
            </button>
            </>}
            <button onClick={downloadRegion} className="mono"
              title="Download a DS9 region file (.reg) — 0.5″ fk5 circles for the full matched list"
              style={{ marginLeft: "8px", background: "var(--accent-dim)", color: "var(--green)", border: "1px solid rgba(126,207,176,0.3)", borderRadius: "5px", padding: "7px 14px", fontSize: "0.75rem", cursor: "pointer" }}>
              ⬡ region file (.reg) ({Math.min(queryTotal, 100000).toLocaleString()})
            </button>
            {/* Shareable link — the URL already carries ?q= (see doSearch). Query mode only. */}
            {mode === "query" && (
              <button
                onClick={() => {
                  navigator.clipboard.writeText(window.location.href).then(() => {
                    setLinkCopied(true);
                    setTimeout(() => setLinkCopied(false), 1500);
                  }).catch(() => {});
                }}
                className="mono"
                title="Copy a shareable link to this query — a colleague opens it to the same table"
                style={{ marginLeft: "8px", background: "var(--accent-dim)", color: "var(--text-muted)", border: "1px solid var(--border)", borderRadius: "5px", padding: "7px 14px", fontSize: "0.75rem", cursor: "pointer" }}>
                {linkCopied ? "✓ copied!" : "🔗 Copy link"}
              </button>
            )}
            {mappableCount > 0 && (
              <button onClick={viewOnMap} className="mono"
                title="Open the color map in a new tab showing ONLY these matched objects' Kron ellipses, auto-fit to them"
                style={{ marginLeft: "8px", background: "rgba(196,144,216,0.16)", color: "var(--accent)", border: "1px solid var(--border-bright)", borderRadius: "5px", padding: "7px 14px", fontSize: "0.75rem", cursor: "pointer", fontWeight: 700 }}>
                ▸ view {Math.min(mappableCount, MAP_HANDOFF_CAP).toLocaleString()} on map ↗
              </button>
            )}
          </div>

          <div className="card" style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "'Space Mono', monospace", fontSize: "0.8rem" }}>
              <thead>
                <tr style={{ background: "rgba(176,124,198,0.08)" }}>
                  {["ID", "field", "z_a", M_RED_HDR, "zspec", "campfire", ...queryCols, "selected", "", "map"].map((h, i) => {
                    const sortable = !UNSORTABLE_COLS.has(h);
                    const active = sort.col === h && sortable;
                    return (
                    <th key={i} onClick={sortable ? () => onSortClick(h) : undefined}
                      title={sortable ? "Sort by this column (sorts all matches)" : undefined}
                      style={{ textAlign: i === 0 ? "left" : "right", padding: "8px 14px",
                        color: active ? "var(--accent)" : "var(--text-dim)", fontWeight: 400, fontSize: "0.72rem",
                        letterSpacing: "0.06em", cursor: sortable ? "pointer" : "default",
                        userSelect: "none", whiteSpace: "nowrap" }}>
                      {h}{active ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                    </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {queryRows.map((r, i) => {
                  const open = queryCardId === `${r.fc.field}:${r.id}`;
                  return (
                  <Fragment key={i}>
                  <tr
                    onClick={() => viewQueryRow(r.fc, r.id)}
                    style={{ borderTop: "1px solid var(--border)", cursor: "pointer", background: open ? "rgba(176,124,198,0.10)" : "transparent" }}
                    onMouseEnter={e => { if (!open) e.currentTarget.style.background = "rgba(176,124,198,0.06)"; }}
                    onMouseLeave={e => { if (!open) e.currentTarget.style.background = "transparent"; }}
                  >
                    <td style={{ padding: "7px 14px", color: "var(--accent)" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        {r.id}
                        {r.idname && <span style={{ color: "var(--text-muted)", fontSize: "0.72rem" }}>{r.idname}</span>}
                        <LabelQuick field={r.fc.field} id={r.id} canAdd={labelAdd} email={session?.user.email ?? null} compact />
                      </span>
                    </td>
                    <td style={{ padding: "7px 14px", textAlign: "right", color: "var(--text-muted)", fontSize: "0.72rem" }}>{r.fc.field}</td>
                    <td style={{ padding: "7px 14px", textAlign: "right", color: "var(--text)" }}>{r.za != null ? r.za.toFixed(3) : "—"}</td>
                    <td style={{ padding: "7px 14px", textAlign: "right", color: "var(--text-muted)" }}>{r.m444 != null ? r.m444.toFixed(2) : "—"}</td>
                    <td style={{ padding: "7px 14px", textAlign: "right", color: "var(--text-muted)" }}>{r.zspec != null && r.zspec > 0 ? r.zspec.toFixed(3) : "—"}</td>
                    <td style={{ padding: "7px 14px", textAlign: "right", fontSize: "0.72rem" }} onClick={e => e.stopPropagation()}>
                      {r.cz && r.cz.z != null
                        ? <a href={campfireUrl(r.cz.cid)} target="_blank" rel="noopener noreferrer"
                            title={`campfire spec-z ${r.cz.z} — ${QUALITY[r.cz.q ?? -1] ?? "?"} (q${r.cz.q ?? "?"}) · opens this object's spectrum on campfire`}
                            style={{ color: qualityColor(r.cz.q), textDecoration: "none", whiteSpace: "nowrap" }}>
                            {r.cz.z.toFixed(3)} ↗
                          </a>
                        : <span style={{ color: "var(--text-dim)" }}>—</span>}
                    </td>
                    {r.extra.map((v, j) => (
                      <td key={j} style={{ padding: "7px 14px", textAlign: "right", color: "var(--text-muted)" }}>{fmtCell(v)}</td>
                    ))}
                    <td style={{ padding: "7px 14px", textAlign: "right", color: r.selected ? "var(--amber)" : "var(--text-dim)" }}>{r.selected == null ? "—" : r.selected ? "★" : "·"}</td>
                    <td style={{ padding: "7px 14px", textAlign: "right", color: "var(--accent2)", fontSize: "0.72rem" }}>{open ? "▾ close" : "view →"}</td>
                    <td style={{ padding: "7px 14px", textAlign: "right", fontSize: "0.72rem" }} onClick={e => e.stopPropagation()}>
                      {FITSGL_BASE[r.fc.field]
                        ? <a href={`${BASE_PATH}${sidePath("/data/map")}?field=${encodeURIComponent(r.fc.field)}&id=${r.id}`} title="Open in the color map (new tab)"
                            target="_blank" rel="noopener"
                            style={{ color: "var(--accent)", textDecoration: "none" }}>map ↗</a>
                        : <span style={{ color: "var(--text-dim)" }}>—</span>}
                    </td>
                  </tr>
                  {open && (
                    <tr ref={cardRef}>
                      <td colSpan={9 + queryCols.length} style={{ padding: "0.5rem 0.75rem 1rem", background: "rgba(176,124,198,0.04)" }}>
                        {queryCard && queryCard.field === r.fc.field && queryCard.row["ID"] === r.id
                          ? <div className="m-cardcell"><ResultCard key={queryCardId ?? undefined} src={queryCard} /></div>
                          : <div className="m-cardcell" style={{ padding: "1.5rem", textAlign: "center", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace", fontSize: "0.8rem" }}>Loading…</div>}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
          )}
        </div>
      )}
    </main>
  );
}

// ---- CSV download ----------------------------------------------------------
function magOr(f: unknown): string {
  const x = Number(f);
  return Number.isFinite(x) && x > 0 ? (31.4 - 2.5 * Math.log10(x)).toFixed(2) : "";
}

// Scalar (non-photometry) columns available for download.
const DL_COLS: { key: string; label: string; get: (s: SourceResult) => unknown }[] = [
  { key: "ID",        label: "ID",       get: s => s.row["ID"] },
  { key: "field",     label: "field",    get: s => s.field },
  ...(IS_ROMAN ? [{ key: "IDNAME", label: "idname", get: (s: SourceResult) => idNameOf(s) }] : []),
  { key: "RA",        label: "RA",       get: s => s.row["RA"] },
  { key: "DEC",       label: "DEC",      get: s => s.row["DEC"] },
  { key: "X",         label: "x",        get: s => s.row["X"] },
  { key: "Y",         label: "y",        get: s => s.row["Y"] },
  { key: "ZA",        label: "z_a",      get: s => s.pz["ZA"] },
  { key: "ZL68",      label: "z_l68",    get: s => s.pz["ZL68"] },
  { key: "ZU68",      label: "z_u68",    get: s => s.pz["ZU68"] },
  { key: "Z_LOWZ",    label: "z_lowz",   get: s => s.pz["Z_LOWZ"] },
  { key: "CHIA",      label: "chi2",     get: s => s.pz["CHIA"] },
  { key: "m277",      label: REF_LABEL.m277,     get: s => magOr(s.row["FLUX_F277W"]) },
  { key: "m444",      label: REF_LABEL.m444,     get: s => magOr(s.row["FLUX_F444W"]) },
  { key: "mabs",      label: "M_UV",     get: s => s.mabs },
  { key: "m1500",     label: "m1500",    get: s => s.m1500 },
  { key: "m1300",     label: "m1300",    get: s => s.m1300 },
  { key: "beta",      label: "beta",     get: s => s.beta },
  { key: "TILE",      label: "tile",     get: s => s.row["TILE"] },
  { key: "RH_F277W",  label: "rh277",    get: s => s.row["RH_F277W"] },
  { key: "RH_F444W",  label: "rh444",    get: s => s.row["RH_F444W"] },
  { key: "DEPTHTIER", label: "depthtier",get: s => s.row["DEPTHTIER"] },
  { key: "selected",  label: "selected", get: s => s.selected },
  { key: "sample",    label: "sample",   get: s => s.sample },
  { key: "zspec",     label: "zspec",    get: s => s.zspec },
  { key: "czspec",    label: "campfire_zspec", get: s => s.czspec },
  { key: "czqual",    label: "campfire_zqual", get: s => s.czqual },
  { key: "KRON_RADIUS", label: "kron_radius", get: s => s.row["KRON_RADIUS"] },
  { key: "A_IMAGE",     label: "a_image",     get: s => s.row["A_IMAGE"] },
  { key: "B_IMAGE",     label: "b_image",     get: s => s.row["B_IMAGE"] },
  { key: "DETECTCAT",   label: "detectcat",   get: s => s.row["DETECTCAT"] },
  // Dense Basis physical properties (db_mass, …; log10). Filled by attachDb() at download time;
  // blank where the field has no DB sidecar for the served release (all of v1.0 until the new files).
  ...DB_COLS.map(c => ({ key: `DB_${c}`, label: dbLabel(c), get: (s: SourceResult) => s.db?.[c] ?? null })),
];
// Attach each row's Dense Basis values (s.db) so the DB_ download columns fill in.
async function attachDb(rows: SourceResult[]): Promise<SourceResult[]> {
  const need = rows.filter(s => !s.db && Number.isFinite(Number(s.row["ID"])));
  if (!need.length) return rows;
  const vals = await dbValuesFor(need.map(s => ({ field: s.field, id: Number(s.row["ID"]) })));
  return rows.map(s => s.db ? s : { ...s, db: vals.get(`${s.field}:${Number(s.row["ID"])}`) ?? null });
}
// Separation from the searched position (cone search / Upload-List RA/Dec). Not a checkbox:
// appended automatically to CSV/FITS whenever the downloaded rows carry it.
const SEP_DL = { key: "SEP_ARCSEC", label: "sep_arcsec", get: (s: SourceResult) => s.row["SEP_ARCSEC"] };
function dlCols(rows: SourceResult[], keys: Set<string>) {
  const cols = DL_COLS.filter(c => keys.has(c.key));
  return rows.some(s => typeof s.row["SEP_ARCSEC"] === "number") ? [...cols, SEP_DL] : cols;
}
// All scalar columns selected by default. (Per-filter flux groups below stay opt-in.)
const DL_DEFAULT = new Set(DL_COLS.map(c => c.key));

function csvCell(v: unknown): string {
  if (v == null || v === "") return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type FluxGroups = { kron: boolean; aper: boolean; fwhm: boolean };

// Filters present across rows, ordered by pivot wavelength.
function orderedFilters(rows: SourceResult[]): string[] {
  const set = new Set<string>();
  for (const s of rows) for (const k of Object.keys(s.row)) {
    const m = k.match(/^FLUX_(F\d{3}[WMN])$/);
    if (m) set.add(m[1]);
  }
  return [...set].sort((a, b) => (FILTER_WAVES[a] ?? 99) - (FILTER_WAVES[b] ?? 99) || a.localeCompare(b));
}

// Per-filter photometry columns, interleaved flux,fluxerr per filter in wavelength order.
function photColumns(rows: SourceResult[], g: FluxGroups): string[] {
  const present = new Set<string>();
  for (const s of rows) for (const k of Object.keys(s.row)) present.add(k);
  const out: string[] = [];
  for (const f of orderedFilters(rows)) {
    if (g.kron) { if (present.has(`FLUX_${f}`)) out.push(`FLUX_${f}`); if (present.has(`FLUXERR_${f}`)) out.push(`FLUXERR_${f}`); }
    if (g.aper) { if (present.has(`FLUX_APER_${f}`)) out.push(`FLUX_APER_${f}`); if (present.has(`FLUXERR_APER_${f}`)) out.push(`FLUXERR_APER_${f}`); }
    if (g.fwhm) { if (present.has(`FWHM_${f}`)) out.push(`FWHM_${f}`); }
  }
  return out;
}

function buildCSV(rows: SourceResult[], keys: Set<string>, groups: FluxGroups): string {
  const cols = dlCols(rows, keys);
  const photCols = photColumns(rows, groups);
  const header = [...cols.map(c => c.label), ...photCols];
  const lines = [header.join(",")];
  for (const s of rows) {
    lines.push([...cols.map(c => csvCell(c.get(s))), ...photCols.map(k => csvCell(s.row[k]))].join(","));
  }
  return lines.join("\n");
}

function downloadText(text: string, filename: string) {
  downloadBlob(new Blob([text], { type: "text/csv" }), filename);
}
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- FITS binary-table writer (client-side, astropy-readable) ---------------
// Emits a single merged BINTABLE (photometry + photo-z columns in one table).
function fitsType(key: string): string {
  if (key === "field") return "16A";
  if (key === "DETECTCAT") return "20A";                                 // string
  if (key === "RA" || key === "DEC") return "D";                         // float64
  if (["ID", "selected", "sample", "inspected", "DEPTHTIER"].includes(key)) return "J"; // int32
  return "E";                                                            // float32
}
function fitsCard(s: string): string { return s.length > 80 ? s.slice(0, 80) : s.padEnd(80); }
function fitsKV(key: string, val: string | number, comment?: string): string {
  const field = typeof val === "string" ? `'${val.padEnd(8)}'`.padEnd(20) : String(val).padStart(20);
  return fitsCard(key.padEnd(8) + "= " + field + (comment ? " / " + comment : ""));
}
function headerBytes(cards: string[]): Uint8Array {
  let s = cards.join("");
  s += " ".repeat((2880 - (s.length % 2880)) % 2880);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0x7f;
  return b;
}
function buildFITS(rows: SourceResult[], keys: Set<string>, groups: FluxGroups): Uint8Array {
  type FC = { name: string; key: string; get: (s: SourceResult) => unknown };
  const specs: FC[] = dlCols(rows, keys).map(c => ({ name: c.label, key: c.key, get: c.get }));
  for (const k of photColumns(rows, groups)) specs.push({ name: k, key: "__flux__", get: s => s.row[k] });
  const cols = specs.map(sp => {
    const t = fitsType(sp.key);
    const w = t.endsWith("A") ? parseInt(t) : t === "D" ? 8 : 4;
    return { ...sp, t: t.endsWith("A") ? "A" : t, form: t.endsWith("A") ? t : "1" + t, width: w, alen: t.endsWith("A") ? parseInt(t) : 0 };
  });
  const rowBytes = cols.reduce((a, c) => a + c.width, 0);
  const nrows = rows.length;
  const data = new Uint8Array(nrows * rowBytes);
  const dv = new DataView(data.buffer);
  rows.forEach((s, ri) => {
    let off = ri * rowBytes;
    for (const c of cols) {
      const raw = c.get(s);
      if (c.t === "A") {
        const str = String(raw ?? "").slice(0, c.alen).padEnd(c.alen);
        for (let j = 0; j < c.alen; j++) data[off + j] = str.charCodeAt(j) & 0x7f;
      } else {
        const num = Number(raw);
        if (c.t === "J") dv.setInt32(off, Number.isFinite(num) ? Math.round(num) : -99, false);
        else if (c.t === "D") dv.setFloat64(off, Number.isFinite(num) ? num : NaN, false);
        else dv.setFloat32(off, Number.isFinite(num) ? num : NaN, false);
      }
      off += c.width;
    }
  });
  const primary = [
    fitsCard("SIMPLE  = " + "T".padStart(20) + " / conforms to FITS standard"),
    fitsKV("BITPIX", 8), fitsKV("NAXIS", 0),
    fitsCard("EXTEND  = " + "T".padStart(20)), fitsCard("END"),
  ];
  const table = [
    fitsKV("XTENSION", "BINTABLE"), fitsKV("BITPIX", 8), fitsKV("NAXIS", 2),
    fitsKV("NAXIS1", rowBytes, "bytes per row"), fitsKV("NAXIS2", nrows, "number of rows"),
    fitsKV("PCOUNT", 0), fitsKV("GCOUNT", 1), fitsKV("TFIELDS", cols.length),
    ...cols.flatMap((c, i) => [fitsKV(`TTYPE${i + 1}`, c.name), fitsKV(`TFORM${i + 1}`, c.form)]),
    fitsCard("COMMENT  UNICORN web search subset (photometry + photo-z merged)"),
    fitsCard("COMMENT  fluxes in nJy; magnitudes AB; see catalog page for full FITS"),
    fitsCard("END"),
  ];
  const dataPadded = new Uint8Array(data.length + ((2880 - (data.length % 2880)) % 2880));
  dataPadded.set(data);
  const parts = [headerBytes(primary), headerBytes(table), dataPadded];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function DownloadControls({ resolveRows, count, note }: {
  resolveRows: (needDetail: boolean) => Promise<SourceResult[]>; count: number; note?: string;
}) {
  const [keys, setKeys] = useState<Set<string>>(new Set(DL_DEFAULT));
  const [groups, setGroups] = useState<FluxGroups>({ kron: false, aper: false, fwhm: false });
  const [fmt, setFmt] = useState<"csv" | "fits">("csv");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const toggle = (k: string) => setKeys(prev => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });

  async function onDownload() {
    setBusy(true);
    try {
      // Per-filter flux columns require real per-object detail; scalar columns come
      // straight from the retained index (so the full list downloads instantly).
      const needDetail = groups.kron || groups.aper || groups.fwhm;
      const rows = await attachDb(await resolveRows(needDetail));
      if (!rows.length) return;
      logUsage("download", { kind: fmt, n: rows.length });
      if (fmt === "fits") downloadBlob(new Blob([buildFITS(rows, keys, groups) as BlobPart], { type: "application/fits" }), `unicorn_search_${rows.length}.fits`);
      else downloadText(buildCSV(rows, keys, groups), `unicorn_search_${rows.length}.csv`);
    } finally { setBusy(false); }
  }

  return (
    <div className="card" style={{ padding: "0.85rem 1.1rem", marginBottom: "1rem" }}>
      <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={onDownload} disabled={busy || count === 0} className="btn btn-primary" style={{ padding: "8px 18px", fontSize: "0.8rem" }}>
          {busy ? "Preparing…" : `⬇ Download ${fmt.toUpperCase()} (${count})`}
        </button>
        {/* Format toggle */}
        <div style={{ display: "inline-flex", border: "1px solid var(--border-bright)", borderRadius: "999px", overflow: "hidden", fontFamily: "'Space Mono', monospace", fontSize: "0.75rem" }}>
          {(["csv", "fits"] as const).map(f => (
            <button key={f} onClick={() => setFmt(f)} style={{
              padding: "7px 14px", border: "none", cursor: "pointer",
              background: fmt === f ? "var(--accent-dim)" : "transparent",
              color: fmt === f ? "var(--accent)" : "var(--text-muted)",
            }}>
              {f.toUpperCase()}
            </button>
          ))}
        </div>
        <button onClick={() => setOpen(!open)} className="btn btn-ghost" style={{ padding: "8px 16px", fontSize: "0.78rem" }}>
          Columns {open ? "▴" : "▾"}
        </button>
        {note && <span style={{ fontSize: "0.75rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>{note}</span>}
      </div>
      {open && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", marginTop: "0.9rem", fontSize: "0.78rem", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace" }}>
          {DL_COLS.map(c => (
            <label key={c.key} style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
              <input type="checkbox" checked={keys.has(c.key)} onChange={() => toggle(c.key)} />
              {c.label}
            </label>
          ))}
          {([
            ["kron", "Kron fluxes (nJy)"],
            ["aper", "0.2″ aperture fluxes (nJy)"],
            ["fwhm", "FWHM, all filters (px)"],
          ] as const).map(([g, label]) => (
            <label key={g} style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer", color: "var(--accent2)" }}>
              <input type="checkbox" checked={groups[g]} onChange={e => setGroups(prev => ({ ...prev, [g]: e.target.checked }))} />
              {label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// Dropdown label: the catalog name, plus "(within X)" for a sub-region catalog so overlap is visible.
function fieldOptionLabel(name: string, prefix: string): string {
  const w = CATALOG_NOTES[prefix]?.within;
  return w ? `${name} (within ${w})` : name;
}

function FieldSelect({ value, onChange, includeAll }: { value: string; onChange: (v: string) => void; includeAll: boolean }) {
  const avail = SEARCH_FIELDS.filter(f => f.available);
  return (
    <div style={{ minWidth: "150px" }}>
      <label style={{ display: "block", fontSize: "0.72rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.1em", marginBottom: "6px" }}>
        FIELD
      </label>
      <select value={value} onChange={e => onChange(e.target.value)} style={{
        width: "100%", background: "var(--bg)", border: "1px solid var(--border-bright)",
        borderRadius: "4px", padding: "9px 12px", color: "var(--text)",
        fontSize: "0.9rem", fontFamily: "'Space Mono', monospace", outline: "none", cursor: "pointer",
      }}>
        {includeAll && <option value="all">All fields</option>}
        {groupCatalogs(avail, f => f.prefix).map(g => (
          <optgroup key={g.field} label={`${g.field} field`}>
            {g.items.map(f => <option key={f.field} value={f.field}>{fieldOptionLabel(f.field, f.prefix)}</option>)}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

function SearchButton({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return (
    <button onClick={onClick} disabled={loading} style={{
      background: loading ? "var(--bg-card2)" : "linear-gradient(135deg, var(--purple-mid), var(--lavender))",
      color: loading ? "var(--text-dim)" : "var(--text)",
      border: "none", borderRadius: "4px",
      padding: "9px 24px",
      fontFamily: "'Space Mono', monospace",
      fontSize: "0.85rem", fontWeight: 700,
      cursor: loading ? "not-allowed" : "pointer",
      whiteSpace: "nowrap",
    }}>
      {loading ? "Searching..." : "Search →"}
    </button>
  );
}
