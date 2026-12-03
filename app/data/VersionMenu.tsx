"use client";
import { useEffect, useState } from "react";
import { CATALOG_VERSIONS, V10_FIELDS, activeCatalogVersion, setCatalogVersion } from "@/lib/catalogVersion";

// Catalog release picker, shown on the Search page next to the query tabs. The choice also applies
// to Explore / Inspect / object cards (they read the same setting). Rendered only after mount:
// the choice comes from localStorage, so rendering it in static HTML would mismatch on hydration.
export default function VersionMenu() {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => { setV(activeCatalogVersion()); }, []);
  if (!v) return null;
  const v10 = [...V10_FIELDS].join(", ");
  const title = v === "1.0"
    ? `Catalog release v1.0${v10 ? ` (${v10}; other fields still serve v0.99 until their v1.0 is out)` : ""}. Switch to v0.99 to see the previous release.`
    : "Showing the previous release (v0.99) for every field. Switch back to v1.0 for the current release.";
  return (
    <label title={title} className="mono" style={{
      display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.72rem",
      color: v === "1.0" ? "var(--text-dim)" : "var(--amber)",
    }}>
      catalog release
      <select
        value={v}
        onChange={e => setCatalogVersion(e.target.value)}
        aria-label="Catalog release"
        style={{
          background: "transparent", color: v === "1.0" ? "var(--accent)" : "var(--amber)",
          border: `1px solid ${v === "1.0" ? "var(--border)" : "var(--amber)"}`, borderRadius: "4px",
          padding: "3px 6px", fontSize: "0.72rem", fontFamily: "'Space Mono', monospace", cursor: "pointer",
        }}
      >
        {CATALOG_VERSIONS.map(x => (
          <option key={x} value={x} style={{ background: "#0b0817", color: "#e8e0f0" }}>
            v{x}{x === "1.0" ? " (current)" : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

// One-line notice for the OTHER data pages while the viewer has the previous release selected on
// Search, so a remembered v0.99 choice is never invisible.
export function OldReleaseNotice({ hide }: { hide?: boolean }) {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => { setV(activeCatalogVersion()); }, []);
  if (hide || !v || v === "1.0") return null;
  return (
    <div className="mono" style={{
      padding: "6px clamp(1.25rem, 4vw, 2.5rem)", fontSize: "0.74rem", color: "var(--amber)",
      borderBottom: "1px solid var(--border)", background: "rgba(255,190,80,0.06)",
    }}>
      Showing the previous catalog release (v{v}), chosen on the Search page.{" "}
      <button onClick={() => setCatalogVersion("1.0")} className="mono" style={{
        background: "transparent", border: "1px solid var(--amber)", color: "var(--amber)", borderRadius: "4px",
        padding: "1px 8px", fontSize: "0.72rem", cursor: "pointer", marginLeft: "6px",
      }}>switch to v1.0</button>
    </div>
  );
}
