"use client";
import { BASE_PATH, IS_SPAM, IS_ROMAN } from "@/lib/site";
import { useEffect, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { supabase } from "@/lib/supabase";
import { useProfile, routeAllowed, type Role } from "@/lib/roles";
import { logUsage } from "@/lib/usage";
import { OldReleaseNotice } from "./VersionMenu";
import { canJwst, canRoman } from "@/lib/access";
import SideSwitch from "@/app/SideSwitch";

// Nav links + the minimum role that may see each. `null` → visible to everyone
// (including logged-out public viewers). Overview/Fields are always public.
type NavGroup = "general" | "key" | "admin";
const NAV_LINKS: { href: string; label: string; min: Role | null; group: NavGroup }[] = [
  { href: "/data",          label: "Overview",      min: null,      group: "general" },
  { href: "/data/fields",   label: "Fields",        min: null,      group: "general" },
  { href: "/data/readme",   label: "Catalog Guide", min: null,      group: "general" },
  { href: "/data/catalogs", label: "Catalogs",      min: "general", group: "general" },
  { href: "/data/map",      label: "Explore",       min: "general", group: "general" },
  { href: "/data/search",   label: "Search",        min: "general", group: "general" },
  { href: "/data/queries",  label: "My Queries",    min: "general", group: "general" },
  { href: "/data/review",   label: "Review",        min: "admin",   group: "key" },
  { href: "/data/inspect",  label: "Inspect",       min: "admin",   group: "key" },
  { href: "/data/admin",    label: "Admin",         min: "admin",   group: "admin" },
];

// Rank roles so a nav link shows when the user's role meets the link's minimum.
const RANK: Record<Role, number> = { pending: 0, general: 1, key: 2, admin: 3 };
function meets(role: Role | null, min: Role | null): boolean {
  if (min == null) return true;             // public link
  if (role == null) return false;           // not logged in
  return RANK[role] >= RANK[min];
}

// The public SPAM site (SPAM-mode build): no login gate, no role-based nav, no disclaimer — its nav
// and footer come from the root layout (app/SpamShell.tsx). Only the release notice is kept.
export default function DataLayout({ children }: { children: React.ReactNode }) {
  return IS_SPAM ? <SpamDataLayout>{children}</SpamDataLayout> : <UnicornDataLayout>{children}</UnicornDataLayout>;
}

function SpamDataLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <>
      <OldReleaseNotice hide={pathname.startsWith("/data/search") || pathname.startsWith("/data/catalogs")} />
      {children}
    </>
  );
}

