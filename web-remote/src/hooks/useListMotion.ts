import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_OUT } from "../utils/tokens.gen";

/**
 * When a list changes, its rows glide to their new places and new ones fade in, instead of the
 * page jumping under the finger. Transform and opacity only; a change half way through carries on
 * from where each row is on screen. What stands under the list glides along. Rows are matched by element, so give them stable keys.
 */
export function useListMotion<T extends HTMLElement>(signature: string): RefObject<T | null> {
  const list = useRef<T | null>(null);
  const places = useRef<Map<Element, number> | null>(null);
  const tall = useRef(0);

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
    const shift = tall.current - el.offsetHeight;
    tall.current = el.offsetHeight;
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
      glide(row, from);
    }
    if (!still && Math.abs(shift) >= 1) for (const after of below(el)) glide(after, shift);
  }, [signature]);

  return list;
}

function glide(el: HTMLElement, from: number): void {
  el.getAnimations().forEach((a) => a.id === "glide" && a.cancel());
  el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: 220, easing: EASE_OUT, id: "glide" });
}

/** Everything on this view that stands under the list, whatever holds it. */
function below(list: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  const end = list.getBoundingClientRect().bottom;
  for (let node: Element | null = list; node && node.getAttribute("role") !== "tabpanel"; node = node.parentElement) {
    if (node === document.body) return []; // not on a view (a sheet scrolls by itself)
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (next instanceof HTMLElement && next.getBoundingClientRect().top >= end - 1) found.push(next);
    }
  }
  return found;
}
