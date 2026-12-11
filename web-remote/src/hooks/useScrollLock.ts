import { useEffect } from "react";

/**
 * While a sheet is open the page behind it stays still: a swipe that reaches the end of the
 * sheet's list, or lands on the dimmed backdrop, must not scroll the remote underneath (two
 * scrolling layers under one finger is what makes a sheet feel unreliable).
 *
 * `overflow: hidden` alone is not enough on iOS Safari, so the body is pinned in place
 * (position: fixed at the current scroll offset) and put back exactly where it was. Sheets can
 * open on top of each other: the page unlocks when the last one closes.
 */
let holders = 0;
let savedY = 0;
let savedStyle = "";

function lock(): void {
  if (holders++ > 0) return;
  const body = document.body;
  savedY = window.scrollY;
  savedStyle = body.getAttribute("style") ?? "";
  body.style.position = "fixed";
  body.style.top = `-${savedY}px`;
  body.style.left = "0";
  body.style.right = "0";
  body.style.overflow = "hidden";
}

function unlock(): void {
  if (--holders > 0) return;
  holders = 0;
  const body = document.body;
  if (savedStyle) body.setAttribute("style", savedStyle);
  else body.removeAttribute("style");
  if (savedY) window.scrollTo(0, savedY); // unpinned, the page starts at the top
}

export function useScrollLock(active = true): void {
  useEffect(() => {
    if (!active) return;
    lock();
    return unlock;
  }, [active]);
}

/** Tests: how many sheets hold the lock right now. */
export function scrollLockHolders(): number {
  return holders;
}
