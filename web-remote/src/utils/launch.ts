import type { QuickAction } from "../protocol";

/**
 * Android app shortcuts (manifest.json "shortcuts": long-press the home-screen icon) open the
 * app with ?do=<what>. The action runs once, when the TV is connected, and the parameter is
 * removed so a reload does not press it again.
 */
export type LaunchAction = { kind: "button"; action: QuickAction } | { kind: "voice" };

const BUTTONS: Readonly<Record<string, QuickAction>> = { play_pause: "play_pause", mute: "mute" };

export function readLaunchAction(loc: Pick<Location, "search">): LaunchAction | null {
  const what = new URLSearchParams(loc.search).get("do");
  if (!what) return null;
  if (what === "voice") return { kind: "voice" };
  const action = BUTTONS[what];
  return action ? { kind: "button", action } : null;
}

export function clearLaunchAction(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("do")) return;
    url.searchParams.delete("do");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    /* nothing to clean */
  }
}
