import { type RefObject, useLayoutEffect } from "react";

/** Tops this close are one row (a button that jiggles is a pixel off). */
const SAME_ROW = 20;

/**
 * Icons in one row stand level: where one name (`data-label`) wraps, its neighbours keep room for
 * a second line as well. Rows of short names stay centred.
 */
export function useEvenLabels(box: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const level = () => {
      const labels = [...el.querySelectorAll<HTMLElement>("[data-label]")];
      for (const label of labels) label.style.minHeight = "";
      const rows: { top: number; labels: HTMLElement[] }[] = [];
      for (const label of labels) {
        const top = (label.closest("button") ?? label).getBoundingClientRect().top;
        const row = rows.at(-1);
        if (row && Math.abs(row.top - top) < SAME_ROW) row.labels.push(label);
        else rows.push({ top, labels: [label] });
      }
      const heights = rows.map((row) => row.labels.map((label) => label.offsetHeight));
      rows.forEach((row, i) => {
        const tallest = Math.max(...heights[i]!);
        row.labels.forEach((label, j) => {
          if (heights[i]![j]! < tallest) label.style.minHeight = `${tallest}px`;
        });
      });
    };
    level();
    if (typeof ResizeObserver === "undefined") return;
    const sized = new ResizeObserver(level);
    sized.observe(el);
    return () => sized.disconnect();
  });
}
