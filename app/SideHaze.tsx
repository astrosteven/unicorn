"use client";
// Transient colour haze for the JWST ⇄ Roman switch: purple going to Roman, gold going to JWST.
// The switch is a full page load (lib/site.ts SIDE), so the haze is split in two halves:
//   startSideHaze(to)  — on click: fade a haze IN over the current page, remember it in
//                        sessionStorage, then call `navigate` once it's up.
//   <SideHaze />       — mounted in the root layout: on the new page, if a haze was just started,
//                        show it at full strength and fade it OUT.
// Purely decorative: pointer-events none; prefers-reduced-motion skips the fades.
import { useEffect, useState } from "react";

const KEY = "unicorn_side_haze";
const FADE_IN_MS = 280;
const HOLD_MS = 200;
const FADE_OUT_MS = 750;
const PEAK = 1;   // opacity of the overlay element; the colours below carry the transparency

function hazeBackground(to: "jwst" | "roman"): string {
  const [r, g, b] = to === "roman" ? [157, 107, 255] : [240, 192, 64];
  return `radial-gradient(ellipse at 50% 35%, rgba(${r},${g},${b},0.50) 0%, rgba(${r},${g},${b},0.32) 55%, rgba(${r},${g},${b},0.18) 100%)`;
}
function hazeStyle(to: "jwst" | "roman", opacity: number, ms: number): string {
  return [
    "position:fixed", "inset:0", "z-index:2147483000", "pointer-events:none",
    `background:${hazeBackground(to)}`, "backdrop-filter:blur(2px)", "-webkit-backdrop-filter:blur(2px)",
    `opacity:${opacity}`, `transition:opacity ${ms}ms ease`,
  ].join(";");
}
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function startSideHaze(to: "jwst" | "roman", navigate: () => void) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ to, ts: Date.now() })); } catch { /* private mode */ }
  if (reducedMotion()) { navigate(); return; }
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = hazeStyle(to, 0, FADE_IN_MS);
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = String(PEAK); });
  setTimeout(navigate, FADE_IN_MS);
}

export default function SideHaze() {
  const [haze, setHaze] = useState<{ to: "jwst" | "roman"; on: boolean } | null>(null);
  useEffect(() => {
    let raw: string | null = null;
    try { raw = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); } catch { return; }
    if (!raw) return;
    let h: { to?: string; ts?: number };
    try { h = JSON.parse(raw); } catch { return; }
    if ((h.to !== "jwst" && h.to !== "roman") || !h.ts || Date.now() - h.ts > 15000) return;
    if (reducedMotion()) return;
    const to = h.to;
    setHaze({ to, on: true });
    const t1 = setTimeout(() => setHaze({ to, on: false }), HOLD_MS);
    const t2 = setTimeout(() => setHaze(null), HOLD_MS + FADE_OUT_MS + 50);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);
  if (!haze) return null;
  return (
    <div aria-hidden style={{
      position: "fixed", inset: 0, zIndex: 2147483000, pointerEvents: "none",
      background: hazeBackground(haze.to), backdropFilter: "blur(2px)", WebkitBackdropFilter: "blur(2px)",
      opacity: haze.on ? PEAK : 0, transition: `opacity ${FADE_OUT_MS}ms ease`,
    }} />
  );
}
