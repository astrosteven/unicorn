"use client";
import { useState } from "react";
import dynamic from "next/dynamic";
import { CATALOG_NOTES, FIELD_GROUPS, fieldOf, groupCatalogs } from "@/lib/fieldGroups";

// Bare pan/zoom fitsgl color viewer (replaces the DSS/Aladin preview). It touches WebGL on
// import, so load it client-only (ssr:false) like the Explore map.
const FieldFitsglViewer = dynamic(() => import("./FieldFitsglViewer"), {
  ssr: false,
  loading: () => <div style={{ width: "100%", height: "420px", background: "#0d0a1a", borderRadius: 6 }} />,
});

const FIELDS = [
  {
    id: "ceers",
    name: "CEERS",
    full: "Cosmic Evolution Early Release Science — the CEERS region of the EGS (single-tile reduction)",
    ra: 214.825,
    dec: 52.825,
    fov: 0.25,
    area: "106 arcmin²",
    imaging: "JWST NIRCam + HST ACS/WFC3",
    filters: ["F435W","F606W","F814W","F070W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F360M","F410M","F430M","F444W","F460M","F470N","F480M","F098M","F105W","F125W","F140W","F160W"],
    program: "CEERS (ERS 1345), MINERVA (GO 7814), SPAM (GO 8559)",
    notes: "Custom UNICORN single-tile reduction",
  },
  {
    id: "egs",
    name: "EGS",
    full: "Extended Groth Strip — full-field catalog",
    ra: 214.825,
    dec: 52.825,
    fov: 0.25,
    area: "171 arcmin²",
    imaging: "JWST NIRCam + HST ACS/WFC3",
    filters: ["F435W","F606W","F814W","F070W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F360M","F410M","F430M","F444W","F460M","F470N","F480M","F098M","F105W","F125W","F140W","F160W"],
    program: "CEERS (ERS 1345), MINERVA (GO 7814), SPAM (GO 8559)",
    notes: "Custom UNICORN reduction, two tiles (NE + SW) merged into one catalog",
  },
  {
    id: "goods-s",
    name: "GOODS-S",
    full: "Great Observatories Origins Deep Survey South",
    ra: 53.122,
    dec: -27.805,
    fov: 0.20,
    area: "214 arcmin²",
    imaging: "JWST NIRCam + HST ACS/WFC3",
    filters: ["F435W","F606W","F775W","F814W","F850L","F070W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F410M","F430M","F444W","F460M","F480M","F098M","F105W","F125W","F140W","F160W"],
    program: "JADES (GO 1180, 1210)",
    notes: "v1.0: CAMPFIRE reduction, four tiles (east, south, north, west) merged into one catalog. Earlier releases used the JADES DR5 imaging",
  },
  {
    id: "goods-n",
    name: "GOODS-N",
    full: "Great Observatories Origins Deep Survey North",
    ra: 189.228,
    dec: 62.238,
    fov: 0.20,
    area: "121 arcmin²",
    imaging: "JWST NIRCam + HST ACS/WFC3",
    filters: ["F435W","F606W","F775W","F814W","F850L","F070W","F090W","F115W","F150W","F162M","F182M","F187N","F200W","F210M","F277W","F300M","F335M","F356W","F405N","F410M","F430M","F444W","F460M","F105W","F125W","F140W","F160W"],
    program: "JADES (GO 1180, 1210)",
    notes: "v1.0: CAMPFIRE reduction. Earlier releases used the JADES DR5 imaging",
  },
  {
    id: "primer-cosmos",
    name: "PRIMER-COSMOS",
    full: "Public Release IMaging for Extragalactic Research — COSMOS",
    ra: 150.119,
    dec: 2.206,
    fov: 0.30,
    area: "262 arcmin²",
    imaging: "JWST NIRCam + HST ACS",
    filters: ["F435W","F606W","F814W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F360M","F410M","F430M","F444W","F460M","F480M","F105W","F125W","F140W","F160W"],
    program: "PRIMER (GO 1837), COSMOS-Web (GO 1727), MINERVA (GO 7814), COSMOS-3D (GO 5893)",
    notes: "Custom UNICORN reduction",
  },
  {
    id: "primer-uds",
    name: "PRIMER-UDS",
    full: "Public Release IMaging for Extragalactic Research — Ultra Deep Survey",
    ra: 34.406,
    dec: -5.189,
    fov: 0.30,
    area: "253 arcmin²",
    imaging: "JWST NIRCam + HST ACS",
    filters: ["F435W","F606W","F814W","F070W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F360M","F410M","F430M","F444W","F460M","F480M"],
    program: "PRIMER (GO 1837), MINERVA (GO 7814)",
    notes: "Custom UNICORN reduction",
  },
  {
    id: "ngdeep",
    name: "NGDEEP",
    full: "Next Generation Deep Extragalactic Exploratory Public Survey",
    ra: 53.261,
    dec: -27.856,
    fov: 0.10,
    area: "18 arcmin²",
    imaging: "JWST NIRCam",
    filters: ["F435W","F606W","F775W","F814W","F850L","F115W","F150W","F200W","F277W","F356W","F444W"],
    program: "NGDEEP (GO 2079), MIDIS (GTO 1283)",
    notes: "Custom UNICORN reduction",
  },
  {
    id: "a2744",
    name: "Abell 2744",
    full: "Abell 2744 Galaxy Cluster",
    ra: 3.588,
    dec: -30.400,
    fov: 0.15,
    area: "92 arcmin²",
    imaging: "JWST NIRCam",
    filters: ["F070W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F360M","F410M","F430M","F444W","F460M","F480M"],
    program: "UNCOVER (GO 2561), GLASS (ERS 1324), MegaScience (GO 4111), ALT (GO 3516), DDT (GO 2756)",
    notes: "Custom UNICORN reduction",
  },
  {
    id: "cosmos",
    name: "COSMOS",
    full: "Cosmic Evolution Survey — full-field catalog",
    ra: 150.119,
    dec: 2.206,
    fov: 0.35,
    area: "1274 arcmin²",
    imaging: "JWST NIRCam + HST ACS/WFC3",
    filters: ["F435W","F606W","F814W","F090W","F115W","F140M","F150W","F162M","F182M","F200W","F210M","F250M","F277W","F300M","F335M","F356W","F360M","F410M","F430M","F444W","F460M","F480M","F098M"],
    program: "COSMOS-Web (GO 1727), COSMOS-3D (GO 5893)",
    notes: "Custom UNICORN reduction, 20 tiles merged into one catalog",
  },
];

