"use client";
// LIVE grayscale postage-stamp montage for the inspector. Replaces the pre-baked per-band
// montage PNG: on mount we fetch the RAW SCI cutout pixels from the Worker (fetchStamp) and
// render a labelled grid of <canvas> cells client-side. A single "hardness" slider (k)
// re-stretches every cell INSTANTLY with no refetch — the raw Float32 pixels stay in state,
// so moving the slider just repaints the canvases. On any error (endpoint down / unsupported
// field / not signed in) we fall back to the existing pre-baked <StampMontage> PNG.
import { useEffect, useMemo, useRef, useState } from "react";
import { computeBreaks, curvePath, type BreakPz, type BandBreak } from "@/lib/lyaBreak";
import { fetchStamp, type StampResult } from "@/lib/photometry";
import { fetchFitsglStamp, fitsglStampAvailable } from "@/lib/fitsglStamp";
import { StampMontage } from "@/app/data/_card/objectCard";

// Display cell size (px on screen). Cutouts are ~51px @ 30 mas ≈ 1.5″; we upscale them
// nearest-neighbor to this so faint structure reads (matches the old montage's cell scale).
const CELL_PX = 96;

// Stretch "hardness" persisted across objects + sessions. The display range is symmetric
// about 0 (mosaics are sky-subtracted): [-k·noise, +k·noise], inverted so sources are dark.
// Default tuned HARD (unicorn_bioplots look) so faint flux reads dark.
const STRETCH_KEY = "unicorn_stampStretch";
const DEFAULT_K = 2.5;
const K_MIN = 1, K_MAX = 12;
// Lyα-break markers (Inspect page only): P(z) curves + edge ticks; on/off persisted.
const BREAK_KEY = "unicorn_stampBreakMarks";
const BREAK_ORANGE = "#ff6a00", BREAK_BLUE = "#1f6fe0";

function loadK(): number {
  if (typeof window === "undefined") return DEFAULT_K;
  const raw = window.localStorage.getItem(STRETCH_KEY);
  const v = raw == null ? NaN : Number(raw);
  return Number.isFinite(v) && v >= K_MIN && v <= K_MAX ? v : DEFAULT_K;
}

