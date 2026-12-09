"use client";
// Roman overview. Placeholder until the first NEP release (v0.1) is on Corral and through webprep.
import { ROMAN_PURPLE } from "@/app/SideSwitch";

const BANDS = ["F087W", "F106W", "F129W", "F158W", "F184W"];

export default function RomanOverview() {
  return (
    <main style={{ maxWidth: "960px", margin: "0 auto", padding: "2.5rem clamp(1.25rem, 4vw, 2.5rem)" }}>
      <h1 className="page-title" style={{ fontSize: "2rem", color: "var(--text)", marginBottom: "0.4rem" }}>
        Roman <span style={{ color: ROMAN_PURPLE }}>·</span> RUNICORN
      </h1>
      <p style={{ color: "var(--text-muted)", fontSize: "0.95rem", lineHeight: 1.6, marginBottom: "2rem", maxWidth: 680 }}>
        UNICORN catalogs built from Nancy Grace Roman Space Telescope WFI imaging, with the same
        detection, photometry and photometric-redshift pipeline as the JWST catalogs.
      </p>

      <div className="card" style={{ padding: "1.4rem 1.5rem", borderColor: "rgba(157,107,255,0.4)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <h2 className="page-title" style={{ fontSize: "1.25rem", color: "var(--text)" }}>NEP — North Ecliptic Pole</h2>
          <span className="mono" style={{
            fontSize: "0.72rem", color: ROMAN_PURPLE, border: `1px solid ${ROMAN_PURPLE}`, borderRadius: 999, padding: "2px 10px",
          }}>v0.1 · coming soon</span>
        </div>
        <p style={{ color: "var(--text-muted)", fontSize: "0.88rem", lineHeight: 1.6, margin: "0.6rem 0 1rem" }}>
          Roman commissioning data (CAR-917 PFAC Deep Field). The first release covers one sky cell,
          about 21 arcmin², and the catalog is being built now.
        </p>
        <div className="mono" style={{ fontSize: "0.78rem", color: "var(--text-dim)", display: "grid", gap: 6 }}>
          <div>Bands&nbsp;&nbsp;&nbsp;{BANDS.map(b => <span key={b} style={{ color: "var(--text)", marginRight: 10 }}>{b}</span>)}</div>
          <div>Pixels&nbsp;&nbsp;0.055″ sky-cell grid</div>
          <div>Tiles&nbsp;&nbsp;&nbsp;1 sky cell (261p72x68y60)</div>
        </div>
      </div>
    </main>
  );
}
