import type { TimerInfo } from "../protocol";

/** The words that start a timer again with the time it had left; none for one of the PC's own. */
export function timerAgain({ action, label, ends_at }: TimerInfo, nowMs: number): string | undefined {
  const left = Math.round(ends_at - nowMs / 1000);
  const minutes = Math.round(left / 60);
  if (left < 5 || minutes > 999 || (action !== "pause" && action !== "notify")) return undefined;
  const named = action === "notify" && label.toLowerCase() !== "timer" && /^[a-z]+(?: [a-z]+)?$/i.test(label);
  const time = left < 90 || (named && left <= 999) ? `${left} seconds` : `${minutes} minutes`;
  return named ? `set a ${label.toLowerCase()} timer for ${time}` : `${action === "pause" ? "sleep " : ""}timer ${time}`;
}
