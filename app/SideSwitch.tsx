"use client";
// JWST ⇄ Roman slider in the top bar. Shown only to accounts with the `roman` key (lib/access.ts).
// JWST (gold) on the left → /data, Roman (purple) on the right → /roman. The side shown follows
// the URL; the last side chosen is remembered in localStorage. Crossing sides is a FULL page
// load (not router.push): field lists and caches are fixed per load by lib/site.ts SIDE.
import { BASE_PATH } from "@/lib/site";
import { startSideHaze } from "@/app/SideHaze";

export const JWST_GOLD = "#f0c040";
export const ROMAN_PURPLE = "#9d6bff";
export const SIDE_KEY = "unicorn_side";

export default function SideSwitch({ side }: { side: "jwst" | "roman" }) {
  const go = (to: "jwst" | "roman") => {
    if (to === side) return;
    try { localStorage.setItem(SIDE_KEY, to); } catch { /* private mode */ }
    // Purple haze toward Roman, gold toward JWST — fades in here, out on the new page (SideHaze).
    startSideHaze(to, () => window.location.assign(`${BASE_PATH}${to === "jwst" ? "/data" : "/roman"}`));
  };
  const roman = side === "roman";
  const label = (s: "jwst" | "roman", text: string, color: string) => (
    <button type="button" onClick={() => go(s)} aria-pressed={side === s}
      style={{
        position: "relative", zIndex: 1, flex: 1, border: "none", background: "transparent", cursor: "pointer",
        fontFamily: "'Space Mono', monospace", fontWeight: 700, fontSize: "0.78rem", letterSpacing: "0.1em",
        color: side === s ? "#140d24" : color, padding: "0 12px", transition: "color 0.2s",
      }}>{text}</button>
  );
  return (
    <div role="group" aria-label="Telescope: JWST or Roman"
      title={roman ? "Switch to the JWST side" : "Switch to the Roman side"}
      onKeyDown={e => { if (e.key === "ArrowLeft") go("jwst"); if (e.key === "ArrowRight") go("roman"); }}
      style={{
        position: "relative", display: "flex", alignItems: "stretch", width: 172, height: 32,
        borderRadius: 999, padding: 3, background: "rgba(255,255,255,0.06)",
        border: `1px solid ${roman ? ROMAN_PURPLE : JWST_GOLD}`,
        boxShadow: `0 0 14px ${roman ? "rgba(157,107,255,0.35)" : "rgba(240,192,64,0.3)"}`,
        transition: "border-color 0.25s, box-shadow 0.25s",
      }}>
      <span aria-hidden style={{
        position: "absolute", top: 3, bottom: 3, left: roman ? "calc(50% + 1px)" : 3, width: "calc(50% - 4px)",
        borderRadius: 999, background: roman ? ROMAN_PURPLE : JWST_GOLD,
        transition: "left 0.25s ease, background 0.25s",
      }} />
      {label("jwst", "JWST", JWST_GOLD)}
      {label("roman", "ROMAN", ROMAN_PURPLE)}
    </div>
  );
}
