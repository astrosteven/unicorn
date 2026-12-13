"use client";
import { useEffect, useState } from "react";
import { ROMAN_FIELDS, ROMAN_MULTI_RELEASE, defaultRomanRelease, romanReleases, setRomanRelease, type RomanField } from "@/lib/romanFields";

// Per-field Roman release picker (manifest schema 2: fields with >1 live release, e.g. A3128 v0.2 / v0.1).
// The choice is stored per field and applied by a full reload, so search, cards, cutouts, the map and
// inspections all use that release. Rendered only after mount (the choice lives in localStorage).
function useMounted() { const [m, setM] = useState(false); useEffect(() => setM(true), []); return m; }

export function RomanReleaseSelect({ f, compact }: { f: RomanField; compact?: boolean }) {
  const mounted = useMounted();
  const rs = romanReleases(f);
  if (!mounted || rs.length < 2) return null;
  const def = defaultRomanRelease(f);
  const off = f.version !== def;
  const col = off ? "var(--amber)" : "var(--text-dim)";
  return (
    <label className="mono" title={rs.find(r => r.version === f.version)?.notes ?? `${f.field} catalog release`}
      style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.72rem", color: col }}>
      {compact ? f.field : `${f.field} release`}
      <select value={f.version} onChange={e => setRomanRelease(f.field, e.target.value)} aria-label={`${f.field} release`}
        style={{
          background: "transparent", color: off ? "var(--amber)" : "var(--accent)",
          border: `1px solid ${off ? "var(--amber)" : "var(--border)"}`, borderRadius: "4px",
          padding: "3px 6px", fontSize: "0.72rem", fontFamily: "'Space Mono', monospace", cursor: "pointer",
        }}>
        {rs.map(r => (
          <option key={r.version} value={r.version} style={{ background: "#0b0817", color: "#e8e0f0" }}>
            v{r.version}{r.version === def ? " (current)" : ""}{r.label ? ` — ${r.label}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

/** All multi-release fields' pickers in a row (Search card). */
export default function RomanReleaseMenu() {
  if (!ROMAN_MULTI_RELEASE.length) return null;
  return <span style={{ display: "inline-flex", gap: "12px", flexWrap: "wrap" }}>
    {ROMAN_MULTI_RELEASE.map(f => <RomanReleaseSelect key={f.field} f={f} compact={ROMAN_MULTI_RELEASE.length > 1} />)}
  </span>;
}

/** One-line notice on every Roman page while a field is on a non-default release. */
export function RomanReleaseNotice() {
  const mounted = useMounted();
  if (!mounted) return null;
  const off = ROMAN_FIELDS.filter(f => romanReleases(f).length > 1 && f.version !== defaultRomanRelease(f));
  if (!off.length) return null;
  return (
    <div className="mono" style={{
      padding: "6px clamp(1.25rem, 4vw, 2.5rem)", fontSize: "0.74rem", color: "var(--amber)",
      borderBottom: "1px solid var(--border)", background: "rgba(255,190,80,0.06)",
    }}>
      {off.map(f => {
        const def = defaultRomanRelease(f);
        return (
          <span key={f.field} style={{ marginRight: "14px" }}>
            Showing {f.field} release v{f.version} (current is v{def}).
            <button onClick={() => setRomanRelease(f.field, def)} className="mono" style={{
              background: "transparent", border: "1px solid var(--amber)", color: "var(--amber)", borderRadius: "4px",
              padding: "1px 8px", fontSize: "0.72rem", cursor: "pointer", marginLeft: "6px",
            }}>switch to v{def}</button>
          </span>
        );
      })}
    </div>
  );
}
