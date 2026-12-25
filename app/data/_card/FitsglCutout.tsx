"use client";
// On-the-fly color cutout rendered from a field's fitsgl tile pyramid — the SAME
// WebGL trilogy color the /data/map viewer shows, generated client-side at the
// object's sky position with NO pre-baked PNG.
//
// How it works (all frozen @fitsgl/core public API — see node_modules/@fitsgl/core):
//  - loadFitsglConfig(base + "/fitsgl.json") fetches + validates + URL-resolves the
//    producer config (bands with precomputed trilogy stats + a weighted default view).
//  - We derive the controlled ViewerConfig exactly as <FitsExplorer> does, via the
//    exported pure helpers (explorerBandsFromConfig / defaultViewFromConfig /
//    defaultExplorerState / deriveViewerConfig). CEERS' defaultView is an RGB trilogy,
//    which derives to a `multiband` (faithful weighted-trilogy) view.
//  - A bare <FitsViewer> (NOT <FitsExplorer> — that has no ref handle) is mounted at a
//    small fixed size. On ready we reproduce the explorer's `applyTrilogyFromStats`:
//    viewer.applyTrilogy([per-band stats], trilogyParams) + setStretchMode('trilogy'),
//    then getWcs() + skyToPix(ra,dec) -> setCenter, and setZoom for the target FOV.
//  - The <FitsViewer> React wrapper destroys the core viewer + every band pyramid on
//    unmount, so no WebGL context leaks as cards open/close.
//
// MUST be client-only (WebGL2 + window): consumers dynamic-import it with { ssr:false }.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FitsViewer, type FitsViewerHandle } from "@fitsgl/core/react";
import { FITSGL_CORRAL_ROOT, fitsglDirFor, loadFitsglWithFallback } from "@/lib/fitsglSource";
import { ROMAN_FIELDS, romanFitsglBase } from "@/lib/romanFields";
import {
  type FitsglConfig,
  type ViewerConfig,
  skyToPix,
  DEFAULT_TRILOGY_PARAMS,
  type TrilogyParams,
  type TrilogyStats,
} from "@fitsgl/core";
import {
  explorerBandsFromConfig,
  defaultViewFromConfig,
  defaultExplorerState,
  deriveViewerConfig,
} from "@fitsgl/core/react";

// Trilogy scaling knobs matched to campfire (campfire.hollisakins.com / COSMOS-Web
// defaults). Applied over each field's own per-band stats, so it recomputes the same
// stretch campfire uses — no tile rebuild needed. Shared by the map (MapViewer) too.
export const CAMPFIRE_TRILOGY = { noiselum: 0.12, satpercent: 0.01, noisesig: 2.0, noisesig0: 2.0 };
// On-card color "stretch" (hardness) = the trilogy noise-luminance floor; higher lifts faint flux.
// Persisted so it carries across cards, and defaulted a bit harder than the map's 0.12 (the card
// color usually wants more punch). The on-card slider overrides only this one trilogy param.
const COLOR_NLUM_KEY = "unicorn_colorNoiselum";
const DEFAULT_COLOR_NLUM = 0.18;
const COLOR_NLUM_MIN = 0.05, COLOR_NLUM_MAX = 0.45;
function loadColorNlum(): number {
  if (typeof window === "undefined") return DEFAULT_COLOR_NLUM;
  const v = Number(window.localStorage.getItem(COLOR_NLUM_KEY));
  return Number.isFinite(v) && v >= COLOR_NLUM_MIN && v <= COLOR_NLUM_MAX ? v : DEFAULT_COLOR_NLUM;
}

// Per-field fitsgl base URL. Only fields present here render an on-the-fly cutout;
// others render nothing (the card simply omits the color panel). Extend as each
// field's tiles come online on Corral. Keys match SEARCH_FIELDS[].field.
// Corral bases; the actual read goes R2-first via lib/fitsglSource (Corral fallback).
const FITSGL_ROOT = FITSGL_CORRAL_ROOT;
export const FITSGL_BASE: Record<string, string> = {
  "CEERS":         `${FITSGL_ROOT}/ceers`,
  "GOODS-S":       `${FITSGL_ROOT}/${fitsglDirFor("GOODS-S", "goodss")}`,   // v0.99/v0.999 → JADES tiles
  "GOODS-N":       `${FITSGL_ROOT}/${fitsglDirFor("GOODS-N", "goodsn")}`,   // v1.0 → CAMPFIRE tiles
  "A2744":         `${FITSGL_ROOT}/a2744`,
  "NGDEEP":        `${FITSGL_ROOT}/ngdeep`,
  "PRIMER-COSMOS": `${FITSGL_ROOT}/primercosmos`,
  "PRIMER-UDS":    `${FITSGL_ROOT}/primeruds`,
  "EGS":           `${FITSGL_ROOT}/egs`,
  "COSMOS":        `${FITSGL_ROOT}/cosmos`,
  // Roman fields (Corral unicorn/Roman/fitsgl/<prefix>, read R2-first via lib/fitsglSource) — from the manifest.
  ...Object.fromEntries(ROMAN_FIELDS.map(f => [f.field, romanFitsglBase(f)])),
};

