"use client";
// Admin approval page. Admin-only (the layout also gates /data/admin to admins, but we
// re-check here as the inner guard). Lists every public.profiles row — pending first —
// and lets the owner set each user's role via the admin-only approve_user RPC:
//   Approve → general · Grant key · Set pending
// The site-owner has role='admin' and reaches this via the Admin nav link.
import { Fragment, useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useProfile, type Role } from "@/lib/roles";
import { ACCESS_KEYS, DEFAULT_ACCESS } from "@/lib/access";

type Profile = {
  user_id: string;
  email: string | null;
  role: Role;
  justification: string | null;
  created_at: string;
  access?: string[] | null;     // access keys (supabase/access_keys.sql); merged in by load()
  // Activity fields — present only when the admin_user_activity RPC is installed (supabase/usage.sql).
  last_sign_in_at?: string | null;
  n_events?: number | null;
  last_event_at?: string | null;
  n_inspections?: number | null;
  // From admin_user_activity2 (supabase/activity_v2.sql).
  first_name?: string | null;
  last_name?: string | null;
  n_7d?: number | null;
  n_30d?: number | null;
  active_days_30d?: number | null;
  by_type?: Record<string, number> | null;
};
type UsageEvent = { event: string; meta: Record<string, unknown> | null; created_at: string };
type SortKey = "default" | "first" | "last_name" | "email" | "role" | "joined" | "last" | "activity";

function lastActiveOf(p: Profile): string | null {
  const a = p.last_event_at ?? null, b = p.last_sign_in_at ?? null;
  return a && b ? (a > b ? a : b) : (a ?? b);
}
function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}
// Sort comparator per column; empty values always sink to the bottom.
function cmpRows(key: SortKey, a: Profile, b: Profile): number {
  const str = (x?: string | null, y?: string | null) => (x || "\uffff").localeCompare(y || "\uffff", undefined, { sensitivity: "base" });
  switch (key) {
    case "first": return str(a.first_name, b.first_name) || str(a.last_name, b.last_name);
    case "last_name": return str(a.last_name, b.last_name) || str(a.first_name, b.first_name);
    case "email": return str(a.email, b.email);
    case "role": return (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9);
    case "joined": return (b.created_at ?? "").localeCompare(a.created_at ?? "");
    case "last": return (lastActiveOf(b) ?? "").localeCompare(lastActiveOf(a) ?? "");
    case "activity": return ((b.n_30d ?? b.n_events ?? 0) - (a.n_30d ?? a.n_events ?? 0)) || ((b.n_events ?? 0) - (a.n_events ?? 0));
    default: {
      const ra = ROLE_ORDER[a.role] ?? 9, rb = ROLE_ORDER[b.role] ?? 9;
      return ra !== rb ? ra - rb : (b.created_at ?? "").localeCompare(a.created_at ?? "");
    }
  }
}

// pending first, then the rest by newest-registered.
const ROLE_ORDER: Record<string, number> = { pending: 0, general: 1, key: 2, admin: 3 };

