// Lyα-break markers for the Inspect stamp montage.
//
// Each stamp's width stands for its filter's bandpass (blue edge left, red edge right), so an x
// position is a wavelength and therefore a redshift. We draw the object's real P(z) along the
// bottom of every stamp:
//   • orange = the high-z part of P(z), placed by its Lyα break   (λ = 1216 Å · (1+z))
//   • blue   = the low-z part, placed by its Balmer/4000 Å break   (λ = 4000 Å · (1+z))
// The high/low split is the log-midpoint between z_a and the low-z solution whose 4000 Å break
// lands where z_a's Lyα break does: 1+z_split = sqrt(1216/4000)·(1+z_a) ≈ 0.551·(1+z_a).
// Curves are densities per µm on ONE shared height scale across the montage. Edge ticks mark the
// break at z_a; a band entirely blueward of it gets an orange frame.

// 50%-of-peak throughput edges (µm) from the filter curves (HST/ACS, JWST/NIRCam,
// Roman WFI v8 effective areas), computed 2027-01-01 from ~/filters.
export const FILTER_EDGES: Record<string, [number, number]> = {
  F435W: [0.388, 0.480], F475W: [0.404, 0.548], F606W: [0.477, 0.709], F775W: [0.700, 0.851],
  F814W: [0.706, 0.892], F850L: [0.830, 0.951],
  F070W: [0.622, 0.781], F090W: [0.796, 1.005], F115W: [1.014, 1.281], F140M: [1.331, 1.478],
  F150W: [1.332, 1.668], F162M: [1.542, 1.712], F182M: [1.722, 1.968], F187N: [1.864, 1.884],
  F200W: [1.755, 2.225], F210M: [1.993, 2.201], F250M: [2.413, 2.594], F277W: [2.416, 3.126],
  F300M: [2.829, 3.155], F335M: [3.178, 3.538], F356W: [3.140, 3.979], F360M: [3.427, 3.813],
  F405N: [4.029, 4.074], F410M: [3.865, 4.301], F430M: [4.167, 4.398], F444W: [3.881, 4.985],
  F460M: [4.516, 4.747], F470N: [4.685, 4.732], F480M: [4.663, 4.977],
  F062W: [0.483, 0.759], F087W: [0.761, 0.981], F106W: [0.933, 1.197], F129W: [1.126, 1.450],
  F146W: [0.926, 1.997], F158W: [1.384, 1.780], F184W: [1.680, 2.000], F213W: [1.959, 2.307],
};

const LYA = 0.1216, BAL = 0.40;   // µm
const NSAMP = 48;                  // samples across a stamp

export type BreakPz = { zgrid: number[]; pz: number[]; za: number };
export type BandBreak = {
  ly: number[]; lo: number[];      // per-sample density, already divided by the shared max (0..1)
  tick: number | null;             // fraction across the stamp where z_a's break falls (null = outside)
  dropped: boolean;                // band entirely blueward of z_a's break
  pLy: number; pLo: number;        // share of P(z) placing the break in this filter
};

// Linear interpolation of P on a monotonic grid (0 outside).
function interp(zg: number[], p: number[], z: number): number {
  const n = zg.length;
  if (!n || z < zg[0] || z > zg[n - 1]) return 0;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (zg[m] <= z) lo = m; else hi = m; }
  const t = zg[hi] === zg[lo] ? 0 : (z - zg[lo]) / (zg[hi] - zg[lo]);
  return p[lo] + t * (p[hi] - p[lo]);
}

// ∫P dz over [z1,z2] restricted to one side of zSplit (trapezoid on the grid).
function integ(zg: number[], p: number[], z1: number, z2: number, zMin: number, zMax: number): number {
  const a = Math.max(z1, zMin), b = Math.min(z2, zMax);
  if (!(b > a)) return 0;
  const steps = 64, h = (b - a) / steps;
  let s = 0;
  for (let k = 0; k <= steps; k++) s += (k === 0 || k === steps ? 0.5 : 1) * interp(zg, p, a + k * h);
  return s * h;
}

export function computeBreaks(bands: string[], bp: BreakPz): Record<string, BandBreak> | null {
  const { zgrid, pz, za } = bp;
  if (!zgrid?.length || zgrid.length !== pz?.length || !Number.isFinite(za) || za < 3) return null;
  // Normalise P(z) to unit integral over the grid.
  let tot = 0;
  for (let i = 0; i + 1 < zgrid.length; i++) tot += 0.5 * (pz[i] + pz[i + 1]) * (zgrid[i + 1] - zgrid[i]);
  if (!(tot > 0)) return null;
  const p = pz.map(v => v / tot);
  const zSplit = Math.sqrt(1216 / 4000) * (1 + za) - 1;
  const zTop = zgrid[zgrid.length - 1];
  const lamZa = LYA * (1 + za);
  const raw: Record<string, { ly: number[]; lo: number[]; a: number; c: number }> = {};
  let mx = 0;
  for (const b of bands) {
    const e = FILTER_EDGES[b.toUpperCase()];
    if (!e) continue;
    const [a, c] = e, ly: number[] = [], lo: number[] = [];
    for (let k = 0; k <= NSAMP; k++) {
      const l = a + (c - a) * k / NSAMP;
      const zl = l / LYA - 1, zb = l / BAL - 1;
      ly.push(zl > zSplit ? interp(zgrid, p, zl) / LYA : 0);   // density per µm (dz/dλ = 1/λ_rest)
      lo.push(zb <= zSplit && zb >= 0 ? interp(zgrid, p, zb) / BAL : 0);
    }
    mx = Math.max(mx, ...ly, ...lo);
    raw[b] = { ly, lo, a, c };
  }
  const out: Record<string, BandBreak> = {};
  for (const [b, r] of Object.entries(raw)) {
    out[b] = {
      ly: r.ly.map(v => (mx > 0 ? v / mx : 0)),
      lo: r.lo.map(v => (mx > 0 ? v / mx : 0)),
      tick: lamZa > r.a && lamZa < r.c ? (lamZa - r.a) / (r.c - r.a) : null,
      dropped: r.c <= lamZa,
      pLy: integ(zgrid, p, r.a / LYA - 1, r.c / LYA - 1, zSplit, zTop),
      pLo: integ(zgrid, p, r.a / BAL - 1, r.c / BAL - 1, 0, zSplit),
    };
  }
  return out;
}

// SVG path for a curve along the bottom of a `size`-px cell, max height `hmax` px.
export function curvePath(v: number[], size: number, hmax: number): string {
  if (!v.some(x => x > 0.002)) return "";
  const n = v.length - 1;
  return `M0 ${size} ` + v.map((y, k) => `L${(size * k / n).toFixed(1)} ${(size - hmax * y).toFixed(1)}`).join(" ") + ` L${size} ${size} Z`;
}
