import type { TimerInfo } from "../protocol";

/** Words the TV would not take for the start of a timer's name: without it the timer still comes back. */
const NOT_A_NAME = /^(?:an?|the|my|new|another|sleep|cancel|stop|clear|delete|remove|end|turn off|switch off)\b/i;

/** Several words, in any form; "10 minutes" only says how long. */
const REMINDER = /^(?!\d+ (?:hour|minute|second)s?\b)\S+ .{1,58}$/i;

/** An alarm's name says when it rings: "7 pm", "7:30". */
const BY_THE_CLOCK = /^(?:noon|midnight|\d{1,2}(?::\d\d)?(?: [ap]m)?)$/i;

/** The words that start a timer again with the time it had left; none for one of the PC's own. */
export function timerAgain({ action, label, ends_at }: TimerInfo, nowMs: number): string | undefined {
  const left = Math.round(ends_at - nowMs / 1000);
  if (left < 5 || (left > 999 * 60 && !BY_THE_CLOCK.test(label)) || !["pause", "notify", "sleep_display"].includes(action ?? "")) return undefined;
  if (BY_THE_CLOCK.test(label)) return `${{ pause: "pause", sleep_display: "turn off the tv" }[action as string] ?? "set an alarm"} ${action === "notify" ? "for" : "at"} ${label.toLowerCase()}`;
  const named = action === "notify" && label.toLowerCase() !== "timer" && /^[a-z]+(?: [a-z]+)?$/i.test(label) && !NOT_A_NAME.test(label);
  const [whole, rest] = [Math.floor(left / 60), left % 60];
  const time = left < 90 || (named && left <= 999) ? `${left} seconds` : rest ? `${whole} minutes and ${rest} seconds` : `${whole} minutes`;
  if (action === "sleep_display") return `turn off the tv in ${time}`;
  // (a longer name came from "remind me to ...")
  if (action === "notify" && !named && REMINDER.test(label) && !/\btimer\b/i.test(label)) return `remind me in ${time} to ${label.toLowerCase()}`;
  return named ? `set a ${label.toLowerCase()} timer for ${time}` : `${action === "pause" ? "sleep " : ""}timer ${time}`;
}