export function LiveStampMontage({
  field, ra, dec, bands, fallbackUrl, aperSNR, breakPz,
}: { field: string; ra: number; dec: number; bands?: string[]; fallbackUrl?: string;
  /** Per-band 0.2" native-aperture S/N (flux_aper_native / fluxerr_aper_empirical), keyed by
   *  lowercase band — shown under each cell so the detection significance sits with the cutout. */
  aperSNR?: Record<string, number>;
  /** Object's P(z) + z_a → Lyα-break markers on each stamp (see lib/lyaBreak.ts). */
  breakPz?: BreakPz }) {
  const [stamp, setStamp] = useState<StampResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [k, setK] = useState<number>(DEFAULT_K);
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);

  // Read the persisted hardness on mount (client-only; avoids SSR localStorage access).
  useEffect(() => { setK(loadK()); }, []);
  const [showBreak, setShowBreak] = useState(true);
  useEffect(() => { try { setShowBreak(window.localStorage.getItem(BREAK_KEY) !== "0"); } catch { /* */ } }, []);
  const onBreak = (v: boolean) => { setShowBreak(v); try { window.localStorage.setItem(BREAK_KEY, v ? "1" : "0"); } catch { /* */ } };
  const shownBands = stamp ? stamp.bands.map(b => b.band).join(",") : "";
  const breaks = useMemo(
    () => (breakPz && shownBands ? computeBreaks(shownBands.split(","), breakPz) : null),
    [breakPz, shownBands]);

  // Fetch raw pixels whenever the object changes. Cached in the fetchStamp module cache, so
  // a precached (or re-opened) object resolves instantly. Errors OR a >20s stall → PNG fallback
  // (the Worker fetches each band over Digest+byte-range; a slow/hung request shouldn't leave
  // the montage stuck on "loading cutouts…" forever).
  useEffect(() => {
    let live = true;
    setStamp(null); setFailed(false); setProgress(null);
    const timer = setTimeout(() => { if (live) setFailed(true); }, 20000);
    const onProg = (loaded: number, total: number) => { if (live && total) setProgress({ loaded, total }); };
    // Prefer the public fitsgl fpack tiles (static/CDN, no auth, no 3 GB byte-range) when the field
    // has them and an explicit band list is given; fall back to the Worker /stamp path (native
    // mosaics), then — if that yields nothing — the pre-baked PNG (handled by `failed`/empty below).
    const load = async (): Promise<StampResult> => {
      if (bands && bands.length && fitsglStampAvailable(field)) {
        try {
          const s = await fetchFitsglStamp(field, ra, dec, bands, 25, onProg);
          if (s.bands.length) return s;
        } catch { /* fall back to the Worker path */ }
      }
      return fetchStamp(field, ra, dec, undefined, bands, onProg);
    };
    load()
      .then(s => { if (live) { clearTimeout(timer); setStamp(s); } })
      .catch(() => { if (live) { clearTimeout(timer); setFailed(true); } });
    return () => { live = false; clearTimeout(timer); };
    // bandKey in deps so a band-list change refetches; field/ra/dec identify the object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field, ra, dec, bands ? bands.join(",") : ""]);

  const onK = (v: number) => {
    setK(v);
    try { window.localStorage.setItem(STRETCH_KEY, String(v)); } catch { /* private mode */ }
  };

  // Endpoint down / unsupported field / not signed in → graceful pre-baked PNG fallback.
  if (failed) return fallbackUrl ? <StampMontage url={fallbackUrl} /> : null;
  // Worker 200'd but couldn't read ANY band (e.g. a field whose mosaics aren't wired/named for the
  // Worker yet — like NGDEEP) → fall back to the pre-baked PNG rather than an empty "all unavailable" grid.
  if (stamp && stamp.bands.length === 0 && fallbackUrl) return <StampMontage url={fallbackUrl} />;

  return (
    <div style={{ width: "100%", marginTop: "1rem" }}>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "10px", marginBottom: "6px" }}>
        <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace" }}>
          CUTOUTS <span style={{ color: "var(--text-dim)" }}>(SCI · sky-subtracted · dark = flux · each ≈{(stamp?.arcsec ?? 1.5).toFixed(1)}″×{(stamp?.arcsec ?? 1.5).toFixed(1)}″)</span>
        </div>
        {breakPz && (
          <label className="mono" title="P(z) along each stamp (filter blue edge → red edge): orange = high-z part placed by its Lyα break, blue = low-z part placed by its Balmer/4000 Å break. Ticks = break at z_a; orange frame = band fully blueward of it."
            style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "0.68rem", color: "var(--text-muted)", marginLeft: "auto", cursor: "pointer" }}>
            <input type="checkbox" checked={showBreak} onChange={e => onBreak(e.target.checked)} />
            <span style={{ color: BREAK_ORANGE }}>Lyα</span>/<span style={{ color: "#5c9cff" }}>Balmer</span> break
          </label>
        )}
        <label className="mono" style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.68rem", color: "var(--text-muted)", marginLeft: breakPz ? undefined : "auto" }}>
          stretch
          <input type="range" min={K_MIN} max={K_MAX} step={0.25} value={k}
            onChange={e => onK(Number(e.target.value))} style={{ width: "120px" }} />
          <span style={{ color: "var(--text-dim)", width: "2.4em", textAlign: "right" }}>{k.toFixed(2)}σ</span>
        </label>
      </div>
      {stamp == null
        ? (
          <div style={{ padding: "1rem 0" }}>
            <div className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)", marginBottom: "6px" }}>
              loading cutouts…{progress ? ` ${progress.loaded}/${progress.total} bands` : ""}
            </div>
            <div style={{ maxWidth: "360px", height: "7px", borderRadius: "4px", background: "var(--bg)", border: "1px solid var(--border)", overflow: "hidden" }}>
              <div style={{
                height: "100%", borderRadius: "4px",
                background: "linear-gradient(90deg, var(--accent), var(--accent2))",
                width: progress && progress.total ? `${Math.round((progress.loaded / progress.total) * 100)}%` : "30%",
                transition: "width 200ms ease",
                animation: progress ? undefined : "unicornStampIndet 1.1s ease-in-out infinite alternate",
              }} />
            </div>
            <style>{"@keyframes unicornStampIndet { from { margin-left: 0; width: 22%; } to { margin-left: 78%; width: 22%; } }"}</style>
          </div>
        )
        : (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              {stamp.bands.map(b => (
                <StampCell key={b.band} band={b.band} w={b.w} h={b.h} noise={b.noise} pixels={b.pixels} k={k}
                  snr={aperSNR?.[b.band.toLowerCase()]} brk={showBreak ? breaks?.[b.band] : undefined} />
              ))}
            </div>
            {stamp.errors && stamp.errors.length > 0 && (
              <div className="mono" style={{ fontSize: "0.64rem", color: "var(--amber)", marginTop: "8px" }}
                title={stamp.errors.map(e => `${e.band}: ${e.error}`).join("\n")}>
                {stamp.errors.length} band{stamp.errors.length === 1 ? "" : "s"} unavailable: {stamp.errors.map(e => e.band).join(", ")}
                {stamp.errors.every(e => e.error === "no coverage at this position") && " (no image coverage at this position)"}
              </div>
            )}
          </>
        )}
    </div>
  );
}