// Accent colors cycling through the UNICORN palette
const FIELD_COLORS = [
  "#8e6bb8","#b07cc6","#d48ec9","#6b51a3",
  "#4a3a8a","#ef9fcd","#ffb3d9","#b07cc6","#d48ec9",
];

const prefixOf = (f: { id: string }) => f.id.replace(/-/g, "");
const GROUPED = groupCatalogs(FIELDS, prefixOf);

// Release history, shown at the bottom of the page (Steven, 2026-12-24).
const RELEASES: { v: string; text: string }[] = [
  { v: "v1.0", text: "The current release. GOODS-S v1.0 is built on the CAMPFIRE reduction: four tiles merged into one catalog that covers the whole field, including the NGDEEP pointing. GOODS-N v1.0 is also built on CAMPFIRE. The other fields (CEERS, EGS, PRIMER-COSMOS, PRIMER-UDS, A2744, COSMOS) are at v1.0 now." },
  { v: "v0.999", text: "The releases of GOODS-S and GOODS-N built on the JADES DR5 imaging, and of NGDEEP built on the NGDEEP team's reduction. All of these are encompassed by the v1.0 releases: GOODS-S v1.0 covers both the JADES GOODS-S area and NGDEEP, and GOODS-N v1.0 replaces the JADES-based GOODS-N. NGDEEP is served as v0.999; the GOODS-S and GOODS-N v0.999 files are kept, but those two are not offered in the release menu." },
  { v: "v0.99", text: "The October 2026 release of all nine catalogs, kept unchanged for reproducibility. Choose it in the catalog-release menu on the Search page, or download it under Previous releases on the Catalogs page." },
];

