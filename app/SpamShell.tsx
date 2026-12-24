"use client";
// SPAM-mode build only (lib/site.ts): the public SPAM site's nav + footer, wrapped around every page
// by the root layout. Ported from the old SPAM fork's app/SiteNav.tsx + app/layout.tsx; the routes
// now point at the shared pages under /data/ (old /catalogs, /map, /search URLs redirect there).
import { BASE_PATH } from "@/lib/site";
import { usePathname } from "next/navigation";
import Link from "next/link";
import Image from "next/image";

const NAV_LINKS = [
  { href: "/",         label: "Overview" },
  { href: "/data/catalogs", label: "Download" },
  { href: "/data/map",      label: "Explore" },
  { href: "/data/search",   label: "Query" },
];

function SiteNav() {
  const pathname = usePathname();
  return (
    <nav className="site-nav" style={{
      borderBottom: "1px solid var(--border)",
      padding: "0 clamp(1.25rem, 4vw, 2.5rem)",
      height: "64px",
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      background: "rgba(239,240,242,0.8)",
      backdropFilter: "blur(14px)",
      WebkitBackdropFilter: "blur(14px)",
      position: "sticky",
      top: 0,
      zIndex: 10,
    }}>
      <div className="site-nav-left" style={{ display: "flex", alignItems: "center", gap: "2rem" }}>
        <Link href="/" className="site-nav-brand" style={{ textDecoration: "none", display: "flex", alignItems: "center", gap: "10px" }}>
          <Image src={`${BASE_PATH}/logo.png`} alt="SPAM" width={30} height={30} style={{ objectFit: "contain" }} />
          <span className="display" style={{ fontSize: "1.2rem", fontWeight: 800, letterSpacing: "0.01em", color: "var(--navy)" }}>
            SPAM
          </span>
        </Link>
        <div className="site-nav-links" style={{ display: "flex", gap: "4px" }}>
          {NAV_LINKS.map(link => {
            const active = link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
            return (
              <Link key={link.href} href={link.href} className={active ? "navlink active" : "navlink"}>
                {link.label}
              </Link>
            );
          })}
        </div>
      </div>
      <a href="https://kelceydavis33.github.io/SPAM/" className="navlink site-nav-right">SPAM site ↗</a>
    </nav>
  );
}

export default function SpamShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="page-wrapper" style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <SiteNav />
      <div style={{ flex: 1 }}>{children}</div>
      <footer style={{ borderTop: "1px solid var(--border)", padding: "1.5rem 2rem", textAlign: "center", background: "#fff" }}>
        <p style={{ fontSize: "0.75rem", color: "var(--text-dim)", fontFamily: "'JetBrains Mono', monospace" }}>
          SPAM — Finkelstein et al. — UT Austin
        </p>
      </footer>
    </div>
  );
}
