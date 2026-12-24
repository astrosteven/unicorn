"use client";
// Per-query inspector (?id=<saved_query>). Builds a queue from the query's snapshot obj_ids and
// lets the user mark Keep / Undecided / Remove + write notes — persisted to public.query_inspections.
// Since 2026-12-04 a query can be shared (public.query_members): the owner and all collaborators
// edit ONE set of rows (latest edit wins; a DB trigger stamps who changed each row and when — shown
// in the table and the decision bar), and the page re-reads the shared rows every 30 s / on focus.
// This NEVER touches the catalog `selected` flag or the global `inspections` table. Reuses the
// inspector's <InspectCard> for an identical card (SED / P(z) / cutout + overlay), has a sortable
// queue table (like the default inspector), and CSV export of the decisions.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { logUsage } from "@/lib/usage";
import { useSearchParams } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { supabase, type SavedQuery, type InspectDecision, type QueryMember } from "@/lib/supabase";
import { SEARCH_FIELDS, loadField, loadDb, fetchObject, cachedIndex, translateIds, dbValuesFor, dbLabel, DB_COLS, type SourceResult } from "@/app/data/_card/objectCard";
import { LabelChip, useLabelsTick } from "@/app/data/_card/LabelControls";
import { labelFor, REF_LABEL } from "@/app/data/_card/objectCard";
import { savedVersionFor } from "@/lib/catalogVersion";
import { shortEmail, shortWhen } from "@/lib/labelMatch";
import { InspectCard, INSPECT_STAMP_BANDS } from "@/app/data/inspect/page";
import { precacheStamp } from "@/lib/fitsglStamp";
import { FITSGL_BASE } from "@/app/data/_card/FitsglCutout";
import { BASE_PATH, sidePath } from "@/lib/site";
import { buildFitsTable } from "@/lib/fitsTable";
import { SplitHandle, useSplitWidth } from "@/app/data/SplitHandle";

type Row = {
  field: string; id: number; decision: InspectDecision; notes: string;
  weight: number | null;       // user-defined weight / priority (e.g. for MSA mask prep); shared like notes
  ra: number | null; dec: number | null; za: number | null; mabs: number | null; mstar: number | null;
  m277: number | null; m444: number | null;
  origId: number;              // id as saved (differs from `id` when translated from another release)
  decKey: string | null;       // query_inspections key the decision/notes came from (null = none yet)
  editedBy: string | null; editedAt: string | null;   // last change to this row (anyone on the query)
  notesBy: string | null; notesAt: string | null;     // last change to the notes
};
type SortKey = "field" | "id" | "ra" | "dec" | "za" | "mabs" | "mstar" | "m277" | "m444" | "decision" | "edited" | "weight";
const rowKey = (r: { field: string; id: number }) => `${r.field}:${r.id}`;
type DecRow = {
  field: string; obj_id: number; decision: InspectDecision; notes: string | null; weight?: number | null;
  updated_at?: string | null; last_edited_email?: string | null; notes_edited_email?: string | null; notes_updated_at?: string | null;
};
const DEC_COLS = "field,obj_id,decision,notes,updated_at,last_edited_email,notes_edited_email,notes_updated_at";
const DEC_COLS_W = "field,obj_id,decision,notes,updated_at,last_edited_email,notes_edited_email,notes_updated_at,weight";
// Whether query_inspections has the `weight` column (supabase/query_weight.sql); learned on first read.
let weightColumn: boolean | null = null;
// Read a query's shared decision rows (falls back to older column sets if the SQL isn't run yet).
async function fetchDecisions(qid: string): Promise<DecRow[]> {
  if (weightColumn !== false) {
    const r = await supabase.from("query_inspections").select(DEC_COLS_W).eq("query_id", qid);
    if (!r.error) { weightColumn = true; return (r.data ?? []) as DecRow[]; }
    weightColumn = false;
  }
  const r = await supabase.from("query_inspections").select(DEC_COLS).eq("query_id", qid);
  if (!r.error) return (r.data ?? []) as DecRow[];
  const r2 = await supabase.from("query_inspections").select("field,obj_id,decision,notes,updated_at").eq("query_id", qid);
  return (r2.data ?? []) as DecRow[];
}
// "3", "1.5e2" → number; "" → null (clears the weight); anything else → undefined (invalid).
function parseWeight(s: string): number | null | undefined {
  const t = s.trim();
  if (!t) return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return undefined;
  const v = parseFloat(t);
  return Number.isFinite(v) ? v : undefined;
}
// Which stored row holds this queue row's decision? Its current key — unless the field was
// translated from another release and that key is also one of the ids AS SAVED (then it belongs
// to another object) — else the key of the id as saved (decisions made before the translation).
function pickDecision(r: Row, m: Map<string, DecRow>, savedKeys: Set<string>, translated: boolean): DecRow | undefined {
  const k = rowKey(r);
  if (!translated) return m.get(k);
  return (!savedKeys.has(k) ? m.get(k) : undefined) ?? m.get(`${r.field}:${r.origId}`);
}
function applyDecision(r: Row, d: DecRow | undefined) {
  if (!d) return;
  r.decision = d.decision; r.notes = d.notes ?? ""; r.weight = d.weight ?? null; r.decKey = `${d.field}:${d.obj_id}`;
  r.editedBy = d.last_edited_email ?? null; r.editedAt = d.updated_at ?? null;
  r.notesBy = d.notes_edited_email ?? null; r.notesAt = d.notes_updated_at ?? null;
}
const DECS: { key: InspectDecision; label: string; color: string; hot: string }[] = [
  { key: "not_inspected", label: "Not Inspected", color: "var(--text-dim)", hot: "n" },
  { key: "keep",          label: "Keep",          color: "var(--green)",    hot: "k" },
  { key: "undecided",     label: "Undecided",     color: "var(--amber)",    hot: "u" },
  { key: "remove",        label: "Remove",        color: "var(--red)",      hot: "r" },
];
const decColor = (d: InspectDecision) => DECS.find(x => x.key === d)?.color ?? "var(--text-dim)";

