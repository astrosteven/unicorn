"use client";
// The Roman side of the site (RUNICORN). Everything under /roman needs a signed-in, approved
// account with the `roman` access key (lib/access.ts; admins always pass). Same top-bar pattern
// as the JWST /data layout, with the JWST ⇄ Roman slider set to Roman.
import { useEffect, useRef } from "react";
import { logUsage } from "@/lib/usage";
import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { BASE_PATH, IS_ROMAN } from "@/lib/site";
import { supabase } from "@/lib/supabase";
import { useProfile, routeAllowed, type Role } from "@/lib/roles";
import { canJwst, canRoman } from "@/lib/access";
import SideSwitch, { ROMAN_PURPLE } from "@/app/SideSwitch";
import { RomanReleaseNotice } from "@/app/data/RomanReleaseMenu";

// Same tiers as the JWST nav: Search / My Queries for approved users, Inspect for admin only (sample vetting).
const NAV: { href: string; label: string; key?: boolean }[] = [
  { href: "/roman", label: "Overview" },
  { href: "/roman/map", label: "Explore" },
  { href: "/roman/search", label: "Search" },
  { href: "/roman/queries", label: "My Queries" },
  { href: "/roman/inspect", label: "Inspect", key: true },
];
// /roman/<x> has the same role tier as /data/<x> (lib/roles.ts routeAllowed).
const tierOk = (path: string, role: Role | null) => routeAllowed(path.replace(/^\/roman(?=\/|$)/, "/data"), role);

export default function RomanLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { session, role, access, loading } = useProfile();
  const ok = canRoman(access, role);
  const tier = tierOk(pathname, role);

  // Reached by a client-side navigation from the JWST side (e.g. browser back/forward)? Field lists
  // are fixed per page load, so reload to get the Roman ones.
  const wrongSide = !IS_ROMAN;
  useEffect(() => { if (wrongSide) window.location.reload(); }, [wrongSide]);

  useEffect(() => {
    if (!loading && !session) router.replace("/login");
  }, [loading, session, router]);

  // Activity log (admin dashboard): one "visit" per page load + one "page" per route opened.
  const visitLogged = useRef(false);
  const lastPageLogged = useRef<string | null>(null);
  useEffect(() => {
    if (!session || wrongSide) return;
    if (!visitLogged.current) { visitLogged.current = true; logUsage("visit", { side: "roman" }); }
    if (pathname && lastPageLogged.current !== pathname) { lastPageLogged.current = pathname; logUsage("page", { path: pathname }); }
  }, [session, pathname, wrongSide]);

  if (wrongSide || loading || !session) return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <span className="mono" style={{ color: "var(--text-dim)", fontSize: "0.85rem" }}>
        {loading ? "Authenticating..." : "Redirecting to sign in…"}
      </span>
    </div>
  );

  const isActive = (href: string) => pathname === href || (href !== "/roman" && pathname.startsWith(href));

  return (
    <div style={{ minHeight: "100dvh", display: "flex", flexDirection: "column" }}>
      <nav style={{
        borderBottom: `1px solid rgba(157,107,255,0.35)`,
        padding: "10px clamp(1.25rem, 4vw, 2.5rem)", minHeight: "64px",
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", rowGap: "8px",
        background: "rgba(14,8,30,0.78)", backdropFilter: "blur(14px)", WebkitBackdropFilter: "blur(14px)",
        position: "sticky", top: 0, zIndex: 10,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <Link href="/roman" style={{ textDecoration: "none", display: "flex", alignItems: "center", gap: "10px" }}>
            <Image src={`${BASE_PATH}/logo.png`} alt="UNICORN" width={30} height={30} style={{ objectFit: "contain" }} />
            <span className="mono" style={{
              fontSize: "1.05rem", fontWeight: 700, letterSpacing: "0.12em",
              background: `linear-gradient(135deg, ${ROMAN_PURPLE}, var(--pink))`,
              WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", backgroundClip: "text",
            }}>RUNICORN</span>
          </Link>
          {ok && (
            <div className="navseg">
              {NAV.filter(l => tierOk(l.href, role)).map(l => (
                <Link key={l.href} href={l.href} className={isActive(l.href) ? "navlink active" : "navlink"}>{l.label}</Link>
              ))}
            </div>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {ok && <SideSwitch side="roman" />}
          {/* Cross-side links are plain <a> (full load), never <Link> — see lib/site.ts SIDE. */}
          {role === "admin" && <a href={`${BASE_PATH}/data/admin`} className="navlink" style={{ fontSize: "0.78rem" }}>⚙ Admin</a>}
          <button className="signout" onClick={async () => { await supabase.auth.signOut(); router.push("/"); }}>Sign out</button>
        </div>
      </nav>
      <RomanReleaseNotice />

      <div style={{ flex: 1 }}>
        {ok && tier ? children : ok ? (
          <main style={{ maxWidth: "560px", margin: "0 auto", padding: "5rem 2rem", textAlign: "center" }}>
            <div className="card-bright" style={{ padding: "2.5rem 2rem" }}>
              <h1 className="page-title" style={{ fontSize: "1.4rem", color: "var(--text)", marginBottom: "0.75rem" }}>This needs key access</h1>
              <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: 1.6, marginBottom: "1.5rem" }}>
                <span className="mono" style={{ color: "var(--text-dim)" }}>{pathname}</span> is limited to key collaborators.
              </p>
              <Link href="/roman" className="signout" style={{ textDecoration: "none" }}>← Roman overview</Link>
            </div>
          </main>
        ) : (
          <main style={{ maxWidth: "560px", margin: "0 auto", padding: "5rem 2rem", textAlign: "center" }}>
            <div className="card-bright" style={{ padding: "2.5rem 2rem" }}>
              <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }} aria-hidden>🔑</div>
              <h1 className="page-title" style={{ fontSize: "1.5rem", color: "var(--text)", marginBottom: "0.75rem" }}>
                This needs Roman access
              </h1>
              <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: 1.6, marginBottom: "1.5rem" }}>
                The Roman pages are limited to collaborators with Roman access. Contact Steven Finkelstein if you
                believe you should have it.
              </p>
              {canJwst(access, role) && <a href={`${BASE_PATH}/data`} className="signout" style={{ textDecoration: "none" }}>← Back to JWST</a>}
            </div>
          </main>
        )}
      </div>

      <footer style={{ borderTop: "1px solid var(--border)", padding: "1.5rem 2rem", textAlign: "center" }}>
        <p style={{ fontSize: "0.75rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>
          RUNICORN — UNICORN for Roman — Finkelstein et al. — UT Austin
        </p>
      </footer>
    </div>
  );
}