export default function FieldsPage() {
  const [selected, setSelected] = useState("egs");
  const field = FIELDS.find(f => f.id === selected)!;
  const note = CATALOG_NOTES[prefixOf(field)];
  const parent = fieldOf(prefixOf(field));
  // The parent field's full-field catalog (first in its group), for the breadcrumb link.
  const parentPrefix = parent ? FIELD_GROUPS.find(g => g.field === parent)?.catalogs[0] : undefined;
  const parentEntry = parentPrefix && parentPrefix !== prefixOf(field) ? FIELDS.find(f => prefixOf(f) === parentPrefix) : undefined;

  return (
    <main className="m-main" style={{ padding: "3rem 2rem", maxWidth: "1100px", margin: "0 auto" }}>

      {/* Header */}
      <div style={{ marginBottom: "2.5rem" }}>
        <h1 className="page-title" style={{ fontSize: "2rem", color: "var(--text)", marginBottom: "6px" }}>
          Survey Fields
        </h1>
        <p style={{ color: "var(--text-muted)", fontSize: "0.95rem" }}>
          UNICORN covers six JWST survey fields with nine catalogs. In EGS, COSMOS and GOODS-S, a
          full-field catalog is joined by a separately reduced catalog of a sub-region (CEERS,
          PRIMER-COSMOS, NGDEEP). Select a catalog to view its sky coverage and properties.
        </p>
      </div>

      <div className="m-stack" style={{ display: "grid", gridTemplateColumns: "240px 1fr", gap: "1.5rem", alignItems: "start" }}>

        {/* Field list */}
        <div className="m-fieldlist" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {GROUPED.map(g => (
            <div key={g.field} style={{ display: "flex", flexDirection: "column", gap: "6px", marginBottom: "8px" }}>
              <div className="mono" style={{ fontSize: "0.66rem", letterSpacing: "0.14em", color: "var(--text-dim)", padding: "0 2px", textTransform: "uppercase" }}>
                {g.field} field
              </div>
          {g.items.map(f => { const i = FIELDS.indexOf(f); const n = CATALOG_NOTES[prefixOf(f)]; return (
            <button
              key={f.id}
              onClick={() => setSelected(f.id)}
              style={{
                background: selected === f.id ? "rgba(176,124,198,0.12)" : "var(--bg-card)",
                border: `1px solid ${selected === f.id ? "var(--border-bright)" : "var(--border)"}`,
                borderLeft: `3px solid ${selected === f.id ? FIELD_COLORS[i] : "transparent"}`,
                borderRadius: "6px",
                padding: "10px 14px",
                textAlign: "left",
                cursor: "pointer",
                transition: "all 0.15s",
              }}
            >
              <div style={{
                fontFamily: "var(--serif)",
                fontSize: "1rem",
                fontWeight: 600,
                letterSpacing: "-0.015em",
                color: selected === f.id ? FIELD_COLORS[i] : "var(--text)",
              }}>
                {f.name}
              </div>
              <div className="m-label" style={{ fontSize: "0.72rem", color: "var(--text-dim)", marginTop: "2px" }}>
                {f.area}
                {n?.within ? ` · within ${n.within}${n.tile ? ` (${n.tile})` : ""}` : g.items.length > 1 ? " · full field" : ""}
              </div>
            </button>
          ); })}
            </div>
          ))}
        </div>

        {/* Field detail */}
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>

          {/* Sky viewer */}
          <div className="card" style={{ overflow: "hidden", borderRadius: "8px" }}>
            <FieldFitsglViewer prefix={field.id.replace(/-/g, "")} name={field.name} />
          </div>

          {/* Metadata grid */}
          <div className="card" style={{ padding: "1.25rem" }}>
            <div style={{ marginBottom: "1rem" }}>
              {parent && (
                <div className="mono" style={{ fontSize: "0.68rem", letterSpacing: "0.12em", color: "var(--text-dim)", marginBottom: "4px", textTransform: "uppercase" }}>
                  {parentEntry ? (
                    <button onClick={() => setSelected(parentEntry.id)} className="mono"
                      style={{ background: "none", border: "none", padding: 0, font: "inherit", letterSpacing: "inherit", textTransform: "inherit", color: "var(--accent)", cursor: "pointer", textDecoration: "underline" }}>
                      {parent} field
                    </button>
                  ) : <>{parent} field</>}
                  {note?.tile ? <> › {note.tile}</> : null} › {field.name}
                </div>
              )}
              <h2 style={{ fontFamily: "var(--serif)", fontSize: "1.35rem", fontWeight: 600, letterSpacing: "-0.015em", color: "var(--accent)", marginBottom: "4px" }}>
                {field.name}
              </h2>
              <p className="m-text" style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>{field.full}</p>
              {note?.about && (
                <div className="m-text" style={{
                  marginTop: "0.85rem", padding: "0.7rem 0.9rem", borderRadius: "6px",
                  background: "rgba(176,124,198,0.08)", border: "1px solid var(--border)",
                  borderLeft: "3px solid var(--accent)", fontSize: "0.83rem", lineHeight: 1.5, color: "var(--text)",
                }}>
                  {note.about}
                </div>
              )}
            </div>

            <div className="m-text" style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
              gap: "12px 24px",
              fontSize: "0.83rem",
            }}>
              {[
                { label: "RA, Dec", value: `${field.ra.toFixed(3)}°, ${field.dec.toFixed(3)}°` },
                { label: "Area", value: field.area },
                { label: "Imaging", value: field.imaging },
                { label: "Program", value: field.program },
                { label: "Reduction", value: field.notes },
              ].map(item => (
                <div key={item.label}>
                  <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.08em", marginBottom: "2px" }}>
                    {item.label.toUpperCase()}
                  </div>
                  <div style={{ color: "var(--text)" }}>{item.value}</div>
                </div>
              ))}
            </div>

            {/* Filter list */}
            <div style={{ marginTop: "1rem" }}>
              <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", letterSpacing: "0.08em", marginBottom: "6px" }}>
                FILTERS
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                {field.filters.map(filt => (
                  <span key={filt} className="mono" style={{
                    fontSize: "0.72rem",
                    padding: "2px 8px",
                    borderRadius: "3px",
                    background: "var(--accent-dim)",
                    color: "var(--accent)",
                    border: "1px solid rgba(196,144,216,0.2)",
                  }}>
                    {filt}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Catalog releases */}
      <div className="card" style={{ padding: "1.25rem", marginTop: "2.5rem" }}>
        <h2 style={{ fontFamily: "var(--serif)", fontSize: "1.35rem", fontWeight: 600, letterSpacing: "-0.015em", color: "var(--accent)", marginBottom: "10px" }}>
          Catalog releases
        </h2>
        <div style={{ display: "flex", flexDirection: "column", gap: "12px", color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: 1.6 }}>
          {RELEASES.map(r => (
            <div key={r.v} style={{ display: "grid", gridTemplateColumns: "70px 1fr", gap: "12px" }}>
              <span className="mono" style={{ color: "var(--accent)", fontSize: "0.85rem" }}>{r.v}</span>
              <span>{r.text}</span>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