// ---- cross-match against an uploaded RA/Dec list ---------------------------
const DEG = Math.PI / 180;
const XM_RA_NAMES = new Set(["ra", "raj2000", "radeg", "ra2000", "alpha", "alphaj2000", "rightascension", "raj", "cra"]);
const XM_DEC_NAMES = new Set(["dec", "de", "decj2000", "decdeg", "dec2000", "delta", "deltaj2000", "declination", "cdec"]);
// Parse a pasted/uploaded list into [ra,dec] pairs (deg). Mirrors the Search page's upload parser:
// optional header row (named RA/Dec columns), else first two numeric columns; '#' comments skipped.
// `bad` = data lines that had no parseable RA/Dec pair.
function parseUploadList(text: string): { coords: [number, number][]; bad: number } {
  const split = (l: string) => l.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  const lines = text.split("\n").map(l => l.trim()).filter(Boolean);
  if (!lines.length) return { coords: [], bad: 0 };
  let raCol = -1, decCol = -1, hdr = false;
  const head = split(lines[0].replace(/^#+\s*/, ""));
  if (head.length && head.every(t => !Number.isFinite(parseFloat(t)))) {
    head.forEach((t, i) => {
      const k = t.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (raCol < 0 && XM_RA_NAMES.has(k)) raCol = i;
      else if (decCol < 0 && XM_DEC_NAMES.has(k)) decCol = i;
    });
    hdr = true;
  }
  const data = (hdr ? lines.slice(1) : lines).filter(l => !l.startsWith("#"));
  const coords: [number, number][] = []; let bad = 0;
  for (const line of data) {
    const p = split(line);
    const ra = raCol >= 0 && decCol >= 0 ? parseFloat(p[raCol]) : (p.length >= 2 ? parseFloat(p[0]) : NaN);
    const dec = raCol >= 0 && decCol >= 0 ? parseFloat(p[decCol]) : (p.length >= 2 ? parseFloat(p[1]) : NaN);
    if (Number.isFinite(ra) && Number.isFinite(dec)) coords.push([ra, dec]); else bad++;
  }
  return { coords, bad };
}

type XmResult = {
  matched: Set<string>;   // rowKeys of query sources with ≥1 upload counterpart within radius
  qWithCoords: number; qMatched: number;
  uTotal: number; uMatched: number; uBad: number; radius: number;
};
// Two-sided positional cross-match: query rows (that have ra/dec) vs uploaded coords, within
// radiusArcsec. O(N+M) via an angular grid (RA scaled by cos(dec) so cells are ~square on sky).
function crossMatchUpload(rows: Row[], ups: [number, number][], radiusArcsec: number): Omit<XmResult, "uBad"> {
  const cell = radiusArcsec / 3600;                     // deg
  const toX = (ra: number, dec: number) => ra * Math.cos(dec * DEG);
  const q = rows.filter(r => r.ra != null && r.dec != null) as (Row & { ra: number; dec: number })[];
  const grid = new Map<string, number[]>();
  q.forEach((r, i) => {
    const k = `${Math.floor(toX(r.ra, r.dec) / cell)}:${Math.floor(r.dec / cell)}`;
    const a = grid.get(k); if (a) a.push(i); else grid.set(k, [i]);
  });
  const matched = new Set<string>();
  let uMatched = 0;
  for (const [ra, dec] of ups) {
    const cx = Math.floor(toX(ra, dec) / cell), cy = Math.floor(dec / cell);
    let hit = false;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const a = grid.get(`${cx + dx}:${cy + dy}`); if (!a) continue;
      for (const i of a) {
        const r = q[i];
        const ddec = r.dec - dec;
        const dra = (r.ra - ra) * Math.cos(((r.dec + dec) / 2) * DEG);
        if (Math.sqrt(dra * dra + ddec * ddec) * 3600 <= radiusArcsec) { matched.add(rowKey(r)); hit = true; }
      }
    }
    if (hit) uMatched++;
  }
  return { matched, qWithCoords: q.length, qMatched: matched.size, uTotal: ups.length, uMatched, radius: radiusArcsec };
}

export default function Page() {
  return <Suspense fallback={<Centered>Loading…</Centered>}><Inner /></Suspense>;
}

function Inner() {
  const qid = useSearchParams().get("id");
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setChecking(false); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const [query, setQuery] = useState<SavedQuery | null | "notfound">(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [card, setCard] = useState<SourceResult | null | "loading" | "notfound">(null);
  const [sortKey, setSortKey] = useState<SortKey>("za");
  const [sortDir, setSortDir] = useState<1 | -1>(-1);   // default: brightest/highest-z first
  const cardCache = useRef(new Map<string, SourceResult>());   // success only — a stalled fetch must not poison a row
  const inflight = useRef(new Map<string, Promise<SourceResult | null>>());   // shared by the active load + prefetch
  // Cross-match against an uploaded RA/Dec list (exploration aid; never persisted / never touches the catalog).
  const [xmText, setXmText] = useState("");
  const [xmRadius, setXmRadius] = useState("0.5");
  const [xmOpen, setXmOpen] = useState(false);
  const [tableW, setTableW, resetTableW] = useSplitWidth("unicorn_qinspect_table_w", 420);
  const [xm, setXm] = useState<XmResult | null>(null);
  const [xmFilter, setXmFilter] = useState<"all" | "in" | "out">("all");
  const [xlateNote, setXlateNote] = useState<string | null>(null);   // cross-release id translation summary
  // Sharing: members of this query (incl. me if I'm a collaborator), whether I own it.
  const [members, setMembers] = useState<QueryMember[]>([]);
  const savedKeysRef = useRef<Set<string>>(new Set());
  const translatedRef = useRef<Set<string>>(new Set());     // fields translated from another release
  const pendingRef = useRef<Set<string>>(new Set());        // row keys with an unsaved local edit
  const notesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveErr, setSaveErr] = useState("");
  useLabelsTick();   // ★ names in the table

  // Load the saved query, build the queue, resume prior decisions, then enrich rows with
  // ra/dec/za/M_UV/M* (from each field's index + db sidecar) so the table can sort on them.
  useEffect(() => {
    if (!session || !qid) return;
    let cancel = false;
    (async () => {
      const { data, error } = await supabase.from("saved_queries").select("*").eq("id", qid).single();
      if (cancel) return;
      if (error || !data) { setQuery("notfound"); return; }
      setQuery(data as SavedQuery);
      const oi = (data as SavedQuery).obj_ids || {};
      const base: Row[] = [];
      for (const [f, ids] of Object.entries(oi)) for (const id of ids as number[])
        base.push({ field: f, id, decision: "not_inspected", notes: "", weight: null, ra: null, dec: null, za: null, mabs: null, mstar: null, m277: null, m444: null,
          origId: id, decKey: null, editedBy: null, editedAt: null, notesBy: null, notesAt: null });
      supabase.from("query_members").select("query_id,user_id,email,added_by_email,created_at").eq("query_id", qid)
        .then(({ data: mem, error: me }) => { if (!cancel && !me) setMembers((mem ?? []) as QueryMember[]); });
      const dec = await fetchDecisions(qid);
      if (cancel) return;
      const m = new Map<string, DecRow>();
      for (const d of dec) m.set(`${d.field}:${d.obj_id}`, d);
      for (const r of base) applyDecision(r, m.get(rowKey(r)));
      // 2026-12-03: ids are release-specific. A query saved on another release of a field (e.g. v0.99
      // before v1.0 went live) is translated to the served release by position (≤0.5″); decisions made
      // before the translation ride along, and decisions saved since (on the new ids) take precedence.
      const cv = (data as SavedQuery).catalog_version;
      const notes: string[] = [];
      const savedKeys = new Set(base.map(rowKey));   // keys of the ids as saved (old-release decisions)
      for (const f of [...new Set(base.map(r => r.field))]) {
        const fc = SEARCH_FIELDS.find(x => x.field === f);
        const from = savedVersionFor(cv, f);
        if (!fc || from === fc.version) continue;
        const ids = base.filter(r => r.field === f).map(r => r.id);
        const tr = await translateIds(fc, from, ids).catch(() => null);
        if (cancel) return;
        if (!tr) { notes.push(`${f}: could not translate v${from} ids`); continue; }
        translatedRef.current.add(f);
        let lost = 0;
        for (const r of base) if (r.field === f) {
          const nid = tr.get(r.id);
          if (nid == null) { lost++; r.id = -1; } else r.id = nid;
        }
        notes.push(`${f}: saved on v${from}, ${(ids.length - lost).toLocaleString()} matched to v${fc.version} by position${lost ? `, ${lost.toLocaleString()} with no v${fc.version} counterpart (dropped)` : ""}`);
      }
      for (let i = base.length - 1; i >= 0; i--) if (base[i].id === -1) base.splice(i, 1);
      savedKeysRef.current = savedKeys;
      if (notes.length) for (const r of base) {
        const k = rowKey(r);
        if (savedKeys.has(k)) continue;            // that key is an old-release id of another object
        applyDecision(r, m.get(k));
      }
      setXlateNote(notes.length ? notes.join(" · ") : null);
      setRows(base.map(r => ({ ...r })));        // show fast (field/id/decision)…
      if (base.length) setSelKey(rowKey(base[0]));
      // …then enrich with sortable quantities from each field's index — all fields IN PARALLEL, each
      // published as soon as its index is in (was: one field after another, and each also waited on
      // the Dense-Basis sidecar, which v1.0 lacks → a slow Corral fallback before anything showed).
      // M* fills in afterwards, never blocking the table.
      const fields = [...new Set(base.map(r => r.field))];
      // Merge ONLY the enriched columns into the live rows, so decisions / notes / weights made
      // while a field (or its M*) was still loading are never reverted.
      const baseBy = new Map(base.map(r => [rowKey(r), r]));
      const publish = () => {
        if (cancel) return;
        setRows(rs => rs?.map(r => {
          const b = baseBy.get(rowKey(r));
          return b ? { ...r, ra: b.ra, dec: b.dec, za: b.za, mabs: b.mabs, m277: b.m277, m444: b.m444, mstar: b.mstar } : r;
        }) ?? rs);
      };
      await Promise.all(fields.map(async f => {
        const fc = SEARCH_FIELDS.find(x => x.field === f);
        if (!fc) return;
        await loadField(fc).catch(() => null);
        if (cancel) return;
        const idx = cachedIndex(f);
        if (!idx) return;
        const want = new Set(base.filter(r => r.field === f).map(r => r.id));
        const pos = new Map<number, number>();
        for (let i = 0; i < idx.n && pos.size < want.size; i++) if (want.has(idx.id[i])) pos.set(idx.id[i], i);
        for (const r of base) if (r.field === f) {
          const i = pos.get(r.id);
          if (i != null) { r.ra = idx.ra[i] ?? null; r.dec = idx.dec[i] ?? null; r.za = idx.za?.[i] ?? null; r.mabs = idx.mabs?.[i] ?? null; r.m277 = idx.m277?.[i] ?? null; r.m444 = idx.m444?.[i] ?? null; }
        }
        publish();
        void loadDb(fc).catch(() => null).then(db => {
          const mass = db?.mass; if (!mass || cancel) return;
          for (const r of base) if (r.field === f) { const i = pos.get(r.id); if (i != null) r.mstar = mass[i] ?? null; }
          publish();
        });
      }));
    })();
    return () => { cancel = true; };
  }, [session, qid]);

  // Sorted view (the queue order the user sees + navigates).
  const view = useMemo(() => {
    if (!rows) return [];
    const get = (r: Row): number | string =>
      sortKey === "field" ? r.field : sortKey === "decision" ? r.decision
        : sortKey === "edited" ? (r.editedAt ?? "")
        : (r[sortKey] ?? (sortDir === 1 ? Infinity : -Infinity));
    return [...rows].sort((a, b) => {
      const av = get(a), bv = get(b);
      if (av < bv) return -1 * sortDir;
      if (av > bv) return 1 * sortDir;
      return a.id - b.id;
    });
  }, [rows, sortKey, sortDir]);
  const toggleSort = (k: SortKey) => { if (k === sortKey) setSortDir(d => (d === 1 ? -1 : 1)); else { setSortKey(k); setSortDir(1); } };

  // The cross-match filter sits on top of the sorted view → what the table shows and nav/decide walk.
  const shown = useMemo(() => {
    if (!xm || xmFilter === "all") return view;
    return view.filter(r => (xmFilter === "in") === xm.matched.has(rowKey(r)));
  }, [view, xm, xmFilter]);

  // Fetch (or reuse) one row's card. Keyed by field:id, so a re-sort / refresh / weight save never
  // refetches, and the active load + prefetch share one in-flight request.
  const getCard = useCallback((field: string, id: number): Promise<SourceResult | null> => {
    const key = `${field}:${id}`;
    const hit = cardCache.current.get(key);
    if (hit) return Promise.resolve(hit);
    const existing = inflight.current.get(key);
    if (existing) return existing;
    const fc = SEARCH_FIELDS.find(f => f.field === field);
    const p = (async () => {
      try {
        if (!fc) return null;
        const { zg } = await loadField(fc);
        const s = await fetchObject(fc, id, zg);
        if (s) cardCache.current.set(key, s);
        return s;
      } catch { return null; }
      finally { inflight.current.delete(key); }
    })();
    inflight.current.set(key, p);
    return p;
  }, []);

  // Show the selected object's card (from cache if warm). Depends on the row's identity only — not
  // on `rows`, which changes on every refresh / save and used to cancel + restart the fetch.
  const selRef = useRef(selKey); selRef.current = selKey;
  const selIdent = useMemo(() => {
    const r = rows?.find(x => rowKey(x) === selKey);
    return r ? `${r.field}:${r.id}` : null;
  }, [rows, selKey]);
  useEffect(() => {
    if (!selIdent || !selKey) return;
    const [field, idStr] = [selIdent.slice(0, selIdent.lastIndexOf(":")), selIdent.slice(selIdent.lastIndexOf(":") + 1)];
    const hit = cardCache.current.get(selIdent);
    if (hit) { setCard(hit); return; }
    setCard("loading");
    const want = selKey;
    getCard(field, Number(idStr)).then(s => { if (selRef.current === want) setCard(s ?? "notfound"); });
  }, [selIdent, selKey, getCard]);

  // Prefetch the next rows in the shown order (cards + the inspector's live band stamps) so stepping
  // through the queue is instant — same scheme as the main Inspect page: a bounded pool of workers,
  // nearest-ahead first, cancelled when the selection moves (a cold stamp is a ~10 s job; firing
  // them all at once overloads Corral and they all fail).
  // Two phases: the next PRECACHE_FIRST rows first, then on out to PRECACHE_AHEAD.
  const PRECACHE_FIRST = 10, PRECACHE_AHEAD = 60;
  const PRECACHE_CONCURRENCY_FIRST = 4, PRECACHE_CONCURRENCY = 3;
  const precacheGen = useRef(0);
  const shownRef = useRef<Row[]>([]);
  shownRef.current = shown;
  useEffect(() => {
    if (!selKey) return;
    const gen = ++precacheGen.current;
    const v = shownRef.current;
    const pos = v.findIndex(r => rowKey(r) === selKey);
    if (pos < 0) return;
    const ahead = v.slice(pos + 1, pos + 1 + PRECACHE_AHEAD);
    const warm = async (r: Row) => {
      const src = await getCard(r.field, r.id);
      if (precacheGen.current !== gen || !src) return;
      if (src.stampUrl && typeof Image !== "undefined") { const im = new Image(); im.src = src.stampUrl; }
      const ra = Number(src.row["RA"]), dec = Number(src.row["DEC"]);
      if (Number.isFinite(ra) && Number.isFinite(dec)) {
        try { await precacheStamp(src.field, ra, dec, INSPECT_STAMP_BANDS); } catch { /* best-effort */ }
      }
    };
    const phase = async (list: Row[], n: number) => {
      let i = 0;
      const worker = async () => { while (i < list.length && precacheGen.current === gen) await warm(list[i++]); };
      await Promise.all(Array.from({ length: n }, worker));
    };
    void (async () => {
      await phase(ahead.slice(0, PRECACHE_FIRST), PRECACHE_CONCURRENCY_FIRST);
      if (precacheGen.current === gen) await phase(ahead.slice(PRECACHE_FIRST), PRECACHE_CONCURRENCY);
    })();
  }, [selKey, rows != null, getCard]);   // eslint-disable-line react-hooks/exhaustive-deps

  const sel = useMemo(() => rows?.find(r => rowKey(r) === selKey) ?? null, [rows, selKey]);

  // Write one shared row. Only the changed column goes up (so a decision never overwrites someone
  // else's newer notes and vice versa) — except when the row's state still lives under another key
  // (pre-translation id): then both are copied to the current key. The trigger stamps who + when.
  const saveRow = useCallback(async (row: Row, patch: { decision?: InspectDecision; notes?: string; weight?: number | null }) => {
    if (!qid || !session) return;
    const key = rowKey(row);
    const migrate = row.decKey != null && row.decKey !== key;
    const payload: Record<string, unknown> = { query_id: qid, field: row.field, obj_id: row.id };
    if (patch.decision !== undefined || migrate) payload.decision = patch.decision ?? row.decision;
    if (patch.notes !== undefined || migrate) payload.notes = (patch.notes ?? row.notes) || null;
    if (weightColumn && (patch.weight !== undefined || (migrate && row.weight != null)))
      payload.weight = patch.weight !== undefined ? patch.weight : row.weight;
    pendingRef.current.add(key);
    const { data, error } = await supabase.from("query_inspections")
      .upsert(payload, { onConflict: "query_id,field,obj_id" })
      .select("updated_at,last_edited_email,notes_edited_email,notes_updated_at").maybeSingle();
    pendingRef.current.delete(key);
    if (error) { console.error("query_inspection save failed:", error.message); setSaveErr(`not saved: ${error.message}`); return; }
    setSaveErr("");
    if (patch.decision !== undefined) logUsage("query_inspect", { decision: patch.decision });
    const st = (data ?? {}) as Partial<DecRow>;
    const me = session.user.email ?? null, now = new Date().toISOString();
    setRows(rs => rs?.map(r => rowKey(r) !== key ? r : {
      ...r, decKey: key,
      editedBy: st.last_edited_email ?? me, editedAt: st.updated_at ?? now,
      ...(patch.notes !== undefined ? { notesBy: st.notes_edited_email ?? me, notesAt: st.notes_updated_at ?? now } : {}),
    }) ?? rs);
  }, [qid, session]);

  const decide = useCallback(async (d: InspectDecision) => {
    if (!selKey || !rows || !session || !qid) return;
    const row = rows.find(r => rowKey(r) === selKey);
    if (!row) return;
    setRows(rs => rs!.map(r => rowKey(r) === selKey ? { ...r, decision: d } : r));
    const i = shown.findIndex(r => rowKey(r) === selKey);   // auto-advance in the current (filtered) order
    if (i >= 0 && i + 1 < shown.length) setSelKey(rowKey(shown[i + 1]));
    await saveRow(row, { decision: d });
  }, [selKey, rows, shown, session, qid, saveRow]);

  // Notes: edit locally, save 700 ms after the last keystroke (and on blur / row change).
  const notesDraft = useRef<{ key: string; text: string } | null>(null);
  const flushNotes = useCallback(() => {
    if (notesTimer.current) { clearTimeout(notesTimer.current); notesTimer.current = null; }
    const d = notesDraft.current; notesDraft.current = null;
    if (!d || !rows) return;
    const row = rows.find(r => rowKey(r) === d.key);
    if (row) void saveRow(row, { notes: d.text });
  }, [rows, saveRow]);
  const editNotes = useCallback((text: string) => {
    if (!selKey) return;
    setRows(rs => rs?.map(r => rowKey(r) === selKey ? { ...r, notes: text } : r) ?? rs);
    notesDraft.current = { key: selKey, text };
    pendingRef.current.add(selKey);
    if (notesTimer.current) clearTimeout(notesTimer.current);
    notesTimer.current = setTimeout(flushNotes, 700);
  }, [selKey, flushNotes]);
  useEffect(() => () => { if (notesDraft.current) flushNotes(); }, [selKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Pick up collaborators' edits: re-read the shared rows every 30 s (only when the query is shared)
  // and whenever the tab regains focus. Rows with an unsaved local edit are left alone.
  const refresh = useCallback(async () => {
    if (!qid || !rows) return;
    const dec = await fetchDecisions(qid);
    const m = new Map<string, DecRow>();
    for (const d of dec) m.set(`${d.field}:${d.obj_id}`, d);
    setRows(rs => rs?.map(r => {
      if (pendingRef.current.has(rowKey(r)) || notesDraft.current?.key === rowKey(r)) return r;   // mid-edit: keep local
      const d = pickDecision(r, m, savedKeysRef.current, translatedRef.current.has(r.field));
      if (!d) return r;
      if (d.decision === r.decision && (d.notes ?? "") === r.notes && (d.weight ?? null) === r.weight && (d.updated_at ?? null) === r.editedAt) return r;
      const n = { ...r }; applyDecision(n, d); return n;
    }) ?? rs);
  }, [qid, rows]);
  const isShared = members.length > 0;
  useEffect(() => {
    if (!rows) return;
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    const iv = isShared ? setInterval(onFocus, 30000) : null;
    return () => { window.removeEventListener("focus", onFocus); if (iv) clearInterval(iv); };
  }, [refresh, isShared, rows == null]);   // eslint-disable-line react-hooks/exhaustive-deps

  const nav = useCallback((delta: number) => {
    if (!shown.length || !selKey) return;
    const i = shown.findIndex(r => rowKey(r) === selKey);
    const j = i + delta;
    if (j >= 0 && j < shown.length) setSelKey(rowKey(shown[j]));
  }, [shown, selKey]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      const k = e.key.toLowerCase();
      if (k === "k") decide("keep");
      else if (k === "u") decide("undecided");
      else if (k === "r") decide("remove");
      else if (k === "n") decide("not_inspected");
      else if (k === "arrowdown" || k === "j") { nav(1); e.preventDefault(); }
      else if (k === "arrowup") { nav(-1); e.preventDefault(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [decide, nav]);

  // Weight: typed into the decision bar, saved on Enter / blur (not per keystroke).
  const [weightDraft, setWeightDraft] = useState<string>("");
  const [weightBad, setWeightBad] = useState(false);
  const weightFocus = useRef(false);   // don't clobber a weight being typed when a refresh lands
  const selWeight = rows?.find(x => rowKey(x) === selKey)?.weight ?? null;
  useEffect(() => {
    if (weightFocus.current) return;
    setWeightDraft(selWeight != null ? String(selWeight) : ""); setWeightBad(false);
  }, [selKey, selWeight]);
  const commitWeight = useCallback(() => {
    if (!selKey || !rows) return;
    const row = rows.find(r => rowKey(r) === selKey);
    if (!row) return;
    const w = parseWeight(weightDraft);
    if (w === undefined) { setWeightBad(true); return; }
    setWeightBad(false);
    if (w === row.weight) return;
    setRows(rs => rs?.map(r => rowKey(r) === selKey ? { ...r, weight: w } : r) ?? rs);
    void saveRow(row, { weight: w });
  }, [selKey, rows, weightDraft, saveRow]);

  // Hand the listed sources (honouring the cross-match show-filter) to the color map — the same
  // localStorage["mapQueue"] contract Search's "view on map" uses (new tab, field with most objects).
  const mappable = useMemo(() => shown.filter(r => FITSGL_BASE[r.field]), [shown]);
  function viewOnMap() {
    if (!mappable.length || !query || query === "notfound") return;
    const objects = mappable.map(r => ({ field: r.field, id: r.id, ra: r.ra, dec: r.dec, weight: r.weight }));
    try {
      localStorage.setItem("mapQueue", JSON.stringify({ label: `saved query: ${query.name}`, ts: Date.now(), objects }));
    } catch { /* quota — open the map anyway */ }
    window.open(`${BASE_PATH}${sidePath("/data/map")}?queued=1`, "_blank");
  }

  // "view table": open the listed sources (honouring the show-filter) in Search's full results
  // table — sortable, every column, CSV/FITS download — via Search's localStorage["searchQueue"]
  // contract (?queue=1, new tab; the same handoff the map's "open in table" uses).
  function viewTable() {
    if (!shown.length || !query || query === "notfound") return;
    const objects = shown.map(r => ({ field: r.field, id: r.id, ra: r.ra, dec: r.dec }));
    try {
      localStorage.setItem("searchQueue", JSON.stringify({ label: query.name, where: "query", ts: Date.now(), objects }));
    } catch { /* quota */ }
    logUsage("query_view_table", { n: objects.length });
    window.open(`${BASE_PATH}${sidePath("/data/search")}?queue=1`, "_blank");
  }

  function runXmatch() {
    if (!rows) return;
    const { coords, bad } = parseUploadList(xmText);
    setXm({ ...crossMatchUpload(rows, coords, parseFloat(xmRadius) || 0.5), uBad: bad });
    setXmFilter("all");
  }
  function clearXmatch() { setXm(null); setXmFilter("all"); }
  function onXmFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    const rd = new FileReader(); rd.onload = ev => setXmText((ev.target?.result as string) ?? ""); rd.readAsText(f);
  }

  // CSV export of the user's decisions (field, id, ra, dec, decision, notes; + in_upload if cross-matched).
  // + the Dense Basis columns (DB_COLS, blank where a field has no DB sidecar for the served release).
  // Export the listed sources + decisions as CSV or FITS (one column spec for both).
  async function exportTable(fmt: "csv" | "fits") {
    if (!rows || !query || query === "notfound") return;
    const dbVals = await dbValuesFor(rows.map(r => ({ field: r.field, id: r.id })));
    const S = (v: string | null | undefined) => v ?? "";
    const cols: { name: string; type: "D" | "E" | "J" | "A"; get: (r: Row) => unknown }[] = [
      { name: "field", type: "A", get: r => r.field },
      { name: "obj_id", type: "J", get: r => r.id },
      { name: "ra", type: "D", get: r => r.ra },
      { name: "dec", type: "D", get: r => r.dec },
      { name: "za", type: "E", get: r => r.za },
      { name: REF_LABEL.m277, type: "E", get: r => r.m277 },
      { name: REF_LABEL.m444, type: "E", get: r => r.m444 },
      { name: "decision", type: "A", get: r => r.decision },
      { name: "weight", type: "E", get: r => r.weight },
      { name: "notes", type: "A", get: r => r.notes || "" },
      { name: "last_edited_by", type: "A", get: r => S(r.editedBy) },
      { name: "last_edited_at", type: "A", get: r => S(r.editedAt) },
      { name: "notes_edited_by", type: "A", get: r => S(r.notesBy) },
      { name: "notes_edited_at", type: "A", get: r => S(r.notesAt) },
      ...DB_COLS.map(c => ({ name: dbLabel(c), type: "E" as const, get: (r: Row) => dbVals.get(rowKey(r))?.[c] ?? null })),
      ...(xm ? [{ name: "in_upload", type: "J" as const, get: (r: Row) => (xm.matched.has(rowKey(r)) ? 1 : 0) }] : []),
    ];
    const base = `${(query.name || "query").replace(/[^a-z0-9]+/gi, "_")}_decisions`;
    let blob: Blob;
    if (fmt === "fits") {
      const fc = cols.map(c => {
        const values = rows.map(c.get);
        const width = c.type === "A" ? Math.min(1000, Math.max(1, ...values.map(v => String(v ?? "").length))) : undefined;
        return { name: c.name, type: c.type, width, values };
      });
      blob = new Blob([buildFitsTable(fc, rows.length, [`UNICORN saved query: ${query.name}`.slice(0, 70), "db_* = Dense Basis (log10); NaN where unavailable"]) as BlobPart], { type: "application/fits" });
    } else {
      const cell = (v: unknown) => { if (v == null || v === "") return ""; const t = String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const lines = [cols.map(c => c.name).join(","), ...rows.map(r => cols.map(c => cell(c.get(r))).join(","))];
      blob = new Blob([lines.join("\n")], { type: "text/csv" });
    }
    logUsage("download", { kind: `query_${fmt}`, n: rows.length });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${base}.${fmt}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  if (checking) return <Centered>Checking session…</Centered>;
  if (!session) return <Centered>Please sign in to inspect your saved queries.</Centered>;
  if (!qid || query === "notfound") return <Centered>Query not found. <Link href={sidePath("/data/queries")} style={{ color: "var(--accent)" }}>← My Queries</Link></Centered>;

  const myId = session.user.id;
  const isOwner = query != null && query.user_id === myId;
  const others = members.filter(m => m.user_id !== myId);
  const sharedBy = members.find(m => m.user_id === myId)?.added_by_email ?? null;
  const prog = rows ? { total: rows.filter(r => r.decision !== "not_inspected").length, keep: rows.filter(r => r.decision === "keep").length, remove: rows.filter(r => r.decision === "remove").length, undecided: rows.filter(r => r.decision === "undecided").length } : null;
  const fmt = (v: number | null, d = 2) => v == null ? "—" : v.toFixed(d);

  return (
    <main style={{ padding: "1.5rem 14px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "10px", marginBottom: "4px" }}>
        <h1 className="page-title" style={{ fontSize: "1.5rem", color: "var(--text)" }}>{query?.name ?? "…"}</h1>
        <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)" }}>
          <Link href={sidePath("/data/queries")} style={{ color: "var(--accent)", textDecoration: "none" }}>← My Queries</Link>
          {query && !isOwner && <>  ·  <span style={{ color: "var(--accent2)" }}>shared by {sharedBy ?? "the owner"}</span></>}
          {query && query.where_expr && !query.where_expr.startsWith("[") && (
            <>  ·  <Link href={sidePath(`/data/search?q=${encodeURIComponent(query.where_expr)}`)} title="Open this query in Search to edit or re-run it"
              style={{ color: "var(--accent)", textDecoration: "none" }}>↻ open in Search</Link></>
          )}
          {query && <>  ·  saved on v{query.catalog_version} · {(query.n_results ?? 0).toLocaleString()} sources</>}
          {prog && <>  ·  inspected {prog.total}/{rows!.length}  (<span style={{ color: "var(--green)" }}>{prog.keep}k</span>/<span style={{ color: "var(--amber)" }}>{prog.undecided}u</span>/<span style={{ color: "var(--red)" }}>{prog.remove}r</span>)</>}
          {"  ·  "}
          <button onClick={viewTable} className="mono" title="Open these sources in Search's full results table (all columns, sortable, CSV/FITS download)"
            style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: "0.72rem", padding: 0 }}>▦ view table</button>
          {"  ·  "}
          ↓ download{" "}
          <button onClick={() => void exportTable("csv")} className="mono" title="Download the sources + your decisions as CSV" style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: "0.72rem", padding: 0 }}>CSV</button>
          {" / "}
          <button onClick={() => void exportTable("fits")} className="mono" title="Download the sources + your decisions as a FITS binary table" style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: "0.72rem", padding: 0 }}>FITS</button>

        </span>
        {xlateNote && (
          <div className="mono" style={{ fontSize: "0.7rem", color: "var(--amber)", marginTop: "4px" }}>
            Object ids differ between releases — {xlateNote}.
          </div>
        )}
      </div>
      <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap", margin: "8px 0 10px" }}>
        <button onClick={viewOnMap} disabled={!mappable.length}
          title={mappable.length ? `Open the ${mappable.length.toLocaleString()} listed source${mappable.length === 1 ? "" : "s"} on the color map (new tab)${xm && xmFilter !== "all" ? " — honours the cross-match filter" : ""}. On the map, tick "size by weight" to scale markers by weight.` : "No listed sources are on a field with a map"}
          style={{ background: mappable.length ? "linear-gradient(135deg, var(--purple-mid), var(--lavender))" : "var(--bg-card2)", color: mappable.length ? "var(--text)" : "var(--text-dim)", border: "none", borderRadius: "6px", padding: "8px 18px", cursor: mappable.length ? "pointer" : "not-allowed", fontFamily: "'Space Mono', monospace", fontSize: "0.85rem", fontWeight: 700 }}>
          ◎ View on map{mappable.length ? ` (${mappable.length.toLocaleString()})` : ""}
        </button>
        {rows && rows.some(r => r.weight != null) && (
          <span className="mono" style={{ fontSize: "0.7rem", color: "var(--text-dim)" }}>weights travel to the map — tick “size by weight” there</span>
        )}
      </div>
      <p className="mono" style={{ fontSize: "0.68rem", color: "var(--text-dim)", marginBottom: "12px" }}>
        {isShared
          ? <>shared workspace — {isOwner ? "you" : "the owner"}{others.length ? ` + ${others.map(m => shortEmail(m.email)).join(", ")}` : ""} edit the same decisions &amp; notes (latest edit wins)</>
          : <>private workspace{isOwner ? " (share it from My Queries)" : ""}</>}
        {" "}— never changes the catalog · keys: k keep · u undecided · r remove · n reset · ↑/↓ nav
        {saveErr && <span style={{ color: "var(--red)" }}>{" · "}{saveErr}</span>}
      </p>

      {/* Cross-match this query against an uploaded RA/Dec list (exploration aid — never persisted) */}
      <div className="card" style={{ padding: "0.6rem 1rem", marginBottom: "12px", borderLeft: "3px solid var(--purple)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <button onClick={() => setXmOpen(o => !o)} className="mono" style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: "0.8rem", padding: 0 }}>
            {xmOpen ? "▾" : "▸"} cross-match vs upload list
          </button>
          {xm && (
            <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
              query <b style={{ color: "var(--green)" }}>{xm.qMatched.toLocaleString()}</b>/{xm.qWithCoords.toLocaleString()} matched ({xm.qWithCoords ? Math.round(100 * xm.qMatched / xm.qWithCoords) : 0}%)
              {"  ·  "}upload <b style={{ color: "var(--green)" }}>{xm.uMatched.toLocaleString()}</b>/{xm.uTotal.toLocaleString()} matched, <b style={{ color: "var(--amber)" }}>{(xm.uTotal - xm.uMatched).toLocaleString()}</b> not in query
              {xm.uBad > 0 && <>  ·  <span style={{ color: "var(--red)" }}>{xm.uBad} unparsed</span></>}
              {"  ·  "}r={xm.radius}&Prime;
            </span>
          )}
          <span style={{ flex: 1 }} />
          {xm && (
            <span className="mono" style={{ fontSize: "0.72rem", display: "flex", gap: "6px", alignItems: "center" }}>
              <span style={{ color: "var(--text-dim)" }}>show:</span>
              {(["all", "in", "out"] as const).map(v => (
                <button key={v} onClick={() => setXmFilter(v)}
                  style={{ background: xmFilter === v ? "var(--accent-dim)" : "transparent", color: xmFilter === v ? "var(--accent)" : "var(--text-dim)", border: "1px solid var(--border)", borderRadius: "4px", padding: "2px 8px", cursor: "pointer", fontFamily: "inherit", fontSize: "0.7rem" }}>
                  {v === "all" ? "all" : v === "in" ? "in upload" : "not in upload"}
                </button>
              ))}
              <button onClick={clearXmatch} title="clear cross-match" style={{ background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer", fontSize: "0.8rem" }}>✕</button>
            </span>
          )}
        </div>
        {xmOpen && (
          <div style={{ marginTop: "10px", display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "flex-start" }}>
            <textarea value={xmText} onChange={e => setXmText(e.target.value)} spellCheck={false}
              placeholder={"Paste RA Dec per line (deg). Optional header row (ra,dec); # comments ignored.\n214.9106 52.8821\n214.9231, 52.9004"}
              style={{ flex: "1 1 320px", minHeight: "76px", background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: "5px", padding: "7px 9px", fontFamily: "'Space Mono', monospace", fontSize: "0.72rem", resize: "vertical" }} />
            <div style={{ display: "flex", flexDirection: "column", gap: "7px", fontFamily: "'Space Mono', monospace", fontSize: "0.72rem" }}>
              <label style={{ color: "var(--text-dim)" }}>radius (&Prime;)
                <input value={xmRadius} onChange={e => setXmRadius(e.target.value)} inputMode="decimal"
                  style={{ width: "58px", marginLeft: "6px", background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: "4px", padding: "3px 6px", fontFamily: "inherit", fontSize: "0.72rem" }} />
              </label>
              <label className="mono" style={{ color: "var(--accent)", cursor: "pointer" }}>
                ↑ load file
                <input type="file" accept=".txt,.csv,.dat,.tsv" onChange={onXmFile} style={{ display: "none" }} />
              </label>
              <button onClick={runXmatch} disabled={!xmText.trim()}
                style={{ background: xmText.trim() ? "linear-gradient(135deg, var(--purple-mid), var(--lavender))" : "var(--bg-card2)", color: xmText.trim() ? "var(--text)" : "var(--text-dim)", border: "none", borderRadius: "4px", padding: "6px 14px", cursor: xmText.trim() ? "pointer" : "not-allowed", fontFamily: "inherit", fontSize: "0.74rem" }}>
                cross-match
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="m-split" style={{ display: "grid", gridTemplateColumns: `${tableW}px 14px minmax(0, 1fr)`, gap: "0.4rem", alignItems: "start" }}>
        {/* sortable queue table */}
        <div className="card" style={{ padding: 0, maxHeight: "calc(100vh - 170px)", overflow: "auto", position: "sticky", top: "84px" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "'Space Mono', monospace", fontSize: "0.72rem" }}>
            <thead style={{ position: "sticky", top: 0, background: "var(--bg)", zIndex: 1 }}>
              <tr>
                {xm && <th title="in upload list" style={{ padding: "7px 5px", textAlign: "center", color: "var(--text-muted)", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" }}>⊕</th>}
                {([["", "decision"], ["field", "field"], ["ID", "id"], ["RA", "ra"], ["Dec", "dec"], ["z_a", "za"], ["M_UV", "mabs"], [REF_LABEL.m277, "m277"], [REF_LABEL.m444, "m444"], ["M*", "mstar"], ["wt", "weight"], ["edited", "edited"]] as [string, SortKey][]).map(([label, key]) => (
                  <th key={key} onClick={() => toggleSort(key)}
                    style={{ padding: "7px 7px", textAlign: key === "decision" ? "center" : key === "field" ? "left" : "right", color: sortKey === key ? "var(--accent)" : "var(--text-muted)", cursor: "pointer", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap", userSelect: "none" }}>
                    {label}{sortKey === key ? (sortDir === 1 ? " ▲" : " ▼") : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows == null && <tr><td colSpan={12 + (xm ? 1 : 0)} style={{ padding: "1.5rem", textAlign: "center", color: "var(--text-dim)" }}>loading…</td></tr>}
              {rows && view.length === 0 && <tr><td colSpan={12 + (xm ? 1 : 0)} style={{ padding: "1.5rem", textAlign: "center", color: "var(--text-muted)" }}>No sources in this saved query.</td></tr>}
              {rows && view.length > 0 && shown.length === 0 && <tr><td colSpan={12 + (xm ? 1 : 0)} style={{ padding: "1.5rem", textAlign: "center", color: "var(--text-muted)" }}>No sources {xmFilter === "in" ? "matched in the upload list" : "outside the upload list"}.</td></tr>}
              {shown.map(r => {
                const active = rowKey(r) === selKey;
                return (
                  <tr key={rowKey(r)} onClick={() => setSelKey(rowKey(r))}
                    style={{ cursor: "pointer", background: active ? "rgba(196,144,216,0.16)" : "transparent", borderLeft: active ? "2px solid var(--accent)" : "2px solid transparent" }}>
                    {xm && <td style={{ padding: "5px 5px", textAlign: "center" }}>{xm.matched.has(rowKey(r)) ? <span title="in upload list" style={{ color: "#56c7d6", fontWeight: 700 }}>⊕</span> : <span style={{ color: "var(--text-dim)", opacity: 0.4 }}>·</span>}</td>}
                    <td style={{ padding: "5px 7px", textAlign: "center" }}>
                      <span title={r.decision} style={{ display: "inline-block", width: "9px", height: "9px", borderRadius: "50%", background: decColor(r.decision), verticalAlign: "middle" }} />
                    </td>
                    <td style={{ padding: "5px 7px", textAlign: "left", color: "var(--text-muted)", whiteSpace: "nowrap" }}>{r.field}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--accent)", fontWeight: 700, whiteSpace: "nowrap" }}>
                      {(() => { const l = labelFor(r.field, r.id); return l ? <><LabelChip label={l} />{" "}</> : null; })()}
                      {r.notes ? <span title={r.notes} style={{ color: "var(--accent2)", fontWeight: 400 }}>✎ </span> : null}
                      {r.id}
                    </td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-muted)" }}>{fmt(r.ra, 5)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-muted)" }}>{fmt(r.dec, 5)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text)" }}>{fmt(r.za)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-muted)" }}>{fmt(r.mabs)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-muted)" }}>{fmt(r.m277)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-muted)" }}>{fmt(r.m444)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-muted)" }}>{fmt(r.mstar)}</td>
                    <td style={{ padding: "5px 7px", textAlign: "right", color: r.weight != null ? "var(--accent2)" : "var(--text-dim)" }}>{r.weight != null ? String(r.weight) : ""}</td>
                    <td title={r.editedAt ? `last change by ${r.editedBy ?? "?"} at ${new Date(r.editedAt).toLocaleString()}` : undefined}
                      style={{ padding: "5px 7px", textAlign: "right", color: "var(--text-dim)", whiteSpace: "nowrap", fontSize: "0.66rem" }}>
                      {r.editedAt ? `${shortEmail(r.editedBy)} · ${shortWhen(r.editedAt)}` : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <SplitHandle width={tableW} onChange={setTableW} onReset={resetTableW} height="calc(100vh - 170px)" />

        {/* card + decision bar */}
        <div style={{ minWidth: 0 }}>
          {sel && (
            <div className="card" style={{ padding: "0.7rem 1rem", marginBottom: "10px", position: "sticky", top: "84px", zIndex: 2 }}>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                <span className="mono" style={{ fontSize: "0.8rem", color: "var(--accent)", fontWeight: 700, marginRight: "6px" }}>{sel.field} · ID {sel.id}</span>
                {DECS.map(d => (
                  <button key={d.key} onClick={() => decide(d.key)}
                    style={{ background: sel.decision === d.key ? d.color : "transparent", color: sel.decision === d.key ? "#0d0a1a" : d.color, border: `1px solid ${d.color}`, borderRadius: "5px", padding: "5px 12px", cursor: "pointer", fontFamily: "'Space Mono', monospace", fontSize: "0.78rem", fontWeight: sel.decision === d.key ? 700 : 400 }}>
                    {d.label} <span style={{ opacity: 0.6 }}>{d.hot}</span>
                  </button>
                ))}
                <label className="mono" title={weightColumn === false ? "weights need supabase/query_weight.sql to be run" : "user-defined weight, e.g. MSA priority — Enter or click away to save; empty clears it"}
                  style={{ fontSize: "0.74rem", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px", marginLeft: "4px" }}>
                  weight
                  <input value={weightDraft} onChange={e => { setWeightDraft(e.target.value); setWeightBad(false); }}
                    onFocus={() => { weightFocus.current = true; }} onBlur={() => { weightFocus.current = false; commitWeight(); }} onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    disabled={weightColumn === false} inputMode="decimal" placeholder="—"
                    style={{ width: "62px", background: "var(--bg)", color: "var(--text)", border: `1px solid ${weightBad ? "var(--red)" : "var(--border-bright)"}`, borderRadius: "4px", padding: "4px 6px", fontFamily: "inherit", fontSize: "0.74rem" }} />
                </label>
                {sel.editedAt && (
                  <span className="mono" title={new Date(sel.editedAt).toLocaleString()} style={{ fontSize: "0.68rem", color: "var(--text-dim)" }}>
                    last change: {sel.editedBy ?? "?"} · {shortWhen(sel.editedAt)}
                  </span>
                )}
              </div>
              <textarea
                value={sel.notes}
                onChange={e => editNotes(e.target.value)}
                onBlur={flushNotes}
                placeholder={isShared ? "notes — shared with everyone on this query (saved automatically)…" : "notes (saved automatically)…"}
                rows={2}
                style={{
                  width: "100%", marginTop: "8px", background: "var(--bg)", border: "1px solid var(--border-bright)", borderRadius: "5px",
                  color: "var(--text)", fontFamily: "'Space Mono', monospace", fontSize: "0.76rem", padding: "6px 8px", resize: "vertical",
                }} />
              {sel.notesAt && (
                <div className="mono" title={new Date(sel.notesAt).toLocaleString()} style={{ fontSize: "0.64rem", color: "var(--text-dim)", marginTop: "2px" }}>
                  notes last edited by {sel.notesBy ?? "?"} · {shortWhen(sel.notesAt)}
                </div>
              )}
            </div>
          )}
          {card === "loading" && <div className="card" style={{ padding: "1.5rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", fontSize: "0.8rem" }}>loading card…</div>}
          {card === "notfound" && <div className="card" style={{ padding: "1.5rem", color: "var(--text-muted)", fontSize: "0.82rem" }}>No card available for this source.</div>}
          {card == null && !sel && <div className="card" style={{ padding: "1.5rem", color: "var(--text-muted)", fontSize: "0.82rem" }}>Select a source to inspect.</div>}
          {card && card !== "loading" && card !== "notfound" && <InspectCard src={card} />}
        </div>
      </div>
    </main>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <main style={{ padding: "4rem 2rem", textAlign: "center", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace", fontSize: "0.9rem" }}>{children}</main>;
}