// One band's cell: label above a <canvas> holding the grayscale-stretched cutout. Renders
// the w×h float patch into an ImageData at native resolution, then upscales nearest-neighbor
// (imageSmoothingEnabled=false) to CELL_PX. Re-runs whenever k (the slider) changes.
function StampCell({
  band, w, h, noise, pixels, k, snr, brk,
}: { band: string; w: number; h: number; noise: number; pixels: Float32Array; k: number; snr?: number; brk?: BandBreak }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Symmetric range about 0. A guard for degenerate noise so we never divide by 0.
    const lo = -k * noise;
    const span = 2 * k * noise || 1;

    // Native-resolution grayscale → ImageData. Inverted so bright flux (v large) → dark;
    // NaN (off-image) → white. g = (1 - clamp((v - lo)/span, 0, 1)) * 255.
    const img = ctx.createImageData(w, h);
    const d = img.data;
    for (let i = 0; i < pixels.length; i++) {
      const v = pixels[i];
      let g: number;
      if (Number.isNaN(v)) {
        g = 255;
      } else {
        let t = (v - lo) / span;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        g = Math.round((1 - t) * 255);
      }
      const o = i * 4;
      d[o] = g; d[o + 1] = g; d[o + 2] = g; d[o + 3] = 255;
    }

    // Blit native px into an offscreen canvas, then draw it upscaled with smoothing off so
    // pixels stay crisp (astro orientation preserved: row-major, no flip).
    const off = document.createElement("canvas");
    off.width = w; off.height = h;
    off.getContext("2d")!.putImageData(img, 0, 0);

    canvas.width = CELL_PX; canvas.height = CELL_PX;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, CELL_PX, CELL_PX);
    ctx.drawImage(off, 0, 0, w, h, 0, 0, CELL_PX, CELL_PX);
  }, [w, h, noise, pixels, k]);

  return (
    <div style={{ textAlign: "center" }}>
      <div className="mono" style={{ fontSize: "0.62rem", color: "var(--text-muted)", marginBottom: "2px", whiteSpace: "nowrap" }}>{band}</div>
      <div style={{ position: "relative", width: `${CELL_PX + 2}px`, height: `${CELL_PX + 2}px`, margin: "0 auto",
        outline: brk?.dropped ? `2px solid ${BREAK_ORANGE}` : undefined, outlineOffset: "1px", borderRadius: "4px" }}>
        <canvas
          ref={canvasRef}
          style={{ width: `${CELL_PX}px`, height: `${CELL_PX}px`, background: "#fff", border: "1px solid var(--border)", borderRadius: "4px", display: "block", imageRendering: "pixelated" }}
        />
        {brk && (
          <svg width={CELL_PX} height={CELL_PX} viewBox={`0 0 ${CELL_PX} ${CELL_PX}`} aria-hidden="true"
            style={{ position: "absolute", left: 1, top: 1, pointerEvents: "none" }}>
            {curvePath(brk.lo, CELL_PX, 28) && <path d={curvePath(brk.lo, CELL_PX, 28)} fill="rgba(60,140,255,0.30)" stroke={BREAK_BLUE} strokeWidth={1.5} />}
            {curvePath(brk.ly, CELL_PX, 28) && <path d={curvePath(brk.ly, CELL_PX, 28)} fill="rgba(255,106,0,0.30)" stroke={BREAK_ORANGE} strokeWidth={1.5} />}
            {brk.tick != null && (() => { const x = brk.tick * CELL_PX; return (<>
              <polygon points={`${x - 6},0 ${x + 6},0 ${x},10`} fill={BREAK_ORANGE} />
              <polygon points={`${x - 6},${CELL_PX} ${x + 6},${CELL_PX} ${x},${CELL_PX - 10}`} fill={BREAK_ORANGE} />
            </>); })()}
          </svg>
        )}
      </div>
      {/* 0.2" native-aperture S/N (native flux / empirical err) — muted; amber when a non-detection (<3σ). */}
      {snr != null && Number.isFinite(snr) && (
        <div className="mono" title="0.2″-aperture S/N (native flux / empirical error)"
          style={{ fontSize: "0.58rem", marginTop: "2px", whiteSpace: "nowrap",
            color: snr >= 3 ? "var(--text-muted)" : "var(--amber)" }}>
          S/N {snr.toFixed(1)}
        </div>
      )}
      {brk && (brk.pLy >= 0.01 || brk.pLo >= 0.01) && (
        <div className="mono" title="Share of P(z) that puts the Lyα (orange) / Balmer-4000 Å (blue) break inside this filter"
          style={{ fontSize: "0.56rem", whiteSpace: "nowrap" }}>
          {brk.pLy >= 0.01 && <span style={{ color: "#ff9d5c" }}>Lyα {brk.pLy.toFixed(2)}</span>}
          {brk.pLy >= 0.01 && brk.pLo >= 0.01 && " "}
          {brk.pLo >= 0.01 && <span style={{ color: "#7fb8ff" }}>4k {brk.pLo.toFixed(2)}</span>}
        </div>
      )}
    </div>
  );
}
