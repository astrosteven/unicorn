"use client";
import { useEffect, useRef, useState } from "react";

// Draggable divider between an inspector's table pane and its card pane.
// useSplitWidth keeps the table width (px) in localStorage per page; <SplitHandle> sits
// in its own grid column between the two panes. Double-click resets to the default.

const MIN_W = 240;

function clampW(w: number): number {
  const max = typeof window !== "undefined" ? Math.max(MIN_W, window.innerWidth - 420) : 2000;
  return Math.round(Math.min(Math.max(w, MIN_W), max));
}

export function useSplitWidth(storageKey: string, initial: number) {
  const [w, setW] = useState(initial);
  useEffect(() => {
    try {
      const v = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(v) && v > 0) setW(clampW(v));
    } catch { /* private mode */ }
  }, [storageKey]);
  const set = (v: number) => {
    const c = clampW(v);
    setW(c);
    try { localStorage.setItem(storageKey, String(c)); } catch { /* ignore */ }
  };
  return [w, set, () => set(initial)] as const;
}

export function SplitHandle({ width, onChange, onReset, height = "calc(100vh - 220px)" }: { width: number; onChange: (w: number) => void; onReset: () => void; height?: string }) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const [active, setActive] = useState(false);
  return (
    <div
      role="separator" aria-orientation="vertical" aria-valuenow={width}
      title="drag to resize the table · double-click to reset"
      onPointerDown={e => { drag.current = { x: e.clientX, w: width }; setActive(true); e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }}
      onPointerMove={e => { if (drag.current) onChange(drag.current.w + e.clientX - drag.current.x); }}
      onPointerUp={e => { drag.current = null; setActive(false); e.currentTarget.releasePointerCapture(e.pointerId); }}
      onDoubleClick={onReset}
      onKeyDown={e => { if (e.key === "ArrowLeft") onChange(width - 40); if (e.key === "ArrowRight") onChange(width + 40); }}
      tabIndex={0}
      style={{ position: "sticky", top: "84px", alignSelf: "start", height, cursor: "col-resize", display: "flex", justifyContent: "center", touchAction: "none", userSelect: "none" }}>
      <div style={{ width: "3px", height: "100%", borderRadius: "2px", background: active ? "var(--accent)" : "var(--border)", transition: "background 0.15s" }} />
    </div>
  );
}
