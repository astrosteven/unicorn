import Link from "next/link";
import Image from "next/image";
import { IS_SPAM } from "@/lib/site";
import SpamHome from "./SpamHome";

// `count` = number of sources in each field's current catalog (v1.0 where live, else v0.99) (keep in sync with the data-overview
// FIELDS in app/data/page.tsx). TOTAL_SOURCES is derived, so the headline stat updates automatically.
const FIELDS = [
  { name: "CEERS",          count: 189206,  full: "Cosmic Evolution Early Release Science — Extended Groth Strip (single-tile reduction)" },
  { name: "EGS",            count: 304895,  full: "Extended Groth Strip — tiled reduction" },
  { name: "PRIMER-UDS",     count: 350004,  full: "Public Release IMaging for Extragalactic Research — Ultra Deep Survey" },
  { name: "PRIMER-COSMOS",  count: 392865,  full: "Public Release IMaging for Extragalactic Research — COSMOS" },
  { name: "GOODS-S",        count: 378688,  full: "Great Observatories Origins Deep Survey South (CAMPFIRE)" },
  { name: "GOODS-N",        count: 197942,  full: "Great Observatories Origins Deep Survey North (CAMPFIRE)" },
  { name: "NGDEEP",         count: 37943,   full: "Next Generation Deep Extragalactic Exploratory Public Survey" },
  { name: "Abell 2744",     count: 165027,  full: "Abell 2744 Galaxy Cluster" },
  { name: "COSMOS",         count: 1653187, full: "Cosmic Evolution Survey" },
];
const TOTAL_SOURCES = FIELDS.reduce((s, f) => s + f.count, 0);

// Assign brand colors across the palette
const FIELD_ACCENTS = [
  "#8e6bb8", "#b07cc6", "#d48ec9", "#6b51a3",
  "#4a3a8a", "#ef9fcd", "#ffb3d9", "#b07cc6",
];

// "What's New" — prepend an entry (newest first) when a user-facing feature ships.
const UPDATES: { date: string; title: string; body: string }[] = [
  { date: "Dec 2026", title: "GOODS-N v1.0 (CAMPFIRE)",
    body: "GOODS-N v1.0 is built on the CAMPFIRE reduction: 197,942 sources in 27 bands, now including the F187N and F405N narrow bands. Object IDs differ from earlier GOODS-N releases, which remain available as v0.999 (JADES DR5)." },
  { date: "Dec 2026", title: "GOODS-S v1.0 (CAMPFIRE, tiled)",
    body: "GOODS-S v1.0 is built on the CAMPFIRE reduction: four tiles (east, south, north, west) merged into one catalog of 378,688 sources, with per-tile segmentation maps, PSFs and depths on the Catalogs page. Object IDs differ from earlier GOODS-S releases." },
  { date: "Dec 2026", title: "Query selection criteria; saved-query map & weights",
    body: "Search can now query the selection bookkeeping: detflag / pixflag / zflag, zfail_<criterion>, nzfail, and sel_no_<criterion> (would the source be selected with that one criterion dropped? e.g. sel_no_dchi2 = 1 and selected = 0). fluxerr_<filter> is queryable, bands with no coverage read as missing, and numbers can use scientific notation. Saved queries gain a \"view on map\" button and a shared per-object weight column (e.g. for MSA mask prep), included in the CSV export." },
  { date: "Dec 2026", title: "Share saved queries",
    body: "Share a saved query with collaborators by their account email (My Queries → share). Everyone on it sees it under \"Shared with me\" and edits the same Keep / Undecided / Remove decisions and per-object notes; each row shows who changed it last and when. Shared decisions still never change the catalog." },
  { date: "Dec 2026", title: "v1.0 catalogs",
    body: "The v1.0 release is rolling out field by field and is now the default in Search, Explore and Catalogs. The previous release (v0.99) stays available: pick it in the catalog-release menu on the Search page, or download it under Previous releases on the Catalogs page." },
  { date: "Nov 2026", title: "Save & inspect your own samples",
    body: "Signed-in users can save a Search query to a private list, then open it in a personal inspector to triage sources (Keep / Undecided / Remove) and export their own subsample. Your decisions are private and never change the catalog." },
  { date: "Nov 2026", title: "Dense-Basis physical properties",
    body: "Stellar mass, star-formation rate, dust (Aᵥ), and a Dense-Basis redshift now appear on every object card, are queryable, and are included in the catalog downloads (v0.99 catalogs; v1.0 Dense-Basis fits to follow)." },
  { date: "Oct 2026", title: "v0.99 — all nine fields live",
    body: "CEERS, EGS, GOODS-S, GOODS-N, PRIMER-COSMOS, PRIMER-UDS, A2744, NGDEEP, and COSMOS are all searchable, with photometry, photo-z variants, and downloadable catalogs." },
  { date: "Sep 2026", title: "Live color + per-band cutouts",
    body: "Every object card renders a color image and per-filter cutouts on the fly from the imaging — no pre-baked stamps." },
  { date: "Sep 2026", title: "Per-filter & named-object search",
    body: "Query by magnitude, S/N, flux, or color in any band — and find famous sources (Maisie's Galaxy, GN-z11, …) by name." },
];

