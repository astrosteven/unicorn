"use client";
// Roman overview: one card per live field in the Roman field manifest (public/searchindex/roman_fields.json,
// via lib/romanFields — written by the Roman publish script on every release). Titles, descriptions, counts,
// area, sky cells and bands all come from the manifest; nothing here is per-field.
import Link from "next/link";
import { ROMAN_PURPLE } from "@/app/SideSwitch";
import { SEARCH_FIELDS } from "@/app/data/_card/objectCard";
import { ROMAN_FIELDS, ROMAN_UPCOMING, romanReleases, type RomanField } from "@/lib/romanFields";
import { RomanReleaseSelect } from "@/app/data/RomanReleaseMenu";

/** "2495 arcmin² (0.69 deg²)" */
const fmtArea = (a: number) => `${Math.round(a).toLocaleString()} arcmin² (${(a / 3600).toFixed(2)} deg²)`;
const fmtCentre = (f: RomanField) => f.centre_ra != null && f.centre_dec != null
  ? `RA ${f.centre_ra.toFixed(1)}°, Dec ${f.centre_dec >= 0 ? "+" : "−"}${Math.abs(f.centre_dec).toFixed(1)}°` : null;

function FieldCard({ f }: { f: RomanField }) {
  const nCells = f.tiles?.length ?? 0;
  const short = f.title.split(" —")[0];
  return (
    <div className="card" style={{ padding: "1.4rem 1.5rem", borderColor: "rgba(157,107,255,0.4)", marginBottom: "1.25rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h2 className="page-title" style={{ fontSize: "1.25rem", color: "var(--text)" }}>{f.title}</h2>
        <span className="mono" style={{
          fontSize: "0.72rem", color: ROMAN_PURPLE, border: `1px solid ${ROMAN_PURPLE}`, borderRadius: 999, padding: "2px 10px",
        }}>v{f.version}{f.nobj != null && <> · {f.nobj.toLocaleString()} sources</>}</span>
      </div>
      {romanReleases(f).length > 1 && <div style={{ marginTop: "0.5rem" }}><RomanReleaseSelect f={f} /></div>}
      {f.next_release && (() => {
        const n = f.next_release!, cur = f.area_arcmin2 ?? 0;
        const x = n.area_planned_arcmin2 && cur > 0 ? n.area_planned_arcmin2 / cur : null;
        return (
          <div style={{ marginTop: "0.7rem", padding: "0.6rem 0.8rem", border: `1px dashed ${ROMAN_PURPLE}`, borderRadius: 8, background: "rgba(157,107,255,0.08)" }}>
            <div className="mono" style={{ fontSize: "0.8rem", color: ROMAN_PURPLE, fontWeight: 700 }}>
              v{n.version} coming soon{n.expected && <> · {n.expected}</>}
              {x != null && x >= 1.5 && <> · ~{x >= 10 ? Math.round(x) : x.toFixed(1)}× the area of v{f.version}</>}
            </div>
            <div className="mono" style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginTop: 4, lineHeight: 1.5 }}>
              {n.area_planned_arcmin2 != null && <>≈{fmtArea(n.area_planned_arcmin2)}</>}
              {n.ncells != null && <>{n.area_planned_arcmin2 != null ? ", " : ""}{n.ncells} sky cells</>}
              {n.bands?.length ? <>{(n.area_planned_arcmin2 != null || n.ncells != null) ? " · " : ""}{n.bands.join(" ")}</> : null}
              {n.note && <div style={{ marginTop: 2 }}>{n.note}</div>}
            </div>
          </div>
        );
      })()}
      <p style={{ color: "var(--text-muted)", fontSize: "0.88rem", lineHeight: 1.6, margin: "0.6rem 0 1rem" }}>
        {f.description}
        {(() => { const n = romanReleases(f).find(r => r.version === f.version)?.notes; return n ? <> {n}</> : null; })()}
        {nCells > 0 && <> The current release covers {nCells} sky cell{nCells === 1 ? "" : "s"}.</>}
      </p>
      <div className="mono" style={{ fontSize: "0.78rem", color: "var(--text-dim)", display: "grid", gap: 6 }}>
        {f.program && <div>Program&nbsp;<span style={{ color: "var(--text)" }}>{f.program}</span></div>}
        {(f.area_arcmin2 != null || f.area_footprint_arcmin2 != null) && <div>Area&nbsp;&nbsp;&nbsp;&nbsp;<span style={{ color: "var(--text)" }}>
          {f.area_arcmin2 != null && <>{fmtArea(f.area_arcmin2)} released</>}
          {f.area_footprint_arcmin2 != null && f.area_footprint_arcmin2 > (f.area_arcmin2 ?? 0) &&
            <>{f.area_arcmin2 != null ? "; " : ""}{fmtArea(f.area_footprint_arcmin2)} observed</>}</span></div>}
        {fmtCentre(f) && <div>Centre&nbsp;&nbsp;<span style={{ color: "var(--text)" }}>{fmtCentre(f)}</span></div>}
        <div>Bands&nbsp;&nbsp;&nbsp;{(f.bands ?? []).map(b => <span key={b} style={{ color: "var(--text)", marginRight: 10 }}>{b}</span>)}</div>
        <div>Pixels&nbsp;&nbsp;{f.pixscale_arcsec ?? 0.055}″ sky-cell grid</div>
        {nCells > 0 && (nCells <= 8
          ? <div>Tiles&nbsp;&nbsp;&nbsp;{nCells} sky cell{nCells === 1 ? "" : "s"} ({f.tiles!.join(", ")})</div>
          : <details><summary style={{ cursor: "pointer" }}>Tiles&nbsp;&nbsp;&nbsp;{nCells} sky cells</summary>
              <div style={{ marginTop: 4, color: "var(--text-dim)", wordBreak: "break-word" }}>{f.tiles!.join(", ")}</div>
            </details>)}
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: "1.1rem" }}>
        <Link href={`/roman/search?field=${encodeURIComponent(f.field)}`} className="mono" style={{
          display: "inline-block", padding: "8px 16px", borderRadius: 6, textDecoration: "none",
          fontSize: "0.8rem", fontWeight: 700, color: "#140d24", background: ROMAN_PURPLE, border: `1px solid ${ROMAN_PURPLE}`,
        }}>Search {short} →</Link>
        <Link href={`/roman/map?field=${encodeURIComponent(f.field)}`} className="mono" style={{
          display: "inline-block", padding: "8px 16px", borderRadius: 6, textDecoration: "none",
          fontSize: "0.8rem", fontWeight: 700, color: ROMAN_PURPLE, background: "transparent", border: `1px solid ${ROMAN_PURPLE}`,
        }}>Explore {short} →</Link>
      </div>
    </div>
  );
}

