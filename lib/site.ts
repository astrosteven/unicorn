// Which site this build is: the full UNICORN site (default) or the public SPAM site, a
// SPAM-mode build of this same repo (2026-12-03, Steven). Set at BUILD time only
// (NEXT_PUBLIC_SITE=spam, see scripts/build_spam.sh) — never changes at runtime.
// SPAM = CEERS only; pages Home, Catalogs, Explore, Search; public (no login, no login-only
// tools); no NIRSpec/JWST footprints, no click-photometry; v0.99/v1.0 release menu.
export const SITE: "unicorn" | "spam" = process.env.NEXT_PUBLIC_SITE === "spam" ? "spam" : "unicorn";
export const IS_SPAM = SITE === "spam";
export const SITE_NAME = IS_SPAM ? "SPAM" : "UNICORN";
/** basePath (must match next.config.ts) — prefix for hard-coded site-relative links. */
export const BASE_PATH = IS_SPAM ? "/spam" : "/unicorn";
/** Fields this site serves (SEARCH_FIELDS[].field names). null = all. */
export const SITE_FIELDS: Set<string> | null = IS_SPAM ? new Set(["CEERS"]) : null;
/** Which side of the UNICORN site this page load is: JWST (/data…) or Roman (/roman…). Fixed per
 *  full page load (module caches + field lists depend on it), so crossing sides must be a FULL
 *  navigation: SideSwitch uses window.location, and each side's layout reloads if it finds itself
 *  rendered under the wrong side (e.g. after client-side back/forward). */
export const SIDE: "jwst" | "roman" =
  !IS_SPAM && typeof window !== "undefined" && window.location.pathname.startsWith(`${BASE_PATH}/roman`) ? "roman" : "jwst";
export const IS_ROMAN = SIDE === "roman";
/** A site route on THIS side: "/data/x" stays on JWST, becomes "/roman/x" on the Roman side.
 *  Use for links between the pages both sides share (Search, My Queries, Inspect). */
export function sidePath(p: string): string {
  return IS_ROMAN ? p.replace(/^\/data(?=\/|\?|$)/, "/roman") : p;
}
