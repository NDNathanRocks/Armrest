import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_OUT } from "../utils/tokens.gen";

const FADE_MS = 110;
/** The others wait until most of it is gone, or its words lie over theirs. */
const AFTER_MS = 60;

interface Place {
  top: number;
  left: number;
  width: number;
}

/**
 * When a list changes, its rows glide to their new places and new ones fade in, instead of the
 * page jumping under the finger. A change half way through carries on from where each row is on
 * screen. The list itself grows or shrinks along, so its card never cuts off a row that is still on
 * its way, and what stands below follows. (Its height is the one thing here that is laid out again
 * on every frame, as in .unfold: nothing cheaper keeps the card around its rows.)
 * A row that is gone leaves a picture of itself, which fades while the others close the gap.
 * Rows are matched by element, so give them stable keys.
 */
export function useListMotion<T extends HTMLElement>(signature: string): RefObject<T | null> {
  const list = useRef<T | null>(null);
  const places = useRef<Map<Element, Place> | null>(null);
  const tall = useRef(0);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) {
      places.current = null;
      return;
    }
    const before = places.current;
    const rows = ([...el.children] as HTMLElement[]).filter((row) => !row.dataset["ghost"]);
    const now = new Map<Element, Place>(rows.map((row) => [row, { top: row.offsetTop, left: row.offsetLeft, width: row.offsetWidth }]));
    places.current = now;
    const resizing = el.getAnimations?.().find((a) => a.id === "resize");
    const drawn = resizing ? el.offsetHeight : tall.current;
    resizing?.cancel();
    tall.current = el.offsetHeight;
    if (!before || typeof el.animate !== "function") return; // first show: the page's own entrance
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const gone = still || rows.length === 0 ? [] : [...before].filter(([row]) => !now.has(row));
    for (const [row, place] of gone) fadeAway(el, row as HTMLElement, place);
    const delay = gone.length > 0 ? AFTER_MS : 0;
    for (const row of rows) {
      const was = before.get(row)?.top;
      if (was === undefined) {
        row.animate(still ? [{ opacity: 0 }, {}] : [{ opacity: 0, transform: "scale(0.97)" }, {}], { duration: 220, easing: EASE_OUT });
        continue;
      }
      if (still) continue;
      // a glide still running: start from where the row is drawn, not from where it was going
      const under = new DOMMatrixReadOnly(getComputedStyle(row).transform).m42;
      const from = was + under - row.offsetTop;
      if (Math.abs(from) < 1) continue;
      glide(row, from, delay);
    }
    if (!still && Math.abs(drawn - tall.current) >= 1) {
      el.animate([{ height: `${drawn}px` }, { height: `${tall.current}px` }], { duration: 220, delay, fill: "backwards", easing: EASE_OUT, id: "resize" });
    }
  }, [signature]);

  return list;
}

function fadeAway(list: HTMLElement, row: HTMLElement, { top, left, width }: Place): void {
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost.dataset["ghost"] = "1";
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, { position: "absolute", top: `${top}px`, left: `${left}px`, width: `${width}px`, margin: "0", pointerEvents: "none" });
  list.append(ghost);
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: "ease-out", fill: "forwards", id: "gone" });
  setTimeout(() => ghost.remove(), FADE_MS);
}

function glide(el: HTMLElement, from: number, delay: number): void {
  el.getAnimations().forEach((a) => a.id === "glide" && a.cancel());
  el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: 220, delay, fill: "backwards", easing: EASE_OUT, id: "glide" });
}
