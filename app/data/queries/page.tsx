"use client";
// "My Queries" — each logged-in user's saved queries (public.saved_queries) plus the ones other
// users have SHARED with them (public.query_members, 2026-12-04). From here they open a query's
// inspector (Keep / Undecided / Remove + notes, written to public.query_inspections): ONE shared
// set of decisions per query, edited by the owner and every collaborator (latest edit wins).
// NONE of this touches the catalog `selected` flag. The owner shares by email (share_query RPC),
// removes collaborators, renames and deletes; collaborators can open, edit decisions/notes and
// leave. The route is gated to "general"+ in lib/roles.ts; this page also self-checks the session.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import { supabase, type SavedQuery, type QueryMember } from "@/lib/supabase";
import { downloadQueryTable } from "./queryTable";
import { IS_ROMAN, sidePath } from "@/lib/site";
import { isRomanQuery } from "@/lib/catalogVersion";

type Prog = { keep: number; remove: number; undecided: number; total: number };
type Row = SavedQuery & { id: string; created_at: string; _prog?: Prog; _members?: QueryMember[]; _sharedBy?: string | null };
const EMPTY: Prog = { keep: 0, remove: 0, undecided: 0, total: 0 };

// Link to re-open a saved query in Search (edit / re-run). Query-mode queries round-trip via
// the existing ?q= contract (Search seeds the box + auto-runs). Special modes (by-name/id/coord/
// map, stored as "[mode]") have no runnable expression → just open Search.
const searchHref = (q: { where_expr?: string | null }) =>
  q.where_expr && !q.where_expr.startsWith("[")
    ? sidePath(`/data/search?q=${encodeURIComponent(q.where_expr)}`)
    : sidePath("/data/search");
// Each side lists only its own queries: Roman queries (any Roman field) on /roman/queries, the rest here.
const onThisSide = (q: { fields?: string[] | null }) => isRomanQuery(q.fields) === IS_ROMAN;