function UnicornDataLayout({ children }: { children: React.ReactNode }) {
  const router   = useRouter();
  const pathname = usePathname();
  const { session, role, access, loading } = useProfile();
  // Reached by a client-side navigation from the Roman side? Field lists are fixed per page load
  // (lib/site.ts SIDE), so reload to get the JWST ones.
  useEffect(() => { if (IS_ROMAN) window.location.reload(); }, []);

  // Role decides the tier; access keys decide whether this account sees any JWST data at all
  // (a Roman-only account gets the public pages + a pointer to the Roman side).
  const jwstOk  = canJwst(access, role);
  const romanOk = canRoman(access, role);
  const isPublic = routeAllowed(pathname, null);
  const allowed = routeAllowed(pathname, role) && (isPublic || jwstOk);

  // Nav helpers: a link is active on its exact route (or any sub-route, except the "/data" root),
  // and each segment renders only the links the current role may see.
  const isActive = (href: string) => pathname === href || (href !== "/data" && pathname.startsWith(href));
  const seg = (group: NavGroup, cls: string) => {
    const links = NAV_LINKS.filter(l => l.group === group && meets(role, l.min) && (l.min == null || jwstOk));
    if (!links.length) return null;
    return (
      <div className={cls}>
        {links.map(l => (
          <Link key={l.href} href={l.href} className={isActive(l.href) ? "navlink active" : "navlink"}>{l.label}</Link>
        ))}
      </div>
    );
  };
  const hasKey = jwstOk && NAV_LINKS.some(l => l.group === "key" && meets(role, l.min));

  // Log one "visit" per authenticated session load (the data layout mounts once per full page
  // load; client-side nav between tabs doesn't remount it) → the admin daily-activity rollup
  // counts site visits. Fires once, only when signed in (RLS drops anonymous inserts anyway).
  const visitLogged = useRef(false);
  useEffect(() => {
    if (session && !visitLogged.current) { visitLogged.current = true; logUsage("visit"); }
  }, [session]);
  // One "page" event per route opened (client-side tab changes included; query-string changes not).
  const lastPageLogged = useRef<string | null>(null);
  useEffect(() => {
    if (session && pathname && lastPageLogged.current !== pathname) { lastPageLogged.current = pathname; logUsage("page", { path: pathname }); }
  }, [session, pathname]);

  // Not logged in and on a gated route → send to the sign-in / register page.
  // (Public routes render for anon with no redirect.)
  useEffect(() => {
    if (!loading && !session && !allowed) {
      router.replace("/login");
    }
  }, [loading, session, allowed, router]);

  if (loading || IS_ROMAN) return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <span className="mono" style={{ color: "var(--text-dim)", fontSize: "0.85rem" }}>Authenticating...</span>
    </div>
  );

  return (
    <div style={{ minHeight: "100dvh", display: "flex", flexDirection: "column" }}>
      <nav className="site-nav" style={{
        borderBottom: "1px solid var(--border)",
        padding: "10px clamp(1.25rem, 4vw, 2.5rem)",
        minHeight: "64px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        flexWrap: "wrap",
        rowGap: "8px",
        background: "rgba(11,8,23,0.72)",
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        position: "sticky",
        top: 0,
        zIndex: 10,
      }}>
        <div className="site-nav-left" style={{ display: "flex", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <Link href="/data" className="site-nav-brand" style={{ textDecoration: "none", display: "flex", alignItems: "center", gap: "10px" }}>
            <Image src={`${BASE_PATH}/logo.png`} alt="UNICORN" width={30} height={30} style={{ objectFit: "contain" }} />
            <span className="mono" style={{
              fontSize: "1.05rem", fontWeight: 700, letterSpacing: "0.12em",
              background: "linear-gradient(135deg, var(--lavender), var(--pink))",
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
              backgroundClip: "text",
            }}>
              UNICORN
            </span>
          </Link>
          <div className="site-nav-links" style={{ display: "flex", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            {seg("general", "navseg")}
            {hasKey && <span className="navseg-label">key</span>}
            {seg("key", "navseg key")}
          </div>
        </div>
        {/* Admin lives with the account controls (top-right), out of the science-tab flow. */}
        <div className="site-nav-right" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {romanOk && <SideSwitch side="jwst" />}
          {meets(role, "admin") && (
            <Link href="/data/admin" className={isActive("/data/admin") ? "navlink active" : "navlink"}
              style={{ fontSize: "0.78rem" }}>⚙ Admin</Link>
          )}
          {session ? (
            <button className="signout" onClick={async () => { await supabase.auth.signOut(); router.push("/"); }}>
              Sign out
            </button>
          ) : (
            <Link href="/login" className="signout" style={{ textDecoration: "none" }}>
              Sign in
            </Link>
          )}
        </div>
      </nav>
      <OldReleaseNotice hide={pathname.startsWith("/data/search") || pathname.startsWith("/data/catalogs")} />

      {/* Persistent development / authorized-use disclaimer for the protected area */}
      <div style={{
        display: "flex", alignItems: "center", gap: "10px",
        padding: "9px clamp(1.25rem, 4vw, 2.5rem)",
        background: "linear-gradient(90deg, rgba(240,192,112,0.13), rgba(240,192,112,0.06))",
        borderBottom: "1px solid rgba(240,192,112,0.35)",
        color: "var(--amber)",
        fontFamily: "'Space Mono', monospace", fontSize: "0.8rem", lineHeight: 1.5,
      }}>
        <span style={{ fontSize: "1rem", flexShrink: 0 }} aria-hidden>⚠️</span>
        <span style={{ color: "var(--text)" }}>
          <b style={{ color: "var(--amber)" }}>Disclaimer:</b> All catalogs are still in active development — this
          website is for use only by people authorized by Steven Finkelstein.
        </span>
      </div>

      <div style={{ flex: 1 }}>
        {allowed
          ? children
          : session
            ? (role === "pending"
                ? <AwaitingApproval />
                : !jwstOk
                  ? <NoJwstAccess roman={romanOk} />
                  : <NeedsKeyAccess pathname={pathname} />)
            /* not logged in + gated route: redirect is firing above; show the splash */
            : <RedirectSplash />}
      </div>

      <footer style={{ borderTop: "1px solid var(--border)", padding: "1.5rem 2rem", textAlign: "center" }}>
        <p style={{ fontSize: "0.75rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>
          UNICORN — Finkelstein et al. — UT Austin
          {" · "}
          <a href="mailto:sf8542@eid.utexas.edu?subject=UNICORN%20site%20feedback"
             style={{ color: "var(--accent2)", textDecoration: "none" }}>Feedback</a>
        </p>
      </footer>
    </div>
  );
}

// ---- Gate panels -----------------------------------------------------------

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <main style={{ maxWidth: "560px", margin: "0 auto", padding: "5rem 2rem", textAlign: "center" }}>
      <div className="card-bright" style={{ padding: "2.5rem 2rem" }}>{children}</div>
    </main>
  );
}

// Logged in but role is still `pending` — friendly "we'll review it" screen.
function AwaitingApproval() {
  return (
    <Panel>
      <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }} aria-hidden>⏳</div>
      <h1 className="page-title" style={{ fontSize: "1.5rem", color: "var(--text)", marginBottom: "0.75rem" }}>
        Access requested — awaiting approval
      </h1>
      <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: 1.6, marginBottom: "1.5rem" }}>
        Thanks for registering. Your request has been received and Steven Finkelstein will review it
        shortly. You&rsquo;ll get access to the catalogs and tools once it&rsquo;s approved — no need
        to sign up again.
      </p>
      <button className="signout" onClick={() => supabase.auth.signOut()}>Sign out</button>
    </Panel>
  );
}