function UnicornHome() {
  return (
    <main style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>

      {/* Nav */}
      <nav className="site-nav" style={{
        borderBottom: "1px solid var(--border)",
        padding: "0 2rem",
        height: "56px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        background: "rgba(13,10,26,0.85)",
        backdropFilter: "blur(12px)",
        position: "sticky",
        top: 0,
        zIndex: 10,
      }}>
        <div className="site-nav-left" style={{ display: "flex", alignItems: "center", gap: "1.75rem" }}>
          <Link href="/data" className="site-nav-brand" style={{ textDecoration: "none" }}>
            <span className="mono" style={{ color: "var(--accent)", fontSize: "1rem", fontWeight: 700, letterSpacing: "0.1em" }}>
              UNICORN
            </span>
          </Link>
          {/* Public pages (no login needed) — reachable from the landing page too. */}
          <div className="site-nav-links" style={{ display: "flex", gap: "4px" }}>
            <Link href="/data" className="navlink">Overview</Link>
            <Link href="/data/fields" className="navlink">Fields</Link>
            <Link href="/data/readme" className="navlink">Catalog Guide</Link>
            <a href="#updates" className="navlink">Updates</a>
          </div>
        </div>
        <Link href="/login" className="btn btn-primary site-nav-right" style={{ padding: "7px 18px", fontSize: "0.78rem" }}>
          Access Data →
        </Link>
      </nav>

      {/* Hero */}
      <section className="m-hero" style={{ padding: "8rem 2rem 5rem", maxWidth: "880px", margin: "0 auto", width: "100%" }}>

        {/* Logo + Title side by side */}
        <div style={{
          display: "flex",
          alignItems: "center",
          gap: "2rem",
          flexWrap: "wrap",
          marginBottom: "0.5rem",
        }}>
          <Image
            src="/unicorn/logo.png"
            alt="UNICORN logo"
            width={130}
            height={130}
            style={{ objectFit: "contain", flexShrink: 0 }}
          />
          <div>
            <h1 className="mono" style={{
              fontSize: "clamp(2.8rem, 9vw, 5.5rem)",
              fontWeight: 700,
              lineHeight: 1.02,
              letterSpacing: "-0.02em",
              background: "linear-gradient(135deg, var(--purple) 0%, var(--lavender) 40%, var(--pink) 100%)",
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
              backgroundClip: "text",
            }}>
              UNICORN
            </h1>
            <p className="mono" style={{
              fontSize: "0.75rem",
              color: "var(--text-dim)",
              letterSpacing: "0.08em",
              marginTop: "6px",
            }}>
              Uniform Near-Infrared CatalOgs from Robust imaging
            </p>
          </div>
        </div>

        <p style={{
          fontSize: "1.15rem",
          color: "var(--text-muted)",
          maxWidth: "640px",
          lineHeight: 1.75,
          marginBottom: "2.5rem",
          marginTop: "2rem",
          fontWeight: 300,
        }}>
          The UNICORN Project provides robust photometric catalogs and photometric
          redshifts from the most highly observed legacy fields from{" "}
          <span style={{ color: "var(--text)" }}>JWST</span>. These catalogs are
          based on new custom, highly-robust reduced imaging — with the exception
          of <span style={{ color: "var(--text)" }}>GOODS S+N</span>, where we use{" "}
          <span style={{ color: "var(--text)" }}>JADES DR5</span>.
        </p>

        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
          <Link href="/login" className="btn btn-primary" style={{ padding: "12px 28px", fontSize: "0.9rem" }}>
            Access Catalogs
          </Link>
          <a href="#fields" className="btn btn-ghost" style={{ padding: "12px 28px", fontSize: "0.9rem" }}>
            Survey Fields ↓
          </a>
        </div>
      </section>

      {/* Stats */}
      <section className="m-section" style={{
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
        padding: "2.5rem 2rem",
        background: "rgba(19,15,34,0.7)",
      }}>
        <div className="m-two" style={{
          maxWidth: "880px",
          margin: "0 auto",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
          gap: "2rem",
        }}>
          {[
            // Area stats (2026-12-03, v1.0): the sky UNION of every catalogue's LW footprint (F277W+F356W+F444W
            // coverage), each patch counted once at the deepest F277W 5σ depth any catalogue reaches there (CEERS
            // within EGS, NGDEEP within GOODS-S, PRIMER-COSMOS within COSMOS, tile overlaps). 2,133 arcmin²;
            // >29 = 872; >30 = 128 (v099_compare/area_test/landing_union.py). The old 0.97 / 0.36 / 0.08 deg²
            // summed per-tile/per-field areas (overlaps counted twice) and counted COSMOS area with no F356W.
            { label: "Survey Fields",   value: String(FIELDS.length) },
            { label: "Total Sources",   value: TOTAL_SOURCES.toLocaleString() },
            { label: "Total Area",      value: "0.59 deg²" },
            { label: "Depth (5σ) > 29", value: "0.24 deg²" },
            { label: "Depth (5σ) > 30", value: "0.04 deg²" },
          ].map(s => (
            <div key={s.label}>
              <div className="mono" style={{
                fontSize: "2rem", fontWeight: 700, lineHeight: 1,
                background: "linear-gradient(135deg, var(--lavender), var(--pink))",
                WebkitBackgroundClip: "text",
                WebkitTextFillColor: "transparent",
                backgroundClip: "text",
              }}>
                {s.value}
              </div>
              <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "5px", letterSpacing: "0.06em", textTransform: "uppercase" }}>
                {s.label}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Fields grid */}
      <section id="fields" className="m-section" style={{ padding: "5rem 2rem", maxWidth: "880px", margin: "0 auto", width: "100%" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "2.5rem" }}>
          <div style={{ width: "32px", height: "1px", background: "linear-gradient(90deg, var(--pink-purple), var(--pink-light))" }} />
          <span className="mono" style={{ color: "var(--accent2)", fontSize: "0.72rem", letterSpacing: "0.18em" }}>
            SURVEY FIELDS
          </span>
        </div>

        <div style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
          gap: "10px",
        }}>
          {FIELDS.map((field, i) => (
            <div key={field.name} className="card" style={{
              padding: "1.25rem 1.5rem",
              borderLeft: `3px solid ${FIELD_ACCENTS[i % FIELD_ACCENTS.length]}`,
            }}>
              <div className="mono" style={{ fontSize: "0.9rem", fontWeight: 700, color: FIELD_ACCENTS[i % FIELD_ACCENTS.length], marginBottom: "5px" }}>
                {field.name}
              </div>
              <div className="m-text" style={{ fontSize: "0.76rem", color: "var(--text-muted)", lineHeight: 1.45 }}>
                {field.full}
              </div>
              <div className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)", marginTop: "8px" }}>
                {field.count.toLocaleString()} sources
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* What's New */}
      <section id="updates" className="m-section" style={{ padding: "0 2rem 5rem", maxWidth: "880px", margin: "0 auto", width: "100%" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "2.5rem" }}>
          <div style={{ width: "32px", height: "1px", background: "linear-gradient(90deg, var(--pink-purple), var(--pink-light))" }} />
          <span className="mono" style={{ color: "var(--accent2)", fontSize: "0.72rem", letterSpacing: "0.18em" }}>
            WHAT&apos;S NEW
          </span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {UPDATES.map((u, i) => (
            <div key={i} className="card" style={{ padding: "1rem 1.25rem", borderLeft: "3px solid var(--accent)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", flexWrap: "wrap", alignItems: "baseline" }}>
                <span className="mono" style={{ fontSize: "0.9rem", fontWeight: 700, color: "var(--accent)" }}>{u.title}</span>
                <span className="mono" style={{ fontSize: "0.68rem", color: "var(--text-dim)", whiteSpace: "nowrap" }}>{u.date}</span>
              </div>
              <div className="m-text" style={{ fontSize: "0.82rem", color: "var(--text-muted)", lineHeight: 1.5, marginTop: "5px" }}>{u.body}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Footer */}
      <footer style={{
        marginTop: "auto",
        borderTop: "1px solid var(--border)",
        padding: "2rem",
        textAlign: "center",
      }}>
        <p style={{ fontSize: "0.78rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>
          Finkelstein et al. — University of Texas at Austin — Cosmic Frontier Center
        </p>
      </footer>

    </main>
  );
}

// SPAM-mode build: the SPAM home page instead (app/SpamHome.tsx).
export default function Home() {
  return IS_SPAM ? <SpamHome /> : <UnicornHome />;
}
