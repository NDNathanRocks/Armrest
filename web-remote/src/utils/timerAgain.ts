import type { TimerInfo } from "../protocol";

/** Words the TV would not take for the start of a timer's name: without it the timer still comes back. */
const NOT_A_NAME = /^(?:an?|the|my|new|another|sleep|cancel|stop|clear|delete|remove|end|turn off|switch off)\b/i;

/** Several words, in any form; "10 minutes" only says how long. */
const REMINDER = /^(?!\d+ (?:hour|minute|second)s?\b)\S+ .{1,58}$/i;

/** An alarm's name says when it rings: "7 pm", "7:30". */
export const BY_THE_CLOCK = /^(?:noon|midnight|\d{1,2}(?::\d\d)?(?: [ap]m)?)$/i;

/** It rings at a time of the day, also when it has a name of its own. */
export const isAlarm = (t: Pick<TimerInfo, "action" | "label" | "alarm">): boolean => t.action === "notify" && (!!t.alarm || BY_THE_CLOCK.test(t.label));

/** What the TV's bare "Timer cancelled" is about. */
export function cancelledText(timer: Pick<TimerInfo, "action" | "label" | "alarm">): string {
  const { action, label } = timer;
  if (action !== "notify") return action === "sleep_display" ? "Screen timer cancelled" : "Sleep timer cancelled";
  if (isAlarm(timer) && /^\d+ /.test(label) && !BY_THE_CLOCK.test(label)) return "Alarm cancelled"; // "20 minutes" says when, not which
  if (isAlarm(timer)) return label.split(" ").length > 2 ? `Alarm cancelled: ${label}` : `${label} alarm cancelled`;
  if (/^\d/.test(label) || label.toLowerCase() === "timer") return "Timer cancelled";
  return label.split(" ").length > 2 ? `Timer cancelled: ${label}` : `${label} timer cancelled`;
}

/** "20 minutes": how long it was, not what it is for. */
const ONLY_LONG = /^\d+ (?:hour|minute|second)s?\b/i;
/** What the TV calls five minutes more of something that has no name. */
export const FIVE = "5 minutes";
/** "Time's up: Eggs", and they need a little longer. */
export function fiveMore(timer: TimerInfo, back = false): string | undefined {
  const plain = BY_THE_CLOCK.test(timer.label);
  // an alarm stays one, on a TV that knows the words for it
  if (back && isAlarm(timer)) return timerAgain({ ...timer, label: plain || ONLY_LONG.test(timer.label) ? FIVE : timer.label, alarm: true, ends_at: 300 }, 0, true);
  const label = plain ? "timer" : timer.label;
  return timer.action === "notify" ? timerAgain({ ...timer, label, ends_at: 300 }, 0) : undefined;
}

/** The same for several at once ("cancel all timers"), a line for each; only a TV that can bring one back under its name can do that. */
export function timersAgain(timers: TimerInfo[], nowMs: number): string | undefined {
  const lines = timers.flatMap((t) => timerAgain(t, nowMs, true) ?? []);
  const say = lines.join("\n");
  return lines.length && lines.length <= 8 && say.length <= 500 ? say : undefined; // what the TV takes at once
}

/**
 * The words that start a timer again with the time it had left; none for one of the PC's own.
 * ``back``: the TV can bring one back under the very name it had ("timer_back").
 */
export function timerAgain(timer: TimerInfo, nowMs: number, back = false): string | undefined {
  const { action, label, ends_at } = timer;
  const left = Math.round(ends_at - nowMs / 1000);
  if (left < 5 || (left > 999 * 60 && !isAlarm(timer)) || !["pause", "notify", "sleep_display"].includes(action ?? "")) return undefined;
  const kind = { pause: "sleep ", sleep_display: "screen " }[action as string] ?? "";
  if (back && label.trim() && !/[\r\n]/.test(label)) return `bring back the ${kind}${isAlarm(timer) ? "alarm" : "timer"} with ${left} seconds: ${label.trim().slice(0, 60)}`;
  if (BY_THE_CLOCK.test(label)) return `${{ pause: "pause", sleep_display: "turn off the tv" }[action as string] ?? "set an alarm"} ${action === "notify" ? "for" : "at"} ${label.toLowerCase()}`;
  const named = action === "notify" && label.toLowerCase() !== "timer" && /^[a-z]+(?: [a-z]+)?$/i.test(label) && !NOT_A_NAME.test(label);
  const [whole, rest] = [Math.floor(left / 60), left % 60];
  const time = left < 90 || (named && left <= 999) ? `${left} seconds` : rest ? `${whole} minutes and ${rest} seconds` : `${whole} minutes`;
  if (action === "sleep_display") return `turn off the tv in ${time}`;
  // (a longer name came from "remind me to ...")
  if (action === "notify" && !named && REMINDER.test(label) && !/\btimer\b/i.test(label)) return `remind me in ${time} to ${label.toLowerCase()}`;
  if (left > 999 * 60) return undefined;
  return named ? `set a ${label.toLowerCase()} timer for ${time}` : `${action === "pause" ? "sleep " : ""}timer ${time}`;
}
