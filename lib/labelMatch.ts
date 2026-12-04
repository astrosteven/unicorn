// Pure helpers for putting user-submitted object names (public.object_labels) on the right object
// of whichever catalog release a field is served at. Object ids differ between releases, so each
// label row records the release it was made on (`version`) plus its RA/Dec; on any other release
// the label is re-attached to the nearest object within LABEL_MATCH_ARCSEC, or dropped (better no
// name than a name on the wrong source). No React / Supabase imports: unit-testable with plain node.

export const LABEL_MATCH_ARCSEC = 0.5;

export type LabelRow = {
  field: string; obj_id: number; ra: number | null; dec: number | null;
  version: string | null;   // release the id belongs to; null = pre-2026-12 row (see user_remap)
};
export type Placement =
  | { kind: "id"; id: number }   // show on this id of the served release
  | { kind: "match" }            // needs a positional match against the served release's index
  | { kind: "drop" };            // no counterpart in the served release

/** Where does a user label go in release `served`? `remap` = labels.json user_remap
 *  ("field:v0.99id" → {ver: id|null}) for the pre-version-column rows. */
export function placeUserLabel(
  row: LabelRow, served: string,
  remap: Record<string, Record<string, number | null>> | undefined,
): Placement {
  const key = `${row.field}:${row.obj_id}`;
  const hasPos = row.ra != null && row.dec != null && Number.isFinite(row.ra) && Number.isFinite(row.dec);
  if (row.version == null) {
    // Legacy rows (no version column value): v0.99 ids. Same rule as labelForRelease always had.
    if (served === "0.99") return { kind: "id", id: row.obj_id };
    const m = remap?.[key];
    if (!m) return { kind: "id", id: row.obj_id };        // added after v1.0 went live: current id
    const nid = m[served];
    return nid == null ? { kind: "drop" } : { kind: "id", id: nid };
  }
  if (row.version === served) return { kind: "id", id: row.obj_id };
  // Precomputed v0.99 → served mapping (same positional rule, built offline) wins when present.
  if (row.version === "0.99") {
    const m = remap?.[key];
    if (m && served in m) return m[served] == null ? { kind: "drop" } : { kind: "id", id: m[served]! };
  }
  return hasPos ? { kind: "match" } : { kind: "drop" };
}

/** For each point, the id of the nearest index object within `tolArcsec`, else null.
 *  O(N+M): 1″ grid over the index (RA scaled by cos δ of the first object). */
export function matchNearest(
  points: { ra: number; dec: number }[],
  idx: { id: number[]; ra: number[]; dec: number[] },
  tolArcsec = LABEL_MATCH_ARCSEC,
): (number | null)[] {
  const n = Math.min(idx.id.length, idx.ra.length, idx.dec.length);
  if (!n) return points.map(() => null);
  const cell = Math.max(tolArcsec, 1) / 3600;
  const cosd = Math.cos((idx.dec[0] * Math.PI) / 180) || 1;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = `${Math.floor((idx.ra[i] * cosd) / cell)},${Math.floor(idx.dec[i] / cell)}`;
    const a = grid.get(k); if (a) a.push(i); else grid.set(k, [i]);
  }
  const tol = tolArcsec / 3600;
  return points.map(p => {
    const gx = Math.floor((p.ra * cosd) / cell), gy = Math.floor(p.dec / cell);
    let best = -1, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
        const ddx = (idx.ra[i] - p.ra) * Math.cos((p.dec * Math.PI) / 180), ddy = idx.dec[i] - p.dec;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 < bd) { bd = d2; best = i; }
      }
    }
    return best >= 0 && Math.sqrt(bd) <= tol ? idx.id[best] : null;
  });
}

/** "alice@utexas.edu" → "alice" (compact editor tag for tables). */
export function shortEmail(e: string | null | undefined): string {
  if (!e) return "—";
  const at = e.indexOf("@");
  return at > 0 ? e.slice(0, at) : e;
}

/** Compact "when" for an ISO timestamp relative to `now` (ms): "just now", "5m", "3h", "2d", else date. */
export function shortWhen(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toISOString().slice(0, 10);
}
