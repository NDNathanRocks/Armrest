import type { KeyboardEvent } from "react";

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * One Tab stop for a set of tabs or choices, arrow keys (and Home, End) inside it, as every
 * platform does. Put it on the tablist or radiogroup, and tabIndex -1 on the ones not chosen.
 */
export function arrowKeys(e: KeyboardEvent<HTMLElement>): void {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]')];
  const at = items.indexOf(e.target as HTMLElement);
  const step = STEP[e.key];
  const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : step && at >= 0 ? (at + step + items.length) % items.length : -1;
  const item = items[next];
  if (!item) return;
  e.preventDefault();
  item.focus();
  item.click();
}
