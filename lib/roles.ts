"use client";
// Role-based access for the protected /data area. Replaces the old shared-password
// gate (lib/auth.ts). Every logged-in user has a row in public.profiles with a `role`:
//
//   pending  — logged in, awaiting owner approval (no gated content)
//   general  — Catalogs / Explore / Search
//   key      — + the app-level key features (e.g. naming objects); NOT sample vetting
//   admin    — everything: Inspect / Review (sample vetting, which feeds the catalog `selected`
//              flag) + the /data/admin approval page. 2026-12-16: Inspect/Review moved key → admin
//              so only Steven's decisions reach the selection (others vet via saved queries).
//
// Anonymous (not logged in) users may still see the PUBLIC_ROUTES below.
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { DEFAULT_ACCESS } from "@/lib/access";

export type Role = "pending" | "general" | "key" | "admin";

// Routes any visitor can see with NO login (and therefore no redirect). These are
// PREFIX-matched via under(), so the overview "/data" must NOT go here — it would
// prefix-match every /data/* route and make the whole site public. The overview is
// exact-matched separately in routeAllowed().
// NOTE: keep in sync with NAV_LINKS `min: null` in app/data/layout.tsx — a route shown to all
// in the nav must be listed here, or anon/general users get bounced to login / "needs access".
export const PUBLIC_ROUTES = ["/data/fields", "/data/readme"];

// General tier adds these; key adds the two after; admin gets its own page too.
const GENERAL_ROUTES = ["/data/catalogs", "/data/map", "/data/search", "/data/queries"];
const KEY_ROUTES: string[] = [];   // (Inspect / Review were key until 2026-12-16 — now admin)
const ADMIN_ROUTES   = ["/data/admin", "/data/inspect", "/data/review"];

// Does `pathname` fall under `base` (exact, or a nested sub-route)?
function under(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(base + "/");
}

// Tier table. `role === null` means not logged in → public routes only.
// Higher tiers inherit everything the lower tiers can see; admin sees all.
export function routeAllowed(pathname: string, role: Role | null): boolean {
  if (pathname === "/data") return true;               // overview landing — EXACT (not a prefix)
  if (PUBLIC_ROUTES.some(r => under(pathname, r))) return true;  // /data/fields (+ sub-routes)
  if (role == null) return false;              // anon: only public routes
  if (role === "admin") return true;           // admin: everything

  if (GENERAL_ROUTES.some(r => under(pathname, r))) {
    return role === "general" || role === "key"; // admin handled above
  }
  if (KEY_ROUTES.some(r => under(pathname, r))) {
    return role === "key";                       // admin handled above
  }
  if (ADMIN_ROUTES.some(r => under(pathname, r))) {
    return false;                                // only admin, handled above
  }
  // Unknown gated route under /data — be conservative, require admin.
  return false;
}

// Subscribes to Supabase auth and resolves the caller's role from public.profiles.
// On any error or missing row for a logged-in user we default to "pending" — never a
// higher tier (fail-closed), and never lock the user out of the login flow itself.
// Read the caller's role + access keys (lib/access.ts). Falls back to role-only if the access
// column doesn't exist yet (supabase/access_keys.sql not run) → approved users get DEFAULT_ACCESS.
async function fetchProfile(uid: string): Promise<{ role: Role; access: string[] } | null> {
  const r = await supabase.from("profiles").select("role, access").eq("user_id", uid).maybeSingle();
  if (!r.error) {
    if (!r.data?.role) return null;
    return { role: r.data.role as Role, access: (r.data.access as string[] | null) ?? [...DEFAULT_ACCESS] };
  }
  const r2 = await supabase.from("profiles").select("role").eq("user_id", uid).maybeSingle();
  if (r2.error || !r2.data?.role) return null;
  return { role: r2.data.role as Role, access: [...DEFAULT_ACCESS] };
}

export function useProfile(): { session: Session | null; role: Role | null; access: string[]; loading: boolean } {
  const [session, setSession] = useState<Session | null>(null);
  const [role, setRole]       = useState<Role | null>(null);
  const [access, setAccess]   = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;

    async function resolve(s: Session | null) {
      if (!alive) return;
      setSession(s);
      if (!s) { setRole(null); setAccess([]); setLoading(false); return; }
      // Logged in — look up the profile row. Default to "pending" (no keys) on error/absence.
      const p = await fetchProfile(s.user.id);
      if (!alive) return;
      setRole(p?.role ?? "pending");
      setAccess(p?.access ?? []);
      setLoading(false);
    }

    supabase.auth.getSession().then(({ data }) => resolve(data.session));
    // Re-resolve on later auth events (e.g. the token refresh the browser fires when you
    // return to a backgrounded tab) in the BACKGROUND — do NOT flip `loading`. The /data
    // layout renders a full-page splash while loading, which unmounts its whole subtree; a
    // remount on every tab-return wiped the map's camera + NIRSpec/filters state and blanked
    // the Search page mid-load. `loading` is only ever true for the initial resolve.
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      resolve(s);
    });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, []);

  // While a logged-in user is still `pending`, poll their role so an approval (a DB change,
  // which does NOT fire an auth event) unlocks the site live — no refresh, no email needed.
  useEffect(() => {
    if (!session || role !== "pending") return;
    const iv = setInterval(async () => {
      const p = await fetchProfile(session.user.id);
      if (p && p.role !== "pending") { setAccess(p.access); setRole(p.role); }
    }, 20000);
    return () => clearInterval(iv);
  }, [session, role]);

  return { session, role, access, loading };
}
