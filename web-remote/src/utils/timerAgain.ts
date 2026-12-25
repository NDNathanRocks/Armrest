import type { TimerInfo } from "../protocol";

/** Words the TV would not take for the start of a timer's name: without it the timer still comes back. */
const NOT_A_NAME = /^(?:an?|the|my|new|another|sleep|cancel|stop|clear|delete|remove|end|turn off|switch off)\b/i;

/** The words that start a timer again with the time it had left; none for one of the PC's own. */
export function timerAgain({ action, label, ends_at }: TimerInfo, nowMs: number): string | undefined {
  const left = Math.round(ends_at - nowMs / 1000);
  if (left < 5 || left > 999 * 60 || (action !== "pause" && action !== "notify")) return undefined;
  const named = action === "notify" && label.toLowerCase() !== "timer" && /^[a-z]+(?: [a-z]+)?$/i.test(label) && !NOT_A_NAME.test(label);
  const [whole, rest] = [Math.floor(left / 60), left % 60];
  const time = left < 90 || (named && left <= 999) ? `${left} seconds` : rest ? `${whole} minutes and ${rest} seconds` : `${whole} minutes`;
  // (a longer name came from "remind me to ...")
  if (action === "notify" && /^[a-z]+(?: [a-z]+){2,3}$/i.test(label)) return `remind me in ${time} to ${label.toLowerCase()}`;
  return named ? `set a ${label.toLowerCase()} timer for ${time}` : `${action === "pause" ? "sleep " : ""}timer ${time}`;
}