/** A field being reduced but not yet released: description, program, area and bands; no links. */
function UpcomingCard({ f }: { f: RomanField }) {
  return (
    <div className="card" style={{ padding: "1.4rem 1.5rem", borderColor: "rgba(157,107,255,0.25)", borderStyle: "dashed", marginBottom: "1.25rem", opacity: 0.92 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h2 className="page-title" style={{ fontSize: "1.25rem", color: "var(--text)" }}>{f.title}</h2>
        <span className="mono" style={{
          fontSize: "0.72rem", color: "var(--text-muted)", border: "1px solid var(--text-dim)", borderRadius: 999, padding: "2px 10px",
        }}>coming soon{f.expected && <> · {f.expected}</>}</span>
      </div>
      <p style={{ color: "var(--text-muted)", fontSize: "0.88rem", lineHeight: 1.6, margin: "0.6rem 0 1rem" }}>
        {f.description} Images and catalog are not available yet.
      </p>
      <div className="mono" style={{ fontSize: "0.78rem", color: "var(--text-dim)", display: "grid", gap: 6 }}>
        {f.program && <div>Program&nbsp;<span style={{ color: "var(--text)" }}>{f.program}</span></div>}
        {f.area_planned_arcmin2 != null && <div>Area&nbsp;&nbsp;&nbsp;&nbsp;<span style={{ color: "var(--text)" }}>≈{fmtArea(f.area_planned_arcmin2)} planned</span></div>}
        {fmtCentre(f) && <div>Centre&nbsp;&nbsp;<span style={{ color: "var(--text)" }}>{fmtCentre(f)}</span></div>}
        {(f.bands ?? []).length > 0 &&
          <div>Bands&nbsp;&nbsp;&nbsp;{f.bands.map(b => <span key={b} style={{ color: "var(--text)", marginRight: 10 }}>{b}</span>)}</div>}
      </div>
    </div>
  );
}

export default function RomanOverview() {
  const known = new Set(SEARCH_FIELDS.map(s => s.field));
  const fields = ROMAN_FIELDS.filter(f => known.has(f.field));
  return (
    <main style={{ maxWidth: "960px", margin: "0 auto", padding: "2.5rem clamp(1.25rem, 4vw, 2.5rem)" }}>
      <h1 className="page-title" style={{ fontSize: "2rem", color: "var(--text)", marginBottom: "0.4rem" }}>
        Roman <span style={{ color: ROMAN_PURPLE }}>·</span> RUNICORN
      </h1>
      <p style={{ color: "var(--text-muted)", fontSize: "0.95rem", lineHeight: 1.6, marginBottom: "2rem", maxWidth: 680 }}>
        UNICORN catalogs built from Nancy Grace Roman Space Telescope WFI imaging, with the same
        detection, photometry and photometric-redshift pipeline as the JWST catalogs.
      </p>
      {fields.map(f => <FieldCard key={f.field} f={f} />)}
      {ROMAN_UPCOMING.map(f => <UpcomingCard key={f.field} f={f} />)}
    </main>
  );
}
