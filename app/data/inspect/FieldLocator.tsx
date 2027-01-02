"use client";
// Field locator for the Inspect card — the small depth-mask panel from unicorn_bioplots: the
// field's depth tiers (grey = shallow … white = deepest; transparent = no coverage) with the
// object ringed in red. Thumbnails + north-up TAN WCS come from scripts/make_depthmask_thumbs.py
// (public/depthmasks/<prefix>.{png,json}). Fields without a thumbnail render nothing.
import { useEffect, useState } from "react";
import { BASE_PATH } from "@/lib/site";

type Meta = { w: number; h: number; crval: [number, number]; crpix: [number, number]; cdelt: [number, number]; ntier: number };
const _meta: Record<string, Promise<Meta | null>> = {};
function loadMeta(prefix: string): Promise<Meta | null> {
  if (!(prefix in _meta)) {
    _meta[prefix] = fetch(`${BASE_PATH}/depthmasks/${prefix}.json`)
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
  }
  return _meta[prefix];
}

// Gnomonic (TAN) RA/Dec → PNG pixel (0-based, row 0 = north/top).
function toPix(m: Meta, ra: number, dec: number): [number, number] | null {
  const r = Math.PI / 180, a0 = m.crval[0] * r, d0 = m.crval[1] * r, a = ra * r, d = dec * r;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
  if (!(cosc > 0)) return null;
  const xi = Math.cos(d) * Math.sin(a - a0) / cosc;
  const eta = (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cosc;
  const x = xi / r / m.cdelt[0] + m.crpix[0] - 1;
  const y = eta / r / m.cdelt[1] + m.crpix[1] - 1;
  return [x, m.h - 1 - y];
}

export function FieldLocator({ prefix, field, ra, dec, tier, size = 170 }:
  { prefix: string; field: string; ra: number; dec: number; tier?: number | string | null; size?: number }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    let live = true;
    setMeta(null);
    loadMeta(prefix).then(m => { if (live) setMeta(m); });
    return () => { live = false; };
  }, [prefix]);
  if (!meta) return null;
  const p = toPix(meta, ra, dec);
  const sc = size / Math.max(meta.w, meta.h);
  const W = Math.round(meta.w * sc), H = Math.round(meta.h * sc);
  const inside = p && p[0] >= 0 && p[1] >= 0 && p[0] < meta.w && p[1] < meta.h;
  return (
    <div style={{ width: `${size}px` }}>
      <div style={{ position: "relative", width: `${size}px`, height: `${size}px`, background: "#000", border: "1px solid var(--border)", borderRadius: "4px", overflow: "hidden" }}
        title={`${field} depth tiers (grey = shallow … white = deepest); red ring = this object. North up, East left.`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${BASE_PATH}/depthmasks/${prefix}.png`} alt={`${field} depth-tier map with this object circled`}
          width={W} height={H}
          style={{ position: "absolute", left: (size - W) / 2, top: (size - H) / 2, imageRendering: "pixelated" }} />
        {inside && (
          <div style={{ position: "absolute", left: (size - W) / 2 + (p![0] + 0.5) * sc - 8, top: (size - H) / 2 + (p![1] + 0.5) * sc - 8,
            width: 16, height: 16, border: "3px solid #ff3b3b", borderRadius: "50%", boxSizing: "border-box", boxShadow: "0 0 0 1px rgba(0,0,0,0.6)" }} />
        )}
        <div className="mono" style={{ position: "absolute", right: 4, top: 2, fontSize: "0.55rem", color: "#bcaadd" }}>N↑ E←</div>
      </div>
      <div className="mono" style={{ fontSize: "0.6rem", color: "var(--text-muted)", marginTop: "3px", textAlign: "center" }}>
        {field} · tier {tier ?? "—"} of {meta.ntier}{!inside && " · off map"}
      </div>
    </div>
  );
}