// The default cutout field of view, arcsec (matches the retired static RGB stamp).
const DEFAULT_FOV_ARCSEC = 2.4;
// Rendered pixel size of the cutout (CSS px; the GL backing store is × devicePixelRatio).
const CUTOUT_PX = 200;

// Resolve `?data=<mirror>` for local testing: if a fitsgl mirror lives under the
// override at /fitsgl/<slug>, point there; else use the live Corral base. The slug is
// the last path segment of the live base (e.g. "ceers").
function resolveBase(field: string): string | null {
  const live = FITSGL_BASE[field];
  if (!live) return null;
  if (typeof window !== "undefined") {
    const o = new URLSearchParams(window.location.search).get("data");
    if (o) {
      const slug = live.replace(/\/$/, "").split("/").pop();
      return `${o.replace(/\/$/, "")}/fitsgl/${slug}`;
    }
  }
  return live;
}

// Module-scoped cache: a field's resolved FitsglConfig + derived ViewerConfig +
// per-band trilogy stats are built at most once per session (a card reopen is instant).
type Prepared = {
  fitsgl: FitsglConfig;
  viewer: ViewerConfig;
  params: TrilogyParams;
  // Whether the derived view is a single band or the weighted multiband composite.
  single: boolean;
  // Per-band precomputed trilogy stats, in the SAME order the render source's bands are
  // built (view.bands for multiband, [view.band] for single) — exactly what
  // viewer.applyTrilogy() expects. null if any active band lacks precomputed stats.
  stats: TrilogyStats[] | null;
};
const _prepCache: Record<string, Prepared> = {};
const _prepPromise: Record<string, Promise<Prepared>> = {};

async function prepare(base: string): Promise<Prepared> {
  if (base in _prepCache) return _prepCache[base];
  if (base in _prepPromise) return _prepPromise[base];
  _prepPromise[base] = (async () => {
    const { config: fitsgl } = await loadFitsglWithFallback(base);   // R2 first, Corral fallback
    const eb = explorerBandsFromConfig(fitsgl);
    const state = defaultExplorerState(eb, defaultViewFromConfig(fitsgl));
    const viewer = deriveViewerConfig(eb, state);
    // Trilogy knobs: producer's defaultView, overridden to CAMPFIRE's scaling
    // (noiselum 0.12 / satpercent 0.01 / noisesig 2) so our color matches campfire.
    const params: TrilogyParams = { ...DEFAULT_TRILOGY_PARAMS, ...state.trilogyParams, ...CAMPFIRE_TRILOGY };
    // Active band names, in render-source order, straight from the derived view.
    const v = viewer.view;
    const names =
      v.mode === "single" ? [v.band] : v.mode === "rgb" ? [v.r, v.g, v.b] : v.bands.map((b) => b.band);
    const raw = names.map((n) => eb.find((b) => b.name === n)?.trilogy);
    const stats = raw.every((s) => s !== undefined) ? (raw as TrilogyStats[]) : null;
    const prep: Prepared = { fitsgl, viewer, params, single: v.mode === "single", stats };
    _prepCache[base] = prep;
    return prep;
  })();
  try {
    return await _prepPromise[base];
  } catch (e) {
    delete _prepPromise[base]; // allow retry
    throw e;
  }
}

// Reproduce <FitsExplorer>'s `applyTrilogyFromStats`: drive the faithful, color-
// preserving trilogy from the producer's precomputed global per-band stats (no tile
// rescan), so the color matches the /data/map viewer exactly and is stable on the
// first paint. Returns false if the viewer mode hasn't settled or a band lacks stats.
function applyTrilogy(viewer: any, prep: Prepared, override?: Partial<TrilogyParams>): boolean {
  if (prep.stats === null) return false;
  const expectedMode = prep.single ? "single" : "multiband";
  if (viewer.sourceMode !== expectedMode) return false;
  // Per-instance stretch override (e.g. a harder stretch for the inspection view) —
  // merged at render time so the shared per-field prep cache is untouched.
  const params = override && Object.keys(override).length ? { ...prep.params, ...override } : prep.params;
  viewer.applyTrilogy(prep.single ? prep.stats[0] : prep.stats, params);
  viewer.setStretchMode("trilogy");
  return true;
}