// Logged in with a valid but insufficient role (e.g. general on /data/inspect).
function NeedsKeyAccess({ pathname }: { pathname: string }) {
  return (
    <Panel>
      <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }} aria-hidden>🔑</div>
      <h1 className="page-title" style={{ fontSize: "1.5rem", color: "var(--text)", marginBottom: "0.75rem" }}>
        This page is restricted
      </h1>
      <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: 1.6, marginBottom: "1.5rem" }}>
        <span className="mono" style={{ color: "var(--text-dim)" }}>{pathname}</span> isn&rsquo;t available
        on your account. Catalog sample vetting (Inspect / Review) feeds the released selection, so it is
        limited to the catalog maintainer. To vet objects yourself, run a search, click
        &ldquo;★ save query&rdquo;, and inspect it under My Queries — those decisions are yours (and anyone
        you share the query with) and never change the catalog.
      </p>
      <Link href="/data" className="signout" style={{ textDecoration: "none" }}>← Back to Overview</Link>
    </Panel>
  );
}

// Approved, but no JWST key (e.g. a Roman-only collaborator).
function NoJwstAccess({ roman }: { roman: boolean }) {
  return (
    <Panel>
      <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }} aria-hidden>🔭</div>
      <h1 className="page-title" style={{ fontSize: "1.5rem", color: "var(--text)", marginBottom: "0.75rem" }}>
        No JWST access on this account
      </h1>
      <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: 1.6, marginBottom: "1.5rem" }}>
        Your account isn&rsquo;t set up for the JWST catalogs. Contact Steven Finkelstein if you believe it should be.
      </p>
      {roman
        ? <a href={`${BASE_PATH}/roman`} className="signout" style={{ textDecoration: "none" }}>Go to the Roman side →</a>
        : <Link href="/data" className="signout" style={{ textDecoration: "none" }}>← Back to Overview</Link>}
    </Panel>
  );
}

// Brief placeholder while the redirect-to-login effect runs (anon on a gated route).
function RedirectSplash() {
  return (
    <div style={{ minHeight: "40vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <span className="mono" style={{ color: "var(--text-dim)", fontSize: "0.85rem" }}>Redirecting to sign in…</span>
    </div>
  );
}
