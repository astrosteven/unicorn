// Download a saved query as a table (CSV): one row per source with the catalog quantities from the
// field index (fast for any size), the query's SHARED decision / weight / notes, and — for queries of
// ≤ CARD_PHOT_MAX sources — every band's FLUX/FLUXERR (Kron) + FLUX_APER/FLUXERR_APER from the
// object cards (full catalog precision, all bands incl. medium bands). Ids saved on another release
// are translated by position (≤0.5″), exactly like the per-query inspector.
import { supabase } from "@/lib/supabase";
import { SEARCH_FIELDS, loadField, cachedIndex, fetchObject, translateIds, type SourceResult } from "@/app/data/_card/objectCard";
import { savedVersionFor } from "@/lib/catalogVersion";
import { FILTER_WAVES, REF_LABEL } from "@/app/data/_card/objectCard";

export const CARD_PHOT_MAX = 2000;
const CARD_CONCURRENCY = 8;

type Dec = { field: string; obj_id: number; decision: string; notes: string | null; weight?: number | null };

async function fetchDecs(qid: string): Promise<Dec[]> {
  const a = await supabase.from("query_inspections").select("field,obj_id,decision,notes,weight").eq("query_id", qid);
  if (!a.error) return (a.data ?? []) as Dec[];
  const b = await supabase.from("query_inspections").select("field,obj_id,decision,notes").eq("query_id", qid);
  return (b.data ?? []) as Dec[];
}

function cell(v: unknown): string {
  if (v == null || v === "" || (typeof v === "number" && !Number.isFinite(v))) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Index columns (label, index key) written for every source.
const IDX_COLS: [string, string][] = [
  ["ra", "ra"], ["dec", "dec"], ["z_a", "za"], ["z_l68", "zl68"], ["z_u68", "zu68"], ["z_lowz", "z_lowz"],
  ["chi2", "chia"], ["chi2_lowz", "chia_lowz"], [REF_LABEL.m277, "m277"], [REF_LABEL.m444, "m444"], ["M_UV", "mabs"],
  ["m1500", "m1500"], ["beta", "beta"], ["zspec", "zspec"], ["selected", "selected"], ["sample", "sample"],
  ["depthtier", "depthtier"], ["detectcat", "detectcat"], ["rh277", "rh_277"], ["rh444", "rh_444"],
];

// Resolves to a short note for the UI ("" when complete), e.g. why photometry was left out.
export async function downloadQueryTable(qid: string, name: string, onProgress: (msg: string) => void): Promise<string> {
  onProgress("loading query…");
  const { data: q, error } = await supabase.from("saved_queries").select("obj_ids,catalog_version").eq("id", qid).single();
  if (error || !q) throw new Error(error?.message ?? "query not found");
  const oi = (q.obj_ids ?? {}) as Record<string, number[]>;
  const decs = await fetchDecs(qid);
  const decBy = new Map(decs.map(d => [`${d.field}:${d.obj_id}`, d]));

  type Out = { field: string; id: number; origId: number; vals: Record<string, unknown>; card?: SourceResult | null };
  const out: Out[] = [];
  for (const [field, ids] of Object.entries(oi)) {
    const fc = SEARCH_FIELDS.find(f => f.field === field);
    if (!fc) { for (const id of ids) out.push({ field, id, origId: id, vals: {} }); continue; }
    onProgress(`loading ${field} index…`);
    const from = savedVersionFor(q.catalog_version, field);
    const tr = from !== fc.version ? await translateIds(fc, from, ids).catch(() => null) : null;
    await loadField(fc);
    const idx = cachedIndex(field) as unknown as (Record<string, unknown[]> & { n: number; id: number[] }) | null;
    const want = new Map<number, number>();   // current id → orig id
    for (const id of ids) { const nid = tr ? tr.get(id) : id; if (nid != null) want.set(nid, id); }
    const pos = new Map<number, number>();
    if (idx) for (let i = 0; i < idx.n && pos.size < want.size; i++) if (want.has(idx.id[i])) pos.set(idx.id[i], i);
    for (const [id, origId] of want) {
      const i = pos.get(id);
      const vals: Record<string, unknown> = {};
      if (idx && i != null) for (const [, k] of IDX_COLS) vals[k] = (idx[k] as unknown[] | undefined)?.[i] ?? null;
      out.push({ field, id, origId, vals });
    }
  }

  // Per-band photometry from the cards (small queries only — one ranged read per source).
  const withPhot = out.length <= CARD_PHOT_MAX;
  if (withPhot) {
    let done = 0, k = 0;
    const worker = async () => {
      while (k < out.length) {
        const o = out[k++];
        const fc = SEARCH_FIELDS.find(f => f.field === o.field);
        if (fc) { try { const { zg } = await loadField(fc); o.card = await fetchObject(fc, o.id, zg); } catch { o.card = null; } }
        onProgress(`photometry ${++done}/${out.length}…`);
      }
    };
    await Promise.all(Array.from({ length: CARD_CONCURRENCY }, worker));
  }
  const bands = new Set<string>();
  for (const o of out) if (o.card) for (const key of Object.keys(o.card.row)) { const m = key.match(/^FLUX_(F\d{3}[WMN])$/); if (m) bands.add(m[1]); }
  const order = [...bands].sort((a, b) => (FILTER_WAVES[a] ?? 99) - (FILTER_WAVES[b] ?? 99) || a.localeCompare(b));
  const phot: string[] = [];
  for (const b of order) phot.push(`FLUX_${b}`, `FLUXERR_${b}`);
  for (const b of order) phot.push(`FLUX_APER_${b}`, `FLUXERR_APER_${b}`);

  const header = ["field", "id", ...IDX_COLS.map(c => c[0]), "decision", "weight", "notes", ...phot];
  const lines = [header.join(",")];
  for (const o of out) {
    const d = decBy.get(`${o.field}:${o.id}`) ?? decBy.get(`${o.field}:${o.origId}`);
    const row = [o.field, o.id, ...IDX_COLS.map(([, k]) => o.vals[k]), d?.decision ?? "not_inspected", d?.weight ?? "", d?.notes ?? "",
      ...phot.map(c => {
        const v = o.card?.row[c];
        const x = Number(v);
        return Number.isFinite(x) && x >= 1e9 ? "" : v;   // no-coverage sentinel (FLUXERR 1e12) → blank
      })];
    lines.push(row.map(cell).join(","));
  }
  const missing = withPhot ? out.filter(o => o.card == null).length : 0;
  const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${(name || "query").replace(/[^a-z0-9]+/gi, "_")}_table.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  onProgress("");
  if (!withPhot) return `${out.length.toLocaleString()} sources: catalog columns + decisions only (per-band photometry is added for queries ≤ ${CARD_PHOT_MAX.toLocaleString()} sources; use the FITS catalogs for more)`;
  return missing ? `${missing} source(s) had no card → no photometry` : "";
}
