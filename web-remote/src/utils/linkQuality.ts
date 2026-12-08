import type { Transport } from "./config";

/** Round trips above this make the pointer feel behind the finger. */
export const SLOW_LINK_MS = 180;

/**
 * A line for the touchpad when the cloud relay is slow, so a lagging pointer is explained.
 * Null on the LAN (direct to the PC), before the first measurement, and on a quick link.
 */
export function linkNote(transport: Transport, rttMs: number | null): string | null {
  if (transport !== "cloud" || rttMs === null || rttMs < SLOW_LINK_MS) return null;
  const rounded = Math.round(rttMs / 10) * 10;
  return `Remote link: ~${rounded} ms through the cloud, so the pointer may lag a little`;
}
