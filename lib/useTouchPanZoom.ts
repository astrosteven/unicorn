"use client";
// Touch pan + pinch-zoom for a @fitsgl/core <FitsViewer>. The library only wires MOUSE + wheel,
// so on phones/iPads a viewer wouldn't pan or zoom at all. This bridges touch → the camera
// handle: one finger pans (keeps the world point under the finger), two fingers pinch-zoom about
// the midpoint. preventDefault (pair with touch-action:none on the wrap element) stops the page
// from scrolling/zooming instead of the image. `skip()` lets a host hand touches to its own tool.
import { useEffect, useRef, type RefObject } from "react";
import type { FitsViewerHandle } from "@fitsgl/core/react";

// Pass the wrap ELEMENT (from a callback ref / state), not a ref object: a ref read inside a
// mount-only effect can still be null if the element mounts later (that left the Explore map
// with no touch handling at all, Dec 2026).
export function useTouchPanZoom(
  el: HTMLElement | null,
  handleRef: RefObject<FitsViewerHandle | null>,
  skip?: () => boolean,
) {
  const skipRef = useRef(skip);
  skipRef.current = skip;
  useEffect(() => {
    if (!el) return;
    const skipNow = () => skipRef.current?.() ?? false;
    let prevMid: { x: number; y: number } | null = null;
    let prevDist = 0;
    const midOf = (t: TouchList) => t.length >= 2
      ? { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 }
      : { x: t[0].clientX, y: t[0].clientY };
    const distOf = (t: TouchList) => t.length >= 2 ? Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) : 0;
    const onStart = (e: TouchEvent) => {
      if (skipNow() || e.touches.length === 0) return;
      prevMid = midOf(e.touches); prevDist = distOf(e.touches);
    };
    const onMove = (e: TouchEvent) => {
      if (skipNow() || !prevMid || e.touches.length === 0) return;
      const h = handleRef.current;
      const cam0 = h?.getCameraState();
      if (!h || !cam0) return;
      e.preventDefault();
      const curMid = midOf(e.touches), curDist = distOf(e.touches);
      const worldPrev = h.screenToImage(prevMid.x, prevMid.y);      // world under the previous midpoint (current cam)
      if (curDist > 0 && prevDist > 0) h.setZoom(cam0.zoom * (curDist / prevDist));
      const cam1 = h.getCameraState() ?? cam0;
      const worldNow = h.screenToImage(curMid.x, curMid.y);          // world now under the new midpoint (post-zoom cam)
      if (worldPrev && worldNow) h.setCenter(cam1.centerX + (worldPrev.x - worldNow.x), cam1.centerY + (worldPrev.y - worldNow.y));
      prevMid = curMid; prevDist = curDist;
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) { prevMid = null; prevDist = 0; }
      else { prevMid = midOf(e.touches); prevDist = distOf(e.touches); }   // a finger lifted → re-baseline
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [el, handleRef]);
}
