"use client";
// Quick named-object labels for tables and inspectors (Steven, 2026-12-04): a ★ chip when the
// object has a name, and — for key/admin users only, never on SPAM — a small "＋ name" button that
// opens an inline name/reference form. Same store as the card's "＋ Add name" (submitLabel →
// public.object_labels, tagged with the release + RA/Dec so the name follows the object across
// releases). Pages resolve the viewer's role ONCE and pass `canAdd` (useProfile per row would
// fire a profile fetch per table row).
import { useEffect, useState, type CSSProperties } from "react";
import { labelFor, loadLabels, onLabelsChanged, submitLabel, type LabelRec } from "./objectCard";

/** Re-render on label-cache changes (load, add, positional match); kicks off loadLabels once. */
export function useLabelsTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    loadLabels().then(() => { if (alive) setTick(t => t + 1); }).catch(() => { /* no labels */ });
    const off = onLabelsChanged(() => setTick(t => t + 1));
    return () => { alive = false; off(); };
  }, []);
  return tick;
}

const chipStyle: CSSProperties = {
  fontSize: "0.66rem", fontWeight: 700, padding: "1px 7px", borderRadius: "999px", whiteSpace: "nowrap",
  background: "linear-gradient(135deg, var(--lavender), var(--pink))", color: "#1a0f2e", letterSpacing: "0.02em",
};
const inputStyle: CSSProperties = {
  background: "var(--bg)", border: "1px solid var(--border-bright)", borderRadius: "4px",
  color: "var(--text)", fontFamily: "'Space Mono', monospace", fontSize: "0.7rem", padding: "4px 7px",
};

export function LabelChip({ label }: { label: LabelRec }) {
  const tip = [label.ref, label.reference ? `ref: ${label.reference}` : "", label.z != null ? `z=${label.z}` : "", label.note].filter(Boolean).join(" · ");
  return <span className="mono" title={tip || label.name} style={chipStyle}>★ {label.name}</span>;
}

/**
 * ★ name (if any) + "＋ name" (if canAdd and the object has no name yet). Call useLabelsTick()
 * in the parent so rows re-render when names arrive. Clicks don't bubble (rows are clickable).
 */
export function LabelQuick({ field, id, ra, dec, canAdd, email, compact }: {
  field: string; id: number; ra?: number | null; dec?: number | null;
  canAdd: boolean; email: string | null; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const label = labelFor(field, id);
  if (label && !open) return <LabelChip label={label} />;
  if (!canAdd) return null;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  if (!open) {
    return (
      <button onClick={e => { stop(e); setOpen(true); setErr(""); }} className="mono"
        title="Attach a name + reference to this object (visible to everyone, searchable By Name, kept across catalog releases)"
        style={{ background: "none", border: "1px dashed var(--border-bright)", borderRadius: "4px", color: "var(--accent2)", fontSize: "0.62rem", cursor: "pointer", padding: compact ? "0 5px" : "2px 7px", whiteSpace: "nowrap", opacity: 0.85 }}>
        ＋ name
      </button>
    );
  }
  const save = async () => {
    setBusy(true); setErr("");
    const r = await submitLabel({ field, id, ra, dec, name, reference: ref, email });
    setBusy(false);
    if ("error" in r) { setErr(r.error); return; }
    setOpen(false); setName(""); setRef("");
  };
  return (
    <span onClick={stop} onKeyDown={stop} className="mono"
      style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "4px" }}>
      <input autoFocus style={{ ...inputStyle, width: "120px" }} placeholder="name" value={name}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") setOpen(false); }} />
      <input style={{ ...inputStyle, width: "130px" }} placeholder="reference (optional)" value={ref}
        onChange={e => setRef(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") setOpen(false); }} />
      <button onClick={save} disabled={busy}
        style={{ background: "var(--accent-dim)", color: "var(--accent)", border: "1px solid rgba(196,144,216,0.35)", borderRadius: "4px", padding: "3px 8px", cursor: busy ? "wait" : "pointer", fontSize: "0.66rem", fontFamily: "inherit" }}>
        {busy ? "…" : "save"}
      </button>
      <button onClick={() => setOpen(false)}
        style={{ background: "none", color: "var(--text-dim)", border: "none", cursor: "pointer", fontSize: "0.7rem" }}>✕</button>
      {err && <span style={{ color: "var(--red)", fontSize: "0.64rem" }}>{err}</span>}
    </span>
  );
}