export default function MyQueriesPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setChecking(false); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const [rows, setRows] = useState<Row[] | null>(null);
  const [shared, setShared] = useState<Row[]>([]);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    if (!session) return;
    setErr("");
    const me = session.user.id;
    // Filter to OWN rows explicitly: RLS lets members (and admin) read other people's queries too.
    // Admin sees all under /data/admin → User Queries.
    const { data, error } = await supabase.from("saved_queries")
      .select("id,user_id,name,fields,where_expr,catalog_version,n_results,created_at")
      .eq("user_id", me)
      .order("created_at", { ascending: false });
    if (error) { setErr(error.message); setRows([]); return; }
    const own = ((data ?? []) as Row[]).filter(onThisSide);
    setRows(own);     // show the query cards immediately; sharing + progress fill in a beat later

    // Memberships visible to me: my own (queries shared WITH me) + the members of my queries.
    // (Admin RLS returns every row → filter both sides explicitly.) Absent table = SQL not run yet.
    const ownIds = new Set(own.map(q => q.id));
    const mem = await supabase.from("query_members").select("query_id,user_id,email,added_by_email,created_at");
    const members = (mem.error ? [] : (mem.data ?? [])) as QueryMember[];
    const byQ = new Map<string, QueryMember[]>();
    for (const m of members) if (ownIds.has(m.query_id)) (byQ.get(m.query_id) ?? byQ.set(m.query_id, []).get(m.query_id)!).push(m);
    const mine = members.filter(m => m.user_id === me && !ownIds.has(m.query_id));
    let sh: Row[] = [];
    if (mine.length) {
      const sq = await supabase.from("saved_queries")
        .select("id,user_id,name,fields,where_expr,catalog_version,n_results,created_at")
        .in("id", mine.map(m => m.query_id))
        .order("created_at", { ascending: false });
      const by = new Map(mine.map(m => [m.query_id, m.added_by_email ?? null]));
      sh = ((sq.data ?? []) as Row[]).filter(onThisSide).map(q => ({ ...q, _sharedBy: by.get(q.id) ?? null }));
    }

    // Decision progress for ALL these queries in ONE fetch (was an N+1 — keep it aggregated),
    // keyed by query_id: decisions are shared, so count everyone's rows on each query.
    const allIds = [...own.map(q => q.id), ...sh.map(q => q.id)];
    const prog = new Map<string, Prog>();
    if (allIds.length) {
      const { data: dec } = await supabase.from("query_inspections")
        .select("query_id,decision").in("query_id", allIds);
      for (const x of (dec ?? []) as { query_id: string; decision: string }[]) {
        if (x.decision === "not_inspected") continue;
        const c = prog.get(x.query_id) ?? { ...EMPTY };
        c.total++;
        if (x.decision === "keep") c.keep++; else if (x.decision === "remove") c.remove++;
        else if (x.decision === "undecided") c.undecided++;
        prog.set(x.query_id, c);
      }
    }
    setRows(own.map(q => ({ ...q, _prog: prog.get(q.id) ?? EMPTY, _members: byQ.get(q.id) ?? [] })));
    setShared(sh.map(q => ({ ...q, _prog: prog.get(q.id) ?? EMPTY })));
  }, [session]);
  useEffect(() => { if (session) load(); }, [session, load]);

  async function rename(q: Row) {
    const name = window.prompt("Rename this query:", q.name);
    if (!name || name === q.name) return;
    const { error } = await supabase.from("saved_queries").update({ name }).eq("id", q.id);
    if (error) { window.alert("Rename failed: " + error.message); return; }
    load();
  }
  async function del(q: Row) {
    const n = q._members?.length ?? 0;
    if (!window.confirm(`Delete "${q.name}"? This also removes its Keep/Remove decisions and notes${n ? ` — for the ${n} collaborator${n === 1 ? "" : "s"} it is shared with too` : ""}. (The catalog is unaffected.)`)) return;
    const { error } = await supabase.from("saved_queries").delete().eq("id", q.id);
    if (error) { window.alert("Delete failed: " + error.message); return; }
    load();
  }
  async function leave(q: Row) {
    if (!session || !window.confirm(`Leave "${q.name}"? It will no longer appear here (the owner can share it again).`)) return;
    const { error } = await supabase.from("query_members").delete().eq("query_id", q.id).eq("user_id", session.user.id);
    if (error) { window.alert("Leave failed: " + error.message); return; }
    load();
  }

  if (checking) return <Centered>Checking session…</Centered>;
  if (!session) return <Centered>Please sign in (Access Data) to see your saved queries.</Centered>;

  return (
    <main className="m-main" style={{ padding: "3rem 2rem", maxWidth: "920px", margin: "0 auto" }}>
      <div style={{ marginBottom: "1.5rem" }}>
        <h1 className="page-title" style={{ fontSize: "2rem", color: "var(--text)", marginBottom: "8px" }}>My Queries</h1>
        <p style={{ color: "var(--text-muted)", fontSize: "0.92rem", lineHeight: 1.6 }}>
          {IS_ROMAN ? "Roman queries" : "Queries"} you&apos;ve saved from the <Link href={sidePath("/data/search")} className="mono" style={{ color: "var(--accent)" }}>Search</Link> page.
          Open one to inspect its sources — mark each <b style={{ color: "var(--green)" }}>Keep</b> /{" "}
          <b style={{ color: "var(--amber)" }}>Undecided</b> / <b style={{ color: "var(--red)" }}>Remove</b> and add notes.
          You can <b>share</b> a query with collaborators (by their UNICORN account email): everyone on it edits the same
          decisions and notes. None of this <b>ever changes the catalog</b> or the selected sample.
        </p>
      </div>

      {err && <div className="mono" style={{ color: "var(--red)", fontSize: "0.8rem", marginBottom: "1rem" }}>{err}</div>}
      {rows == null && <div style={{ color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", fontSize: "0.85rem" }}>loading…</div>}
      {rows && rows.length === 0 && (
        <div className="card" style={{ padding: "1.5rem", borderLeft: "3px solid var(--purple)", background: "rgba(142,107,184,0.05)" }}>
          <p style={{ fontSize: "0.9rem", color: "var(--text-muted)" }}>
            No saved {IS_ROMAN ? "Roman " : ""}queries yet. Run a query on the <Link href={sidePath("/data/search")} style={{ color: "var(--accent)" }}>Search</Link> page
            and click <span className="mono" style={{ color: "var(--amber)" }}>★ save query</span>.
          </p>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        {rows?.map(q => <QueryCard key={q.id} q={q} owner onRename={rename} onDelete={del} onChanged={load} />)}
      </div>

      {shared.length > 0 && (
        <>
          <h2 className="page-title" style={{ fontSize: "1.25rem", color: "var(--text)", margin: "2.2rem 0 0.4rem" }}>Shared with me</h2>
          <p style={{ color: "var(--text-muted)", fontSize: "0.82rem", marginBottom: "10px" }}>
            Queries other users shared with you. You edit the same decisions and notes as the owner and the other collaborators.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {shared.map(q => <QueryCard key={q.id} q={q} owner={false} onLeave={leave} onChanged={load} />)}
          </div>
        </>
      )}
    </main>
  );
}

function QueryCard({ q, owner, onRename, onDelete, onLeave, onChanged }: {
  q: Row; owner: boolean;
  onRename?: (q: Row) => void; onDelete?: (q: Row) => void; onLeave?: (q: Row) => void; onChanged: () => void;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const [dl, setDl] = useState<string>("");        // download progress ("" = idle)
  const [dlNote, setDlNote] = useState<string>("");
  async function download() {
    if (dl) return;
    setDlNote(""); setDl("starting…");
    try { setDlNote(await downloadQueryTable(q.id, q.name, m => setDl(m))); }
    catch (e) { setDlNote(`download failed: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setDl(""); }
  }
  const nMem = q._members?.length ?? 0;
  const btn: React.CSSProperties = { background: "none", border: "none", color: "var(--text-dim)", fontSize: "0.72rem", cursor: "pointer" };
  return (
    <div className="card" style={{ padding: "1.1rem 1.4rem", borderLeft: `3px solid ${owner ? "var(--accent)" : "var(--accent2)"}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "8px" }}>
        <span style={{ fontFamily: "var(--serif)", fontSize: "1.1rem", fontWeight: 600, color: "var(--text)" }}>{q.name}</span>
        <span className="mono" style={{ fontSize: "0.68rem", color: "var(--text-dim)" }}>
          v{q.catalog_version} · {(q.n_results ?? 0).toLocaleString()} sources · {q.created_at.slice(0, 10)}
        </span>
      </div>
      {!owner && (
        <div className="mono" style={{ fontSize: "0.7rem", color: "var(--accent2)", marginTop: "4px" }}>
          shared by {q._sharedBy ?? "the owner"}
        </div>
      )}
      {q.where_expr && (
        <div className="mono" style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginTop: "5px", wordBreak: "break-word" }}>
          {q.where_expr}{q.fields?.length ? `  ·  ${q.fields.join(", ")}` : ""}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap", marginTop: "10px" }}>
        <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)" }}>
          inspected {q._prog?.total ?? 0}/{(q.n_results ?? 0).toLocaleString()}
          {q._prog && q._prog.total > 0 && (
            <>  ·  <span style={{ color: "var(--green)" }}>{q._prog.keep} keep</span>
            {" "}· <span style={{ color: "var(--amber)" }}>{q._prog.undecided} und.</span>
            {" "}· <span style={{ color: "var(--red)" }}>{q._prog.remove} rem.</span></>
          )}
          {owner && nMem > 0 && <>  ·  <span style={{ color: "var(--accent2)" }}>shared with {nMem}</span></>}
        </span>
        <span style={{ flex: 1 }} />
        <Link href={sidePath(`/data/queries/inspect?id=${q.id}`)} className="mono"
          style={{ textDecoration: "none", background: "var(--accent-dim)", color: "var(--accent)", border: "1px solid rgba(196,144,216,0.35)", borderRadius: "5px", padding: "5px 14px", fontSize: "0.76rem" }}>
          inspect →
        </Link>
        <Link href={searchHref(q)} className="mono" title="Open this query in Search to edit or re-run it"
          style={{ textDecoration: "none", color: "var(--text-dim)", fontSize: "0.72rem" }}>↻ rerun</Link>
        <button onClick={download} disabled={!!dl} className="mono"
          title="Download a CSV of this query's sources: catalog columns, the shared decision / weight / notes, and (≤2,000 sources) every band's flux + error"
          style={{ ...btn, color: dl ? "var(--text-dim)" : "var(--accent)" }}>{dl ? `⬇ ${dl}` : "⬇ table"}</button>
        {owner && <button onClick={() => setShareOpen(o => !o)} className="mono" style={{ ...btn, color: shareOpen ? "var(--accent)" : btn.color }}>share{nMem ? ` (${nMem})` : ""}</button>}
        {owner && <button onClick={() => onRename?.(q)} className="mono" style={btn}>rename</button>}
        {owner && <button onClick={() => onDelete?.(q)} className="mono" style={btn}>delete</button>}
        {!owner && <button onClick={() => onLeave?.(q)} className="mono" style={btn}>leave</button>}
      </div>
      {dlNote && <div className="mono" style={{ fontSize: "0.68rem", color: dlNote.startsWith("download failed") ? "var(--red)" : "var(--amber)", marginTop: "6px" }}>{dlNote}</div>}
      {owner && shareOpen && <SharePanel q={q} onChanged={onChanged} />}
    </div>
  );
}

// Owner-only: add collaborators by account email (share_query RPC looks the account up and checks
// it is approved) and remove them (RLS: the owner may delete the query's member rows).
function SharePanel({ q, onChanged }: { q: Row; onChanged: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const add = async () => {
    const e = email.trim();
    if (!e) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc("share_query", { qid: q.id, member_email: e });
    setBusy(false);
    if (error) { setMsg({ ok: false, text: error.message }); return; }
    setMsg({ ok: true, text: `shared with ${e}` }); setEmail("");
    onChanged();
  };
  const remove = async (m: QueryMember) => {
    if (!window.confirm(`Stop sharing "${q.name}" with ${m.email ?? "this user"}? Their past decisions and notes stay on the query.`)) return;
    const { error } = await supabase.from("query_members").delete().eq("query_id", q.id).eq("user_id", m.user_id);
    if (error) { setMsg({ ok: false, text: error.message }); return; }
    onChanged();
  };
  return (
    <div className="mono" style={{ marginTop: "12px", padding: "10px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "0.74rem" }}>
      <div style={{ color: "var(--text-muted)", marginBottom: "8px" }}>
        Collaborators see this query under <i>Shared with me</i> and edit the same Keep/Undecided/Remove decisions and notes.
        They can&apos;t rename or delete it.
      </div>
      {(q._members ?? []).length === 0 && <div style={{ color: "var(--text-dim)", marginBottom: "8px" }}>Not shared with anyone yet.</div>}
      {(q._members ?? []).map(m => (
        <div key={m.user_id} style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "5px" }}>
          <span style={{ color: "var(--text)" }}>{m.email ?? m.user_id.slice(0, 8) + "…"}</span>
          <span style={{ color: "var(--text-dim)", fontSize: "0.66rem" }}>since {(m.created_at ?? "").slice(0, 10)}</span>
          <button onClick={() => remove(m)} title="Remove this collaborator"
            style={{ background: "none", border: "none", color: "var(--red)", cursor: "pointer", fontSize: "0.72rem", fontFamily: "inherit" }}>remove ✕</button>
        </div>
      ))}
      <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginTop: "6px" }}>
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={e => e.key === "Enter" && add()}
          placeholder="collaborator's account email"
          style={{ flex: "1 1 220px", background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border-bright)", borderRadius: "4px", padding: "5px 8px", fontFamily: "inherit", fontSize: "0.74rem" }} />
        <button onClick={add} disabled={busy || !email.trim()}
          style={{ background: "var(--accent-dim)", color: "var(--accent)", border: "1px solid rgba(196,144,216,0.35)", borderRadius: "4px", padding: "5px 12px", cursor: busy ? "wait" : "pointer", fontFamily: "inherit", fontSize: "0.74rem" }}>
          {busy ? "sharing…" : "share"}
        </button>
        {msg && <span style={{ color: msg.ok ? "var(--green)" : "var(--red)" }}>{msg.text}</span>}
      </div>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main style={{ padding: "4rem 2rem", textAlign: "center", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace", fontSize: "0.9rem" }}>
      {children}
    </main>
  );
}
