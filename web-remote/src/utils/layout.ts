import { useEffect, useState } from "react";

/** Phones on their side: wide and short. Tablets in landscape keep the one-column layout. */
export const LANDSCAPE_QUERY = "(orientation: landscape) and (max-height: 500px)";

const PORTRAIT_KEY = "cj.layout.portrait";
const TAB_KEY = "cj.tab";
const TAB_AT_KEY = "cj.tab.at";
/** After this long you come for the remote itself, not for where you once left it. */
export const TAB_KEPT_MS = 30 * 60_000;

export type Tab = "remote" | "saved" | "keys";
const TAB_IDS: readonly Tab[] = ["remote", "saved", "keys"];

/**
 * The tab the phone was last on. The touchpad moved onto the Remote tab in 0.8.0, so a phone that
 * was last on the old Touchpad tab opens the Remote tab, where its touchpad now is. So does one
 * that has not changed tabs for a while.
 */
export function loadTab(): Tab {
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (saved === "touchpad") return "remote";
    const at = localStorage.getItem(TAB_AT_KEY); // (none: saved by an older version)
    if (at !== null && !(Math.abs(Date.now() - Number(at)) < TAB_KEPT_MS)) return "remote";
    if (saved && (TAB_IDS as readonly string[]).includes(saved)) return saved as Tab;
  } catch {
    /* blocked storage */
  }
  return "remote";
}

export function saveTab(tab: Tab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
    localStorage.setItem(TAB_AT_KEY, String(Date.now()));
  } catch {
    /* private mode: lasts until the page closes */
  }
}

export function loadPortraitLock(): boolean {
  try {
    return localStorage.getItem(PORTRAIT_KEY) === "1";
  } catch {
    return false;
  }
}

export function savePortraitLock(on: boolean): void {
  try {
    if (on) localStorage.setItem(PORTRAIT_KEY, "1");
    else localStorage.removeItem(PORTRAIT_KEY);
  } catch {
    /* private mode */
  }
}

type LockableOrientation = ScreenOrientation & { lock?: (o: string) => Promise<void>; unlock?: () => void };

/**
 * Ask the browser to hold the screen upright. Only an installed Android app (and fullscreen
 * pages) may lock; everywhere else this quietly fails and the portrait layout is simply kept.
 */
export function applyPortraitLock(on: boolean): void {
  const orientation = (typeof screen !== "undefined" ? screen.orientation : undefined) as LockableOrientation | undefined;
  try {
    if (on) void orientation?.lock?.("portrait")?.catch(() => undefined);
    else orientation?.unlock?.();
  } catch {
    /* not supported here */
  }
}

/** True while the phone lies on its side (and the user has not chosen to stay in portrait). */
export function useLandscape(portraitLocked: boolean): boolean {
  const [wide, setWide] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(LANDSCAPE_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(LANDSCAPE_QUERY);
    const change = () => setWide(mq.matches);
    change();
    mq.addEventListener?.("change", change);
    return () => mq.removeEventListener?.("change", change);
  }, []);
  return wide && !portraitLocked;
}