type Status = "loading" | "ready" | "empty";

export function FitsglCutout({
  field,
  ra,
  dec,
  fovArcsec = DEFAULT_FOV_ARCSEC,
  trilogy,
  showLabel = true,
  sources,
  onSourceClick,
}: {
  field: string;
  ra: number;
  dec: number;
  fovArcsec?: number;
  trilogy?: Partial<TrilogyParams>;  // per-instance stretch override
  showLabel?: boolean;
  // Catalog sources to outline on the cutout. a/b are semi-axes IN IMAGE PIXELS (already
  // ×kron); theta in degrees (THETA_IMAGE). target = the source the card is centered on.
  sources?: { id: number; x: number; y: number; a: number; b: number; theta: number; target?: boolean }[];
  onSourceClick?: (id: number) => void;
}) {
  const base = useMemo(() => resolveBase(field), [field]);
  const [status, setStatus] = useState<Status>(base ? "loading" : "empty");
  const [prep, setPrep] = useState<Prepared | null>(null);
  // @fitsgl/core tile fetches have no timeout: a transient Corral stall during the viewer's
  // first tile load leaves it drawing nothing forever (onFrame never fires, onError never
  // throws) → permanent spinner. reloadKey remounts the viewer to retry a stalled load.
  const [reloadKey, setReloadKey] = useState(0);
  const retriesRef = useRef(0);
  const handleRef = useRef<FitsViewerHandle | null>(null);
  // Latest target, read by the (construction-fixed) onFrame trampoline.
  const targetRef = useRef({ ra, dec, fovArcsec });
  targetRef.current = { ra, dec, fovArcsec };
  const trilogyRef = useRef(trilogy);
  trilogyRef.current = trilogy;
  const placedRef = useRef(false);
  // Segmap-style source overlay: outline each catalog source (Kron ellipse) on the cutout,
  // computed by mapping image-pixel ellipse points through the viewer's imageToScreen (so it
  // tracks the display's zoom/flip/rotation exactly). Recomputed for a few frames after the
  // camera settles / the target changes. boxRef = the cutout box (for client→local coords).
  const boxRef = useRef<HTMLDivElement>(null);
  const [ellipses, setEllipses] = useState<{ id: number; pts: string; target: boolean }[]>([]);
  // Aperture-overlay on/off toggle (default on). Only surfaced when this cutout has sources.
  const [showAper, setShowAper] = useState(true);
  // On-card color stretch (persisted noiselum), live-adjustable via the slider below the cutout.
  const [nlum, setNlum] = useState(DEFAULT_COLOR_NLUM);
  const nlumRef = useRef(nlum);
  nlumRef.current = nlum;
  useEffect(() => { setNlum(loadColorNlum()); }, []);   // client-only persisted read
  // Re-apply the trilogy live when the stretch changes (viewer already mounted → no remount).
  useEffect(() => {
    const v = handleRef.current?.getViewer();
    if (v && prep) applyTrilogy(v, prep, { ...trilogyRef.current, noiselum: nlum });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nlum, prep]);

  // Fetch + derive the field's config (cached). Nothing renders if the field has no
  // fitsgl tiles, or if the config fails to load (graceful — the card omits the panel).
  useEffect(() => {
    if (!base) {
      setStatus("empty");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    setPrep(null);
    placedRef.current = false;
    prepare(base)
      .then((p) => {
        if (cancelled) return;
        setPrep(p);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(`[cutout] ${field}: failed to load fitsgl config:`, err);
        setStatus("empty");
      });
    return () => {
      cancelled = true;
    };
  }, [base, field]);

  // Native pixel scale (arcsec/px) from the first band's grid; 0.03 for CEERS.
  const pixelScale = useMemo(() => {
    const g = prep?.fitsgl.dataset.bands[0]?.grid?.pixelScaleArcsec;
    return g && g > 0 ? g : 0.03;
  }, [prep]);

  // Center on the target sky position and zoom to the requested FOV. Called once the
  // viewer is up and again on the first drawn frame (the construction-time fitToImage
  // runs before onReady, so we must (re)assert our camera). Idempotent-ish: re-running
  // just re-sets the same center/zoom.
  const placeCamera = useCallback(() => {
    const h = handleRef.current;
    if (!h || !prep) return false;
    const viewer = h.getViewer();
    if (!viewer) return false;
    const wcs = viewer.getWcs();
    if (!wcs) return false;
    const t = targetRef.current;
    const px = skyToPix(wcs, t.ra, t.dec);
    if (!Number.isFinite(px.x) || !Number.isFinite(px.y)) return false;
    h.setCenter(px.x, px.y);
    // zoom = drawing-buffer px per native px. We want `fov` arcsec to span CUTOUT_PX
    // CSS px; native px across that fov = fov / pixelScale; zoom (CSS-px basis) = CSS
    // px / native px. (hiDpiLevels is off, so the level tracks the CSS zoom.)
    const nativeAcross = t.fovArcsec / pixelScale;
    if (nativeAcross > 0) h.setZoom(CUTOUT_PX / nativeAcross);
    return true;
  }, [prep, pixelScale]);

  const onReady = useCallback(
    (h: FitsViewerHandle) => {
      handleRef.current = h;
      const viewer = h.getViewer();
      if (viewer && prep) applyTrilogy(viewer, prep, { ...trilogyRef.current, noiselum: nlumRef.current });
      placeCamera();
    },
    [prep, placeCamera]
  );

  // Re-center when the target object changes while the viewer is already up. Flipping
  // through the inspector queue WITHIN one field keeps `base`/`field` the same, so the
  // config-load effect above doesn't re-run and the mounted viewer persists — nothing
  // else moves the camera. Without this the cutout keeps showing the previous object
  // (only cross-field / freshly-mounted flips happened to update). Idempotent: on the
  // very first placement `placedRef` is still false, so onFrame owns the initial place.
  useEffect(() => {
    if (placedRef.current) placeCamera();
  }, [ra, dec, fovArcsec, placeCamera]);

  // First drawn frame: re-assert the camera (survives construction fitToImage), retry
  // the trilogy if the mode wasn't settled at onReady, then reveal the canvas.
  const onFrame = useCallback(() => {
    if (!placedRef.current) {
      const viewer = handleRef.current?.getViewer();
      if (viewer && prep) applyTrilogy(viewer, prep, { ...trilogyRef.current, noiselum: nlumRef.current });
      const ok = placeCamera();
      if (ok) {
        placedRef.current = true;
        setStatus("ready");
      }
    }
  }, [prep, placeCamera]);

  // Watchdog: if the viewer hasn't drawn its first frame within the grace period (a stalled
  // Corral tile fetch), remount it to retry; after a couple of tries, give up to "empty" so the
  // card shows nothing rather than an eternal spinner.
  useEffect(() => {
    if (!prep || status !== "loading") return;
    const t = setTimeout(() => {
      if (retriesRef.current < 2) {
        retriesRef.current += 1;
        placedRef.current = false;
        setReloadKey((k) => k + 1);   // remount <FitsViewer> → fresh tile fetch
      } else {
        setStatus("empty");
      }
    }, 11000);
    return () => clearTimeout(t);
  }, [prep, status, reloadKey]);

  // Recompute the source-ellipse overlay once the cutout is drawn + whenever the target or
  // source list changes. Poll a handful of frames so we catch the camera settling (the view
  // is static afterwards — no pan/zoom), then stop.
  useEffect(() => {
    if (status !== "ready" || !sources || !sources.length) { setEllipses([]); return; }
    let raf = 0, n = 0;
    const compute = () => {
      const h = handleRef.current, box = boxRef.current;
      if (h && box) {
        const rect = box.getBoundingClientRect();
        const N = 28;
        const out: { id: number; pts: string; target: boolean }[] = [];
        for (const s of sources) {
          const th = (s.theta || 0) * Math.PI / 180, ct = Math.cos(th), stt = Math.sin(th);
          const pts: string[] = [];
          let ok = true;
          for (let k = 0; k < N; k++) {
            const phi = (2 * Math.PI * k) / N;
            const ix = s.x + s.a * Math.cos(phi) * ct - s.b * Math.sin(phi) * stt;
            const iy = s.y + s.a * Math.cos(phi) * stt + s.b * Math.sin(phi) * ct;
            const p = h.imageToScreen(ix, iy);
            if (!p) { ok = false; break; }
            pts.push(`${(p.x - rect.left).toFixed(1)},${(p.y - rect.top).toFixed(1)}`);
          }
          if (ok) out.push({ id: s.id, pts: pts.join(" "), target: !!s.target });
        }
        setEllipses(out);
      }
      if (++n < 24) raf = requestAnimationFrame(compute);
    };
    compute();
    return () => cancelAnimationFrame(raf);
  }, [status, ra, dec, fovArcsec, sources]);

  if (!base || status === "empty") return null;

  return (
    <div style={{ marginTop: showLabel ? "1rem" : 0 }}>
      {showLabel && (
        <div style={{ fontSize: "0.7rem", color: "var(--text-dim)", fontFamily: "'Space Mono', monospace", marginBottom: "4px" }}>
          COLOR <span style={{ color: "var(--text-dim)" }}>(fitsgl · ~{fovArcsec.toFixed(1)}″)</span>
        </div>
      )}
      <div
        ref={boxRef}
        style={{
          position: "relative",
          width: CUTOUT_PX,
          height: CUTOUT_PX,
          border: "1px solid var(--border)",
          borderRadius: "6px",
          overflow: "hidden",
          background: "#0d0a1a",
        }}
      >
        {prep && (
          <FitsViewer
            key={reloadKey}
            ref={handleRef}
            config={prep.viewer}
            onReady={onReady}
            onFrame={onFrame}
            onError={(err) => {
              console.error(`[cutout] ${field}: FitsViewer error:`, err);
              setStatus("empty");
            }}
            style={{
              width: "100%",
              height: "100%",
              // Hidden until the first color frame has painted at the right position,
              // so the card never flashes the whole-field fit view or a blank canvas.
              opacity: status === "ready" ? 1 : 0,
              transition: "opacity 0.15s ease",
              // Purely a thumbnail: no pan/zoom interaction on the card.
              pointerEvents: "none",
            }}
          />
        )}
        {status === "loading" && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <div
              style={{
                width: "22px",
                height: "22px",
                borderRadius: "50%",
                border: "3px solid rgba(196,144,216,0.25)",
                borderTopColor: "var(--accent)",
                animation: "unicorn-spin 0.9s linear infinite",
              }}
            />
          </div>
        )}
        {status === "ready" && showAper && ellipses.length > 0 && (
          <svg width={CUTOUT_PX} height={CUTOUT_PX} viewBox={`0 0 ${CUTOUT_PX} ${CUTOUT_PX}`}
               style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
            {ellipses.map(e => (
              <polygon key={e.id} points={e.pts}
                fill={e.target ? "rgba(240,192,112,0.06)" : "none"}
                stroke={e.target ? "var(--amber)" : "rgba(130,180,255,0.85)"}
                strokeWidth={e.target ? 1.8 : 1}
                onClick={onSourceClick ? () => onSourceClick(e.id) : undefined}
                style={{ pointerEvents: onSourceClick ? "auto" : "none", cursor: onSourceClick ? "pointer" : "default" }}>
                <title>{`ID ${e.id}${e.target ? " (this source)" : ""}`}</title>
              </polygon>
            ))}
          </svg>
        )}
        {status === "ready" && sources && sources.length > 0 && (
          <button onClick={() => setShowAper(s => !s)}
            title={showAper ? "Hide photometry apertures" : "Show photometry apertures"}
            style={{ position: "absolute", top: 6, right: 6, zIndex: 3, pointerEvents: "auto",
              fontFamily: "'Space Mono', monospace", fontSize: "0.58rem", lineHeight: 1,
              background: showAper ? "rgba(240,192,112,0.9)" : "rgba(13,10,26,0.72)",
              color: showAper ? "#0d0a1a" : "var(--text-muted)",
              border: `1px solid ${showAper ? "var(--amber)" : "var(--border)"}`,
              borderRadius: "4px", padding: "3px 6px", cursor: "pointer", backdropFilter: "blur(2px)" }}>
            ⬭ aper
          </button>
        )}
      </div>
      {showLabel && (
        <label className="mono" style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "5px", width: CUTOUT_PX, fontSize: "0.62rem", color: "var(--text-muted)" }}>
          stretch
          <input
            type="range" min={COLOR_NLUM_MIN} max={COLOR_NLUM_MAX} step={0.01} value={nlum}
            onChange={(e) => { const v = Number(e.target.value); setNlum(v); try { window.localStorage.setItem(COLOR_NLUM_KEY, String(v)); } catch { /* private mode */ } }}
            aria-label="color stretch (trilogy noise floor)"
            style={{ flex: 1 }}
          />
          <span style={{ color: "var(--text-dim)", width: "2.4em", textAlign: "right" }}>{nlum.toFixed(2)}</span>
        </label>
      )}
      <style>{`@keyframes unicorn-spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

export default FitsglCutout;