export default function AdminPage() {
  const { role, loading } = useProfile();
  const [rows, setRows] = useState<Profile[] | null>(null);
  const [err, setErr]   = useState("");
  const [busy, setBusy] = useState<string | null>(null); // user_id currently updating
  const [openJust, setOpenJust] = useState<Set<string>>(new Set()); // rows with justification expanded
  const toggleSet = (set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) =>
    set(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const [openAct, setOpenAct] = useState<Set<string>>(new Set());   // rows with activity detail expanded
  const [userEvents, setUserEvents] = useState<Record<string, UsageEvent[] | "error" | undefined>>({});
  const toggleAct = (id: string) => {
    toggleSet(setOpenAct, id);
    if (userEvents[id] === undefined)
      supabase.rpc("admin_user_events", { target: id, lim: 100 }).then(r =>
        setUserEvents(m => ({ ...m, [id]: r.error ? "error" : (r.data as UsageEvent[]) })));
  };
  // Column sort: click a header to sort by it, again to reverse. "default" = pending first, then newest.
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "default", dir: 1 });
  const onSort = (key: SortKey) => setSort(s => (s.key === key ? { key, dir: (-s.dir) as 1 | -1 } : { key, dir: 1 }));
  const [editName, setEditName] = useState<string | null>(null);
  const [nameErr, setNameErr] = useState("");
  const [hasActivity2, setHasActivity2] = useState(false);

  const [hasActivity, setHasActivity] = useState(false);
  const [hasAccessCol, setHasAccessCol] = useState(true);   // false until access_keys.sql is run
  // Per-day site activity (visits / searches / active users), from admin_daily_activity RPC.
  type DailyRow = { day: string; n_visits: number; n_searches: number; n_downloads: number; n_active_users: number; n_pages?: number; n_cards?: number; n_events?: number };
  const [daily, setDaily] = useState<DailyRow[] | null>(null);
  // Admin view of ALL users' saved queries (the admin RLS policy lets us read everyone's).
  type UQRow = { id: string; user_id: string; name: string; where_expr: string | null; catalog_version: string; n_results: number | null; created_at: string; email: string; n_inspected: number; shared: string[] };
  const [uq, setUq] = useState<UQRow[] | null>(null);
  const load = useCallback(async () => {
    setErr("");
    // Daily activity rollup (best-effort; null if the RPC isn't installed yet).
    // v2 (activity_v2.sql) adds a per-event-type breakdown; fall back to the v1 rollup.
    supabase.rpc("admin_daily_activity2", { days: 30 }).then(async r2 => {
      if (!r2.error && r2.data) {
        type D2 = { day: string; by_type: Record<string, number>; n_events: number; n_active_users: number };
        setDaily((r2.data as D2[]).map(d => ({
          day: d.day, n_visits: d.by_type.visit ?? 0, n_searches: d.by_type.search ?? 0, n_downloads: d.by_type.download ?? 0,
          n_pages: d.by_type.page ?? 0, n_cards: d.by_type.card ?? 0, n_events: d.n_events, n_active_users: d.n_active_users,
        })));
        return;
      }
      const r = await supabase.rpc("admin_daily_activity", { days: 30 });
      setDaily(!r.error && r.data ? (r.data as DailyRow[]) : null);
    }, () => setDaily(null));
    // Prefer the enriched activity rollup (last sign-in + per-user counts); fall back to the plain
    // profiles select if the RPC isn't installed yet (supabase/usage.sql not run).
    const rpc2 = await supabase.rpc("admin_user_activity2");
    const rpc = rpc2.error ? await supabase.rpc("admin_user_activity") : rpc2;
    setHasActivity2(!rpc2.error);
    let data = rpc.data as Profile[] | null;
    if (!rpc.error && data) { setHasActivity(true); }
    else {
      setHasActivity(false);
      const sel = await supabase.from("profiles").select("user_id, email, role, justification, created_at");
      if (sel.error) { setErr(sel.error.message); return; }
      data = sel.data as Profile[];
    }
    const sorted = ([...(data ?? [])] as Profile[]).sort((a, b) => cmpRows("default", a, b));
    // Access keys: read separately (the activity RPC doesn't return them) and merge by user_id.
    const ac = await supabase.from("profiles").select("user_id, access");
    if (ac.error) setHasAccessCol(false);
    else {
      setHasAccessCol(true);
      const by = new Map((ac.data as { user_id: string; access: string[] | null }[]).map(r => [r.user_id, r.access]));
      for (const r of sorted) r.access = by.get(r.user_id) ?? null;
    }
    setRows(sorted);

    // User Queries: everyone's saved queries + a per-query decision count (joined to emails).
    const sq = await supabase.from("saved_queries")
      .select("id,user_id,name,where_expr,catalog_version,n_results,created_at")
      .order("created_at", { ascending: false });
    if (!sq.error && sq.data) {
      const [prof, qi, qm] = await Promise.all([
        supabase.from("profiles").select("user_id,email"),
        supabase.from("query_inspections").select("query_id,decision"),
        supabase.from("query_members").select("query_id,email"),   // error (table absent) → no sharing info
      ]);
      const sharedBy = new Map<string, string[]>();
      for (const m of (qm.error ? [] : qm.data ?? []) as { query_id: string; email: string | null }[])
        (sharedBy.get(m.query_id) ?? sharedBy.set(m.query_id, []).get(m.query_id)!).push(m.email ?? "?");
      const emailBy = new Map<string, string>();
      for (const p of (prof.data ?? []) as { user_id: string; email: string | null }[]) emailBy.set(p.user_id, p.email ?? "");
      const cntBy = new Map<string, number>();
      for (const d of (qi.data ?? []) as { query_id: string; decision: string }[])
        if (d.decision !== "not_inspected") cntBy.set(d.query_id, (cntBy.get(d.query_id) ?? 0) + 1);
      setUq((sq.data as Omit<UQRow, "email" | "n_inspected" | "shared">[]).map(q => ({
        ...q, email: emailBy.get(q.user_id) || q.user_id.slice(0, 8) + "…", n_inspected: cntBy.get(q.id) ?? 0,
        shared: sharedBy.get(q.id) ?? [],
      })));
    } else setUq([]);
  }, []);

  useEffect(() => { if (role === "admin") load(); }, [role, load]);

  const setRole = async (target: string, new_role: Role, email?: string | null, wasPending?: boolean) => {
    setBusy(target); setErr("");
    const { error } = await supabase.rpc("approve_user", { target, new_role });
    setBusy(null);
    if (error) { setErr(`Update failed: ${error.message}`); return; }
    // On the pending → approved transition, send the user a "you're in" email (best-effort;
    // notify-approved verifies the caller is an admin server-side, so it can't be abused).
    if (wasPending && new_role !== "pending" && email) {
      supabase.functions.invoke("notify-approved", { body: { email } }).catch(() => { /* email is best-effort */ });
    }
    load();
  };

  const saveName = async (target: string, first: string, last: string) => {
    setEditName(null); setNameErr("");
    const { error } = await supabase.rpc("set_profile_name", { target, first, last });
    if (error) { setNameErr(`Name not saved: ${error.message}${/function|schema cache/i.test(error.message) ? " — run supabase/activity_v2.sql" : ""}`); return; }
    const f = first.trim() || null, l = last.trim() || null;
    setRows(rs => rs?.map(r => r.user_id === target ? { ...r, first_name: f, last_name: l } : r) ?? rs);
  };
  const sortedRows = rows ? [...rows].sort((a, b) => sort.dir * cmpRows(sort.key, a, b)) : null;
  const nCols = 7 + (hasActivity ? 2 : 0) + 1;

  // Toggle one access key for a user (admin-only set_access RPC replaces the whole list).
  const toggleKey = async (p: Profile, key: string) => {
    const cur = p.access ?? [...DEFAULT_ACCESS];
    const next = cur.includes(key) ? cur.filter(k => k !== key) : [...cur, key];
    setBusy(p.user_id); setErr("");
    const { error } = await supabase.rpc("set_access", { target: p.user_id, keys: next });
    setBusy(null);
    if (error) { setErr(`Access update failed: ${error.message}`); return; }
    setRows(rs => rs?.map(r => r.user_id === p.user_id ? { ...r, access: next } : r) ?? rs);
  };

  // Reject / delete a request outright — removes the auth user (cascades to the profile), so the
  // row disappears and they'd have to register again. Uses the admin-only delete_user RPC.
  const deleteReq = async (target: string, email?: string | null) => {
    if (!window.confirm(`Reject and permanently delete this request${email ? ` (${email})` : ""}? They can register again later.`)) return;
    setBusy(target); setErr("");
    const { error } = await supabase.rpc("delete_user", { target });
    setBusy(null);
    if (error) { setErr(`Delete failed: ${error.message}`); return; }
    load();
  };

  if (loading) return <Centered>Checking access…</Centered>;
  if (role !== "admin") return <Centered>Not authorized.</Centered>;

  return (
    <main style={{ maxWidth: "1400px", margin: "0 auto", padding: "2rem 14px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.5rem", flexWrap: "wrap", gap: "8px" }}>
        <div>
          <h1 className="page-title" style={{ fontSize: "1.7rem", color: "var(--text)", marginBottom: "2px" }}>
            Access requests
          </h1>
          <p style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>
            {rows == null ? "loading…" : `${rows.length} account${rows.length === 1 ? "" : "s"}`}
            {" · "}Approve grants access; pending accounts see only the public pages.
          </p>
        </div>
        <button onClick={() => load()} className="mono" style={btn("var(--accent2)")}>↻ refresh</button>
      </div>

      {err && <div className="mono" style={{ color: "var(--red)", fontSize: "0.8rem", marginBottom: "1rem" }}>{err}</div>}

      {/* Summary: account totals + how many were active recently (a sign-in or any tracked action). */}
      {rows && rows.length > 0 && (() => {
        const now = Date.now(), within = (d: number) => (p: Profile) => {
          const t = lastActiveOf(p); return !!t && now - new Date(t).getTime() <= d * 86400e3;
        };
        const stats: [string, number, string?][] = [
          ["total users", rows.length],
          ["active, last 30 days", rows.filter(within(30)).length, "signed in or did anything tracked in the last 30 days"],
          ["active, last 7 days", rows.filter(within(7)).length],
          ["joined, last 30 days", rows.filter(p => p.created_at && now - new Date(p.created_at).getTime() <= 30 * 86400e3).length],
          ["pending requests", rows.filter(p => p.role === "pending").length],
        ];
        return (
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "1.25rem" }}>
            {stats.map(([label, n, title]) => (
              <div key={label} className="card" title={title} style={{ padding: "0.7rem 1.1rem", minWidth: 150 }}>
                <div style={{ fontSize: "1.6rem", fontWeight: 700, color: label === "pending requests" && n > 0 ? "var(--accent2)" : "var(--text)", fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>{n}</div>
                <div className="mono" style={{ fontSize: "0.7rem", color: "var(--text-muted)", letterSpacing: "0.04em" }}>{label}</div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Daily site activity — visits + searches per day (last 30 days). Hidden until the
          admin_daily_activity RPC is installed (supabase/usage.sql). */}
      {daily && daily.length > 0 && (() => {
        const totV = daily.reduce((s, d) => s + d.n_visits, 0);
        const totS = daily.reduce((s, d) => s + d.n_searches, 0);
        const maxV = Math.max(1, ...daily.map(d => d.n_visits));
        const maxS = Math.max(1, ...daily.map(d => d.n_searches));
        const bar = (n: number, max: number, color: string) => (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 92 }}>
            <span style={{ display: "inline-block", height: 8, width: `${Math.round((n / max) * 60)}px`, minWidth: n ? 3 : 0, background: color, borderRadius: 2 }} />
            <span style={{ fontVariantNumeric: "tabular-nums" }}>{n}</span>
          </span>
        );
        return (
          <div className="card" style={{ padding: "1rem 1.2rem", marginBottom: "1.25rem" }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
              <h2 className="page-title" style={{ fontSize: "1.05rem", color: "var(--text)" }}>Daily activity</h2>
              <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
                last 30 days · {totV.toLocaleString()} visits · {totS.toLocaleString()} searches
              </span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ borderCollapse: "collapse", fontSize: "0.8rem", fontFamily: "'Space Mono', monospace", minWidth: 480 }}>
                <thead>
                  <tr style={{ textAlign: "left", color: "var(--text-dim)", fontSize: "0.68rem", letterSpacing: "0.06em" }}>
                    <th style={th}>DAY</th><th style={th}>USERS</th><th style={th}>VISITS</th><th style={th}>SEARCHES</th>
                    {daily.some(d => d.n_pages != null) && <><th style={th}>PAGES</th><th style={th}>CARDS</th></>}
                    <th style={th}>DOWNLOADS</th>
                    {daily.some(d => d.n_events != null) && <th style={th}>ALL ACTIONS</th>}
                  </tr>
                </thead>
                <tbody>
                  {daily.map(d => (
                    <tr key={d.day} style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ ...ctd, color: "var(--text-muted)" }}>{d.day}</td>
                      <td style={{ ...ctd, fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{d.n_active_users}</td>
                      <td style={ctd}>{bar(d.n_visits, maxV, "var(--accent2)")}</td>
                      <td style={ctd}>{bar(d.n_searches, maxS, "var(--accent)")}</td>
                      {daily.some(x => x.n_pages != null) && <>
                        <td style={{ ...ctd, fontVariantNumeric: "tabular-nums" }}>{d.n_pages ?? 0}</td>
                        <td style={{ ...ctd, fontVariantNumeric: "tabular-nums" }}>{d.n_cards ?? 0}</td></>}
                      <td style={{ ...ctd, fontVariantNumeric: "tabular-nums", color: "var(--text-dim)" }}>{d.n_downloads}</td>
                      {daily.some(x => x.n_events != null) && <td style={{ ...ctd, fontVariantNumeric: "tabular-nums", color: "var(--text-muted)" }}>{d.n_events ?? 0}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      <div className="card" style={{ padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", fontSize: "0.72rem", letterSpacing: "0.08em" }}>
              <SortTh k="first" label="FIRST" sort={sort} onSort={onSort} />
              <SortTh k="last_name" label="LAST" sort={sort} onSort={onSort} />
              <SortTh k="email" label="EMAIL" sort={sort} onSort={onSort} />
              <SortTh k="role" label="ROLE" sort={sort} onSort={onSort} />
              <th style={th} title="What this account sees. JWST all = every JWST collection incl. future ones; Legacy = today's fields; Roman = the Roman side.">ACCESS</th>
              <th style={th}>JUSTIFICATION</th>
              <SortTh k="joined" label="JOINED" sort={sort} onSort={onSort} />
              {hasActivity && <SortTh k="last" label="LAST ACTIVE" sort={sort} onSort={onSort} />}
              {hasActivity && <SortTh k="activity" label="ACTIVITY" sort={sort} onSort={onSort}
                title={hasActivity2 ? "Tracked actions in the last 7 / 30 days, and days active in the last 30. Click a row's value for the breakdown." : "Tracked actions (all time) · inspections"} />}
              <th style={th}>ACTIONS</th>
            </tr>
          </thead>
          <tbody>
            {sortedRows?.map(p => {
              const jOpen = openJust.has(p.user_id);
              const aOpen = openAct.has(p.user_id);
              const lastActive = lastActiveOf(p);
              return (
              <Fragment key={p.user_id}>
              <tr style={{ borderTop: "1px solid var(--border)" }}>
                {editName === p.user_id
                  ? <td colSpan={2} style={{ ...ctd, whiteSpace: "nowrap" }}>
                      <form style={{ display: "flex", gap: 4 }}
                        onSubmit={e => { e.preventDefault(); const f = e.currentTarget.elements as unknown as { first: HTMLInputElement; last: HTMLInputElement }; saveName(p.user_id, f.first.value, f.last.value); }}
                        onKeyDown={e => { if (e.key === "Escape") setEditName(null); }}>
                        <input name="first" autoFocus defaultValue={p.first_name ?? ""} placeholder="First" style={nameInput} />
                        <input name="last" defaultValue={p.last_name ?? ""} placeholder="Last" style={nameInput} />
                        <button type="submit" style={btn("var(--green)")}>save</button>
                      </form>
                    </td>
                  : <>
                      <td style={{ ...ctd, whiteSpace: "nowrap" }}>
                        <button onClick={() => setEditName(p.user_id)} title="Click to edit the name" style={nameBtn(!!p.first_name)}>
                          {p.first_name || (p.last_name ? "—" : "＋ add")}
                        </button>
                      </td>
                      <td style={{ ...ctd, whiteSpace: "nowrap" }}>
                        <button onClick={() => setEditName(p.user_id)} title="Click to edit the name" style={nameBtn(!!p.last_name)}>
                          {p.last_name || "—"}
                        </button>
                      </td>
                    </>}
                <td style={{ ...ctd, whiteSpace: "nowrap", color: "var(--text-muted)" }}>{p.email ?? <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                <td style={ctd}><RoleBadge role={p.role} /></td>
                <td style={{ ...ctd, whiteSpace: "nowrap" }}>
                  {p.role === "admin"
                    ? <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)" }}>everything</span>
                    : !hasAccessCol
                      ? <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)" }} title="Run supabase/access_keys.sql">—</span>
                      : <div style={{ display: "flex", gap: "4px", flexWrap: "nowrap" }}>
                          {ACCESS_KEYS.map(k => {
                            const on = (p.access ?? DEFAULT_ACCESS as string[]).includes(k.key);
                            const col = k.side === "roman" ? "#9d6bff" : "#f0c040";
                            return (
                              <button key={k.key} disabled={busy === p.user_id} title={k.desc}
                                onClick={() => toggleKey(p, k.key)} aria-pressed={on}
                                className="mono" style={{
                                  fontSize: "0.68rem", padding: "2px 7px", borderRadius: 999, cursor: "pointer",
                                  border: `1px solid ${col}`, background: on ? col : "transparent",
                                  color: on ? "#140d24" : col, fontWeight: on ? 700 : 400,
                                }}>{on ? "✓ " : ""}{k.label}</button>
                            );
                          })}
                        </div>}
                </td>
                <td style={{ ...ctd, maxWidth: "240px", color: "var(--text-muted)" }}>
                  {p.justification
                    ? <button onClick={() => toggleSet(setOpenJust, p.user_id)} aria-expanded={jOpen}
                        title={jOpen ? "Hide justification" : "Show full justification"}
                        style={{ display: "flex", alignItems: "baseline", gap: 6, width: "100%", maxWidth: 240, padding: 0,
                                 background: "none", border: "none", cursor: "pointer", color: "inherit", font: "inherit", textAlign: "left" }}>
                        <span style={{ color: "var(--accent)", fontSize: "0.7rem", flex: "none" }}>{jOpen ? "▾" : "▸"}</span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                          {jOpen ? <span style={{ color: "var(--text-dim)" }}>hide</span> : p.justification}
                        </span>
                      </button>
                    : <span style={{ color: "var(--text-dim)" }}>—</span>}
                </td>
                <td style={{ ...ctd, color: "var(--text-dim)", whiteSpace: "nowrap" }} className="mono">
                  {p.created_at ? new Date(p.created_at).toLocaleDateString() : "—"}
                </td>
                {hasActivity && (
                  <td style={{ ...ctd, color: "var(--text-dim)", whiteSpace: "nowrap" }} className="mono"
                    title={`last sign-in ${p.last_sign_in_at ? new Date(p.last_sign_in_at).toLocaleString() : "never"}${p.last_event_at ? ` · last tracked action ${new Date(p.last_event_at).toLocaleString()}` : ""}`}>
                    {lastActive ? ago(lastActive) : "never"}
                  </td>
                )}
                {hasActivity && (
                  <td style={{ ...ctd, whiteSpace: "nowrap", fontSize: "0.78rem" }} className="mono">
                    <button onClick={() => toggleAct(p.user_id)} aria-expanded={aOpen} disabled={!hasActivity2}
                      title={hasActivity2 ? "Show this person's activity breakdown" : undefined}
                      style={{ background: "none", border: "none", padding: 0, font: "inherit", textAlign: "left",
                               cursor: hasActivity2 ? "pointer" : "default", color: "var(--text-muted)" }}>
                      {hasActivity2
                        ? <>{hasActivity2 && <span style={{ color: "var(--accent)", fontSize: "0.7rem" }}>{aOpen ? "▾ " : "▸ "}</span>}
                            <b style={{ color: (p.n_7d ?? 0) > 0 ? "var(--text)" : "var(--text-dim)" }}>{p.n_7d ?? 0}</b> / {p.n_30d ?? 0}
                            <span style={{ color: "var(--text-dim)" }}> · {p.active_days_30d ?? 0}d · {p.n_inspections ?? 0} insp</span></>
                        : <>{(p.n_events ?? 0)} evt · {(p.n_inspections ?? 0)} insp</>}
                    </button>
                  </td>
                )}
                <td style={{ ...ctd, whiteSpace: "nowrap" }}>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "nowrap" }}>
                    <button disabled={busy === p.user_id} onClick={() => setRole(p.user_id, "general", p.email, p.role === "pending")} style={btn("var(--green)")}>Approve → general</button>
                    <button disabled={busy === p.user_id} onClick={() => setRole(p.user_id, "key", p.email, p.role === "pending")}     style={btn("var(--accent)")}>Grant key</button>
                    <button disabled={busy === p.user_id} onClick={() => setRole(p.user_id, "pending")} style={btn("var(--text-muted)")}>Set pending</button>
                    <button disabled={busy === p.user_id} onClick={() => deleteReq(p.user_id, p.email)} style={btn("var(--red)")}>Reject / delete</button>
                  </div>
                </td>
              </tr>
              {(jOpen && p.justification || aOpen) && (
                <tr>
                  <td colSpan={nCols} style={{ ...ctd, paddingTop: 0, paddingBottom: 10 }}>
                    {jOpen && p.justification && (
                      <div style={{ marginLeft: 4, marginBottom: aOpen ? 8 : 0, padding: "8px 12px", borderLeft: "2px solid var(--accent)", color: "var(--text-muted)",
                                    whiteSpace: "pre-wrap", maxWidth: 900, fontSize: "0.82rem", lineHeight: 1.45 }}>
                        {p.justification}
                      </div>
                    )}
                    {aOpen && <ActivityDetail p={p} events={userEvents[p.user_id]} />}
                  </td>
                </tr>
              )}
              </Fragment>
            ); })}
            {rows != null && rows.length === 0 && (
              <tr><td colSpan={nCols} style={{ ...td, textAlign: "center", color: "var(--text-muted)", padding: "2rem" }}>No accounts yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {nameErr && <div className="mono" style={{ color: "var(--red)", fontSize: "0.78rem", marginTop: 6 }}>{nameErr}</div>}

      {/* User Queries — admin-only view of everyone's saved queries (debugging). */}
      {uq && uq.length > 0 && (
        <div style={{ marginTop: "2.5rem" }}>
          <h2 className="page-title" style={{ fontSize: "1.05rem", color: "var(--text)", marginBottom: "4px" }}>User Queries</h2>
          <p style={{ color: "var(--text-muted)", fontSize: "0.8rem", marginBottom: "10px" }}>
            All users&apos; saved queries ({uq.length}) — their workspaces (private, or shared with the listed collaborators), listed here for debugging. Their inspection decisions never touch the catalog.
          </p>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.78rem", fontFamily: "'Space Mono', monospace" }}>
              <thead>
                <tr style={{ color: "var(--text-muted)" }}>
                  <th style={{ ...td, textAlign: "left" }}>user</th>
                  <th style={{ ...td, textAlign: "left" }}>name</th>
                  <th style={{ ...td, textAlign: "left" }}>query</th>
                  <th style={{ ...td, textAlign: "right" }}>v</th>
                  <th style={{ ...td, textAlign: "right" }}>sources</th>
                  <th style={{ ...td, textAlign: "right" }}>inspected</th>
                  <th style={{ ...td, textAlign: "left" }}>shared with</th>
                  <th style={{ ...td, textAlign: "left" }}>saved</th>
                </tr>
              </thead>
              <tbody>
                {uq.map(q => (
                  <tr key={q.id}>
                    <td style={td}>{q.email}</td>
                    <td style={td}>{q.name}</td>
                    <td style={{ ...td, color: "var(--text-dim)", maxWidth: "260px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={q.where_expr ?? ""}>{q.where_expr}</td>
                    <td style={{ ...td, textAlign: "right" }}>{q.catalog_version}</td>
                    <td style={{ ...td, textAlign: "right" }}>{(q.n_results ?? 0).toLocaleString()}</td>
                    <td style={{ ...td, textAlign: "right" }}>{q.n_inspected}</td>
                    <td style={{ ...td, color: "var(--text-dim)", maxWidth: "220px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={q.shared.join(", ")}>{q.shared.length ? q.shared.join(", ") : "—"}</td>
                    <td style={{ ...td, color: "var(--text-dim)" }}>{q.created_at.slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </main>
  );
}

function RoleBadge({ role }: { role: Role }) {
  const color =
    role === "admin"   ? "var(--amber)" :
    role === "key"     ? "var(--accent)" :
    role === "general" ? "var(--green)" :
                         "var(--text-dim)";
  return (
    <span className="mono" style={{
      color, border: `1px solid ${color}`, borderRadius: "999px",
      padding: "2px 9px", fontSize: "0.7rem", letterSpacing: "0.04em",
    }}>
      {role}
    </span>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main style={{ padding: "4rem 2rem", textAlign: "center", color: "var(--text-muted)", fontFamily: "'Space Mono', monospace", fontSize: "0.9rem" }}>
      {children}
    </main>
  );
}

const th: React.CSSProperties = { padding: "12px 14px", fontWeight: 400 };
const td: React.CSSProperties = { padding: "12px 14px", verticalAlign: "top", color: "var(--text)" };
// Compact one-line cells for the accounts table.
const ctd: React.CSSProperties = { padding: "6px 10px", verticalAlign: "middle", color: "var(--text)" };

function btn(color: string): React.CSSProperties {
  return {
    background: "transparent", border: "1px solid var(--border-bright)", borderRadius: "5px",
    padding: "5px 10px", color, cursor: "pointer",
    fontFamily: "'Space Mono', monospace", fontSize: "0.72rem",
  };
}

function SortTh({ k, label, sort, onSort, title }: {
  k: SortKey; label: string; sort: { key: SortKey; dir: 1 | -1 }; onSort: (k: SortKey) => void; title?: string;
}) {
  const on = sort.key === k;
  return (
    <th style={{ ...th, cursor: "pointer", userSelect: "none", whiteSpace: "nowrap", color: on ? "var(--accent)" : undefined }}
      onClick={() => onSort(k)} title={title ?? `Sort by ${label.toLowerCase()}`} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      {label}{on ? (sort.dir === 1 ? " ▾" : " ▴") : ""}
    </th>
  );
}

// Human labels for usage_events.event (lib/usage.ts callers).
const EVENT_LABEL: Record<string, string> = {
  visit: "visits", page: "pages opened", search: "searches", card: "object cards", download: "downloads",
  save_query: "queries saved", handoff: "sent to map", query_inspect: "query decisions", upload_raw: "coord uploads",
};
function describeEvent(e: UsageEvent): string {
  const m = e.meta ?? {};
  switch (e.event) {
    case "page": return `opened ${String(m.path ?? "")}`;
    case "search": return `search (${String(m.mode ?? "")}${m.field ? `, ${String(m.field)}` : ""})`;
    case "card": return `card ${String(m.field ?? "")} ${String(m.id ?? "")}`;
    case "download": return `download ${String(m.kind ?? "")}${m.file ? ` ${String(m.file)}` : ""}${m.n != null ? ` (${String(m.n)})` : ""}`;
    case "query_inspect": return `query decision: ${String(m.decision ?? "")}`;
    default: return e.event;
  }
}
function ActivityDetail({ p, events }: { p: Profile; events: UsageEvent[] | "error" | undefined }) {
  const types = Object.entries(p.by_type ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <div style={{ marginLeft: 4, padding: "8px 12px", borderLeft: "2px solid var(--accent2)", fontSize: "0.8rem", maxWidth: 900 }}>
      <div className="mono" style={{ color: "var(--text-muted)", marginBottom: 6 }}>
        last 30 days: {types.length
          ? types.map(([k, n]) => <span key={k} style={{ marginRight: 12 }}><b style={{ color: "var(--text)" }}>{n}</b> {EVENT_LABEL[k] ?? k}</span>)
          : <span style={{ color: "var(--text-dim)" }}>no tracked actions</span>}
        {(p.n_inspections ?? 0) > 0 && <span> · <b style={{ color: "var(--text)" }}>{p.n_inspections}</b> catalog inspections (all time)</span>}
      </div>
      {events === undefined && <div className="mono" style={{ color: "var(--text-dim)" }}>loading recent actions…</div>}
      {events === "error" && <div className="mono" style={{ color: "var(--red)" }}>couldn&apos;t load recent actions (run supabase/activity_v2.sql)</div>}
      {Array.isArray(events) && events.length > 0 && (
        <div className="mono" style={{ maxHeight: 220, overflowY: "auto", color: "var(--text-muted)", fontSize: "0.74rem", lineHeight: 1.6 }}>
          {events.map((e, i) => (
            <div key={i}><span style={{ color: "var(--text-dim)", display: "inline-block", minWidth: 150 }}>{new Date(e.created_at).toLocaleString()}</span>{describeEvent(e)}</div>
          ))}
        </div>
      )}
    </div>
  );
}
const nameInput: React.CSSProperties = { width: 110, padding: "3px 6px", fontSize: "0.82rem", background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border-bright)", borderRadius: 4 };
function nameBtn(set: boolean): React.CSSProperties {
  return { background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", textAlign: "left", color: set ? "var(--text)" : "var(--text-dim)" };
}
