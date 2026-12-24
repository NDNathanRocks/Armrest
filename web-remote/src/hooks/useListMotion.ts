import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_OUT } from "../utils/tokens.gen";

/**
 * When a list changes, its rows glide to their new places and new ones fade in, instead of the
 * page jumping under the finger. Transform and opacity only; a change half way through carries on
 * from where each row is on screen. Rows are matched by element, so give them stable keys.
 */
export function useListMotion<T extends HTMLElement>(signature: string): RefObject<T | null> {
  const list = useRef<T | null>(null);
  const places = useRef<Map<Element, number> | null>(null);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) {
      places.current = null;
      return;
    }
    const before = places.current;
    const rows = [...el.children] as HTMLElement[];
    const now = new Map<Element, number>(rows.map((row) => [row, row.offsetTop]));
    places.current = now;
    if (!before || typeof el.animate !== "function") return; // first show: the page's own entrance
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const row of rows) {
      const was = before.get(row);
      if (was === undefined) {
        row.animate(still ? [{ opacity: 0 }, {}] : [{ opacity: 0, transform: "scale(0.97)" }, {}], { duration: 220, easing: EASE_OUT });
        continue;
      }
      if (still) continue;
      // a glide still running: start from where the row is drawn, not from where it was going
      const drawn = new DOMMatrixReadOnly(getComputedStyle(row).transform).m42;
      const from = was + drawn - row.offsetTop;
      if (Math.abs(from) < 1) continue;
      row.getAnimations().forEach((a) => a.id === "glide" && a.cancel());
      row.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: 220, easing: EASE_OUT, id: "glide" });
    }
  }, [signature]);

  return list;
}
