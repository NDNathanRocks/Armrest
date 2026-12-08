import { useEffect, useState } from "react";

/** What the visible part of the page is doing: its height and how much the keyboard covers. */
export interface ViewportInfo {
  /** Visible height in px (the visual viewport, so it shrinks when the keyboard opens). */
  vvh: number;
  /** Keyboard inset in px: how far up from the layout bottom the visible area ends (min 0). */
  kb: number;
  /** Wider than tall (landscape). */
  wide: boolean;
}

/** A keyboard taller than this is "open"; smaller differences are browser bars sliding about. */
export const KEYBOARD_OPEN_PX = 120;

interface ViewportLike {
  height: number;
  offsetTop: number;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/** innerHeight - visualViewport.height - visualViewport.offsetTop, never below 0. */
export function readViewport(
  win: Pick<Window, "innerHeight"> & { innerWidth?: number; visualViewport?: ViewportLike | null },
): ViewportInfo {
  const wide = (win.innerWidth ?? 0) > win.innerHeight;
  const vv = win.visualViewport;
  if (!vv) return { vvh: win.innerHeight, kb: 0, wide };
  const kb = Math.max(0, Math.round(win.innerHeight - vv.height - vv.offsetTop));
  return { vvh: Math.round(vv.height), kb, wide };
}

/** Write the numbers as CSS variables, so fixed layers can sit on top of the keyboard. */
export function writeViewportVars(info: Pick<ViewportInfo, "vvh" | "kb">, root: HTMLElement = document.documentElement): void {
  root.style.setProperty("--vvh", `${info.vvh}px`);
  root.style.setProperty("--kb", `${info.kb}px`);
}

/**
 * iOS Safari keeps `position: fixed` layers anchored to a stale visual viewport after the page
 * rotates with the keyboard open (or after an input zoom), which is how the command dock ended up
 * floating mid-screen. On rotation: drop focus (the keyboard closes), wait one frame, then nudge
 * the scroll position so Safari recomputes the fixed layer.
 */
export function settleAfterRotation(win: Window = window, doc: Document = document): void {
  const active = doc.activeElement;
  if (active instanceof HTMLElement && active !== doc.body) active.blur();
  win.requestAnimationFrame(() => win.scrollTo(0, win.scrollY));
}

/**
 * Track the visual viewport (keyboard, pinch zoom, rotation) and keep `--vvh` and `--kb` on
 * <html> current. Returns the same numbers for components that lay themselves out in JS.
 */
export function useViewport(): ViewportInfo {
  const [info, setInfo] = useState<ViewportInfo>(() => readViewport(window));
  useEffect(() => {
    const update = () => {
      const next = readViewport(window);
      writeViewportVars(next);
      setInfo((prev) => (prev.vvh === next.vvh && prev.kb === next.kb && prev.wide === next.wide ? prev : next));
    };
    const rotated = () => {
      settleAfterRotation();
      update();
    };
    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", rotated);
    const orientation = typeof screen !== "undefined" ? screen.orientation : undefined;
    orientation?.addEventListener?.("change", rotated);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", rotated);
      orientation?.removeEventListener?.("change", rotated);
    };
  }, []);
  return info;
}
