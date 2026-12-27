/**
 * The desktop app's fixed phrases (pc-daemon/agent/fastpath.py), for the browser extension.
 *
 * A line-for-line port: same patterns, same order, same plans. tests/fastpath.test.ts replays
 * shared/fixtures/fastpath_cases.json (written by the Python original), so a phrase means the
 * same thing on every agent. Change the Python first, export the cases, then mirror it here.
 */
import type { QuickAction } from "../protocol";
import languages from "./languages.gen.json";

export type Intent =
  | "media.play"
  | "media.control"
  | "volume"
  | "video.fullscreen"
  | "browser.tab"
  | "browser.navigate"
  | "timer"
  | "system";
export type ArgValue = string | number | boolean;
export interface Step {
  op: string;
  args: Record<string, ArgValue>;
  expect?: string;
}
export interface Plan {
  intent: Intent;
  slots: Record<string, string | number>;
  steps: Step[];
}

const SPOKEN_LANGUAGES: Record<string, string> = languages.spoken;

/** Python's re.escape (spaces too), so alternations sort exactly as the original's. */
const pyEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\\s#&~-]/g, (c) => `\\${c}`);
const byLengthDesc = (items: string[]): string[] => [...items].sort((a, b) => b.length - a.length);
const cache = new Map<string, RegExp>();
/** re.fullmatch */
function full(pattern: string, text: string): RegExpMatchArray | null {
  let re = cache.get(pattern);
  if (!re) {
    re = new RegExp(`^(?:${pattern})$`);
    cache.set(pattern, re);
  }
  return text.match(re);
}
const g = (m: RegExpMatchArray, i: number): string | undefined => m[i] ?? undefined;

const FILLER = new RegExp(
  String.raw`^(?:hey |ok |okay )?(?:(?:armrest|jarvis)[, ]+)?(?:please[, ]+)?` +
    String.raw`(?:(?:(?:can|could|would|will) you|let'?s|i (?:want|would like) to|i'd like to|i wanna) (?:please )?)?`,
);
const TRAILING = /[\s.!?,]+$/;
const MEDIA_NOUN = String.raw`(?: the| this)?(?: video| music| song| track| it)?`;
const NUM = String.raw`(\d{1,3})`;

const SPOKEN_FIXES: [RegExp, string][] = [
  [/\byou tube\b/g, "youtube"],
  [/\b(?:yt|y t) music\b/g, "youtube music"],
  [/\byoutube[.,] music\b/g, "youtube music"],
  [/\bnew tab[.,] and\b/g, "new tab and"],
  [/^vol(?= (?:up|down|to|at|max|\d)|$)/, "volume"],
  [/(\d) ?([ap])\. ?m\b\.?/g, "$1 $2m"], // as phones write "7 p.m."
  [/^((?:go )?(?:back|forward)|rewind|skip) (\d+) ?s$/, "$1 $2 seconds"],
];

/** Phones type a curly apostrophe by themselves: "don\u2019t" is "don't". */
export const straight = (text: string): string => text.replace(/[\u2018\u2019\u02bc]/g, "'");

export function normalize(utterance: string): string {
  let text = straight(utterance).trim().toLowerCase();
  text = text.replace(FILLER, "");
  for (const [pattern, fix] of SPOKEN_FIXES) text = text.replace(pattern, fix);
  text = text.replace(TRAILING, "").trim();
  return text.replace(/(?:,? please)+$/, "").trim();
}

const plan = (intent: Intent, steps: Step[], slots: Record<string, string | number> = {}): Plan => ({ intent, slots, steps });
const step = (op: string, args: Record<string, ArgValue> = {}, expect?: string): Step => (expect ? { op, args, expect } : { op, args });

const media = (key: string, expect?: string, extra: Record<string, ArgValue> = {}): Plan =>
  plan("media.control", [step("media_key", { key, ...extra }, expect)]);
const volumeKey = (key: string, repeat = 5): Plan => plan("volume", [step("media_key", { key, repeat })]);
function mute(state: string): Plan {
  const expect = ({ on: "muted", off: "unmuted" } as Record<string, string>)[state];
  return plan("volume", [step("media_key", { key: "mute", state }, expect)]);
}

const UNIT = String.raw`(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)`;
const ONE_LENGTH = String.raw`(?:\d{1,3}(?:\.\d)? ?${UNIT}|(?:an?|one) ${UNIT}|half an hour)`;
const REST = String.raw`(?:(?:,? and|,)? (?:\d{1,3} ?${UNIT}|a half))`;
/** "10 minutes", "an hour", "1 hour and 30 minutes", "an hour and a half" */
const LENGTH = `(?:${ONE_LENGTH}${REST}?)`;
const UNIT_S: Record<string, number> = { h: 3600, m: 60, s: 1 };

/** 0.5 -> "30 seconds", 90 -> "1 hour 30 minutes". */
export function howLong(minutes: number): string {
  let left = Math.round(minutes * 60);
  const said: string[] = [];
  for (const [size, name] of [[3600, "hour"], [60, "minute"], [1, "second"]] as const) {
    const count = Math.floor(left / size);
    left %= size;
    if (count) said.push(`${count} ${name}${count === 1 ? "" : "s"}`);
  }
  return said.join(" ");
}

/** The minutes and the name of a length; a number alone is minutes. */
function length(text: string): { minutes: number; name: string } | null {
  const said = full(String.raw`\d{1,3}`, text) ? `${text} minutes` : text;
  let m = full(String.raw`(\d{1,3}\.\d) ?(${UNIT})`, said);
  if (m) {
    const minutes = (Number.parseFloat(g(m, 1)!) * UNIT_S[g(m, 2)![0]!]!) / 60; // "1.5 hours"
    return { minutes, name: howLong(minutes) };
  }
  m = full(String.raw`(\d{1,3}) ?(${UNIT})`, said);
  if (m) {
    const [amount, unit] = [Number.parseInt(g(m, 1)!, 10), g(m, 2)!];
    const plural = ["hour", "minute", "second"].includes(unit) && amount !== 1 ? "s" : "";
    return { minutes: (amount * UNIT_S[unit[0]!]!) / 60, name: `${amount} ${unit}${plural}` };
  }
  if (said === "half an hour") return { minutes: 30, name: howLong(30) };
  m = full(String.raw`(\d{1,3}|an?|one) ?(${UNIT})(?:(?:,? and|,)? (?:(\d{1,3}) ?(${UNIT})|a half))?`, said);
  if (!m) return null;
  const size = UNIT_S[g(m, 2)![0]!]!;
  let total = (/^\d/.test(g(m, 1)!) ? Number.parseInt(g(m, 1)!, 10) : 1) * size;
  if (g(m, 3)) {
    const smaller = UNIT_S[g(m, 4)![0]!]!;
    if (smaller >= size) return null; // "10 minutes and 20 minutes" is not one length
    total += Number.parseInt(g(m, 3)!, 10) * smaller;
  } else if (said.endsWith("a half")) total += Math.floor(size / 2);
  return { minutes: total / 60, name: howLong(total / 60) };
}

/** Whether "10 minute" or "1 hour" is the timer called "10 minutes" or "60 minutes". */
export function sameTimer(label: string, said: string): boolean {
  const [a, b] = [label.toLowerCase(), said.toLowerCase()];
  if (a.replace(/s$/, "") === b.replace(/s$/, "")) return true;
  const [one, other] = [length(a), length(digits(b))];
  return one !== null && other !== null && one.minutes === other.minutes;
}

const SMALL = "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const NUMBER_WORDS = new RegExp(
  String.raw`\b(?:(${TENS.join("|")})(?:[ -](one|${SMALL.slice(0, 8).join("|")}))?|(${SMALL.join("|")})|(?:(?:a|one) )?(hundred))\b`,
  "g",
);

/** "twenty five minutes" -> "25 minutes". A "one" alone is left: "the second one". */
const digits = (t: string): string =>
  t.replace(NUMBER_WORDS, (_all: string, tens?: string, ones?: string, small?: string) => {
    if (tens) return String((TENS.indexOf(tens) + 2) * 10 + (!ones ? 0 : ones === "one" ? 1 : SMALL.indexOf(ones) + 2));
    return small ? String(SMALL.indexOf(small) + 2) : "100";
  });

/** "7 pm", "7:30", "19.45", "noon"; after "at" a number alone will do. */
const CLOCK = String.raw`(?:\d{1,2}(?:[:.]\d{2})? ?[ap]\.?m\.?|\d{1,2}[:.]\d{2}|\d{1,2} o'?clock|noon|midnight)`;

/** From now to the next time the clock says that. "7:30" is the morning or the evening, whichever comes first. */
export function minutesUntil(clock: string, now: Date): number | null {
  const m = ({ noon: "12 pm", midnight: "12 am" }[clock] ?? clock).match(/^(\d{1,2})(?:[:.](\d{2}))?(?: ?([ap])\.?m\.?| o'?clock)?$/);
  if (!m) return null;
  const [hour, minute, half] = [Number(m[1]), Number(m[2] ?? 0), m[3]];
  if (minute > 59 || hour > (half ? 12 : 23) || (half && hour === 0)) return null;
  const at = new Date(now);
  const either = !half && hour >= 1 && hour <= 12;
  at.setHours(half ? (hour % 12) + (half === "p" ? 12 : 0) : either ? hour % 12 : hour, minute, 0, 0);
  while (at <= now) at.setHours(at.getHours() + (either ? 12 : 24));
  return (at.getTime() - now.getTime()) / 60_000;
}

/** Whether "7", "7:00" or "19:00" may mean the alarm called "7 pm". */
function sameClock(label: string, said: string): boolean {
  const read = (clock: string) => {
    if (minutesUntil(clock, new Date(2000, 0, 1)) === null) return null;
    clock = { noon: "12 pm", midnight: "12 am" }[clock] ?? clock;
    const [hour, minute = 0] = (clock.match(/\d+/g) ?? []).map(Number);
    return { hour: hour! % 12, minute, half: clock.match(/[ap](?=\.?m)/)?.[0] ?? (hour! > 12 ? "p" : hour === 0 ? "a" : "") };
  };
  const [one, other] = [read(label.toLowerCase()), read(said.toLowerCase())];
  if (!one || !other || one.hour !== other.hour || one.minute !== other.minute) return false;
  return one.half === other.half || !(one.half && other.half);
}

/** An alarm's name says when it rings: "7 pm". */
export const ringsByTheClock = (label: string): boolean => minutesUntil(label.toLowerCase(), new Date(2000, 0, 1)) !== null;

/** "10 minutes", "7 pm" and "noon" are no names: they change when the timer does. */
export const onlySaysWhen = (label: string): boolean => /^\d/.test(label) || ringsByTheClock(label);

/** What an alarm is called that now rings at ``at``, written as it was: "7 pm" -> "7:05 pm". */
export function clockName(at: Date, like: string): string {
  const [hour, minutes, was] = [at.getHours(), `:${String(at.getMinutes()).padStart(2, "0")}`, like.toLowerCase()];
  if (was === "noon" || was.endsWith("m") || was === "midnight") return `${hour % 12 || 12}${at.getMinutes() ? minutes : ""} ${hour > 11 ? "pm" : "am"}`;
  const first = Number.parseInt(was, 10) || 0;
  return `${first < 1 || first > 12 ? hour : hour % 12 || 12}${minutes}`;
}

/** "7:30" is the morning or the evening, whichever comes first: "7:30 am". An alarm says which. "19:30" is left as it is. */
export function whichHalf(clock: string, at: Date): string {
  const hour = Number(/^(\d{1,2})(?::\d{2})?$/.exec(clock)?.[1] ?? 0);
  return hour >= 1 && hour <= 12 ? clockName(at, "noon") : clock;
}

/** Which of these timers "the pasta timer" or "the 7 alarm" means. A time of day may leave out what only one alarm fits. */
export function timersCalled(labels: string[], said: string): number[] {
  const those = (same: (label: string) => boolean) => labels.flatMap((label, i) => (same(label) ? [i] : []));
  const exact = those((label) => sameTimer(label, said));
  const near = those((label) => sameClock(label, digits(said)));
  return exact.length ? exact : near.length === 1 ? near : [];
}

function timer(said: string, action: "pause" | "notify" | "sleep_display", what = "", alarm = false): Plan | null {
  const long = length(said);
  if (!long) return null;
  const label = what ? what[0]!.toUpperCase() + what.slice(1) : long.name;
  return plan("timer", [step("timer_start", { minutes: long.minutes, label, action, ...(alarm ? { alarm } : {}) })], { minutes: long.minutes });
}
/** A timer that ends when the clock says that. */
function alarm(clock: string, action: "pause" | "notify" | "sleep_display", what = ""): Plan | null {
  if (minutesUntil(clock, new Date(2000, 0, 1)) === null) return null;
  const at = (/\d$/.test(clock) ? clock.replace(".", ":") : clock).replace(/ ?([ap])\.?m\.?$/, " $1m").replace(/^(\d{1,2})(?: o'?clock)?$/, "$1:00");
  const label = what ? what[0]!.toUpperCase() + what.slice(1) : at;
  return plan("timer", [step("timer_start", { at, label, action })], { at });
}

/** "Make the alarm 8 am" changes the one there is. ``must``: it is never a new one. */
function changed(p: Plan | null, name = "", must = false): Plan | null {
  if (p) Object.assign(p.steps[0]!.args, { instead: name, ...(must ? { must } : {}) });
  return p;
}
const OFF = "(?:cancel|stop|clear|delete|remove|end|turn off|switch off)";
const cancelTimer = (which: Record<string, ArgValue>): Plan => plan("timer", [step("timer_cancel", which)]);

/** "the timer", "my pasta timer", "the 10 minute timer" */
const RUNNING = String.raw`(?:the |my |that )?(?:(?!(?:the|my|that|a|new|another)\b)([a-z0-9]+(?: [a-z0-9]+){0,3}) )?(?:timer|alarm)`;
/** "The 20 minute alarm", when a timer has that name too: the alarm is meant first. */
const saidAlarm = (t: string): Record<string, ArgValue> => (/\balarm\b/.test(t) ? { alarm: true } : {});
/** The arguments for that timer: "sleep", "45 minutes sleep", "pasta", or just "the alarm". */
function thisOne(name: string, t: string): Record<string, ArgValue> {
  if (!name) return /\balarm\b/.test(t) ? { kind: "alarm" } : {};
  const label = name.replace(/ ?\bsleep$/, "");
  // "the go to sleep alarm" is no sleep timer
  if (label !== name && !(label && saidAlarm(t)["alarm"])) return { kind: "sleep", ...(label ? { label } : {}) };
  return { label: name, ...saidAlarm(t) };
}
/** "5 more minutes", "add 5 minutes", "make it 5 minutes longer" */
const SOME_MORE =
  String.raw`(?:(?:add|give (?:me|it|us)|make it) )?(?:another |an extra )?(?<n>${LENGTH})` +
  String.raw`(?<so>(?: more| longer| extra)?)(?: on it| to it)?`;

/** The minutes in "5 more minutes"; a length alone is a new timer. */
function moreTime(t: string): number | null {
  const longer = t.replace(new RegExp(String.raw`\b(?:more|extra) (?=${UNIT}\b)`, "g"), "");
  const m = full(SOME_MORE, longer);
  if (!m || (longer === t && t === m.groups!["n"]) || (t.startsWith("make it ") && longer === t && !m.groups!["so"])) return null;
  return length(m.groups!["n"]!)?.minutes ?? null;
}

/** A bare word is about what this TV itself has just begun: a timer that rings. */
const QUIET = String.raw`(?:dismiss|silence|quiet|shush|shut up|stop (?:the )?(?:ringing|beeping|noise)|be quiet)(?: (?:it|that|this))?`;
const HEARD = String.raw`stop(?: (?:it|that|this))?|ok(?:ay)?|got it|i (?:heard|hear) (?:it|that|you)|all ?right|(?:that'?s )?enough|done`;
const SNOOZE = String.raw`(?:snooze|remind me again)(?: (?:it|that|this|(?:the |my )?(?:timer|alarm)))?(?: (?:for |in )?(${LENGTH}))?`;
const SNOOZE_MIN = 5;
/** A bare "stop" is about the bell for this long; then it is about the film again. */
const JUST_RANG_S = 120;

const seen = (id: string, minutes?: number): Plan => plan("timer", [step("timer_seen", { timer_id: id, ...(minutes === undefined ? {} : { minutes }) })]);

export interface Bells {
  /** The id and the name of each that rings, the latest last. */
  ringing: { timer_id: string; label: string }[];
  rangAgo: number;
  /** Another timer still counts. */
  running: boolean;
}

/** What "stop" means while a timer rings. (Shutting the PC down is the app's, so its words are too.) */
export function planMoment(utterance: string, bells: Bells): Plan | null {
  if (!bells.ringing.length) return null;
  const said = normalize(utterance);
  return momentPlan(said, bells) ?? momentPlan(digits(said), bells); // "five more minutes" as well
}

function momentPlan(t: string, { ringing, rangAgo, running }: Bells): Plan | null {
  const fresh = rangAgo < JUST_RANG_S;
  const every = ringing.length > 1 ? "" : ringing[0]!.timer_id;
  if (full(QUIET, t) || (fresh && full(HEARD, t))) return seen(every);
  let m = full(
    String.raw`(?:${OFF}|dismiss|silence|mute|shut off) (?:(?:the|my|that|this) )?` +
      String.raw`(?:(?!all\b|every\b|both\b|the\b|sleep\b)([a-z0-9:]+(?: [a-z0-9]+){0,3}?) )?` +
      String.raw`(?:timer|alarm|bell)`,
    t.replace(/^(?:turn|switch|shut) (.*\b(?:timer|alarm|bell)) off$/, "turn off $1"),
  );
  if (m && g(m, 1)) {
    const meant = timersCalled(ringing.map((r) => r.label), g(m, 1)!);
    return meant.length ? seen(ringing[meant.at(-1)!]!.timer_id) : null;
  }
  if (m) return fresh || !running ? seen(every) : null;
  if (!running && full(String.raw`${OFF} (?:(?:all|every|both) (?:the |my )?|the |my )?(?:timer|alarm)s?`, t)) return seen(every);
  m = full(SNOOZE, t);
  const long = m && g(m, 1) ? length(g(m, 1)!) : null;
  const more = long ? long.minutes : m ? SNOOZE_MIN : moreTime(t);
  return more !== null && (m || fresh || !running) ? seen(ringing.at(-1)!.timer_id, more) : null;
}

const seek = (delta: number): Plan => plan("media.control", [step("seek", { delta_s: delta })]);
const seekTo = (second: number): Plan => plan("media.control", [step("seek", { to_s: second })]);

/** 1543 -> "25:43". */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.trunc(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  const [hours, minutes] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return hours ? `${hours}:${two(minutes)}:${two(s % 60)}` : `${minutes}:${two(s % 60)}`;
}
const power = (action: string): Plan => plan("system", [step("power", { action })]);

const ORDINALS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};
const ORD = String.raw`(\d{1,3})(?:st|nd|rd|th)|(${Object.keys(ORDINALS).join("|")})`;
const PICK_VERB = String.raw`(?:(?:play|watch|put on|open|start|click|select|choose|pick)(?: on)? )?`;

function seconds(m: RegExpMatchArray, fallback: number): number {
  if (!(g(m, 1) || g(m, 2))) return fallback;
  const count = g(m, 1) ? Number.parseInt(g(m, 1)!, 10) : 1;
  return (g(m, 3) || "s").startsWith("m") ? count * 60 : count;
}
function ordinal(m: RegExpMatchArray, first: number): number {
  const digits = g(m, first);
  return digits ? Number.parseInt(digits, 10) : ORDINALS[g(m, first + 1)!]!;
}
const pickPlan = (args: Record<string, number>): Plan => plan("media.play", [step("click_item", { ...args })]);
/** One more detail is needed. Each choice is a command of its own: a tap sends it. */
const ask = (question: string, ...choices: string[]): Plan => plan("system", [step("ask", { question, choices: choices.join("|") })]);

const ASK_LOUD = "How loud?";
const ASK_SLEEP = "Pause the TV in how long?";
const ASK_TIMER = "How long should it run?";
const ASK_ALARM = "When should it ring?";
export const SCREEN_OFF = "Turn off the screen";
const AT_NIGHT = [SCREEN_OFF, "Sleep timer 30 minutes", "Pause"];
const HOW_LOUD = ["Volume 20", "Volume 40", "Volume 60", "Volume 80", "Mute"];
/** To whoever asked for more than there is. */
const FULL_BLAST = ["Volume 60", "Volume 80", "Volume 100"];

/** Half a command ("set a timer", "volume") gets the question back instead of a refusal. */
function planQuestion(t: string): Plan | null {
  if (
    full(
      String.raw`(?:what(?:'s|s| is)|what (?:song|video|movie|show) is)(?: this)?` +
        String.raw`(?: currently)? (?:playing|on)(?: right)?(?: now)?(?: on (?:the )?(?:tv|screen))?`,
      t,
    )
  )
    return plan("system", [step("whats_playing")]);
  if (
    full(
      String.raw`(?:what|which commands?|which words?) (?:can|could) (?:you|i|we) (?:do|say|ask|use)` +
        String.raw`(?: here| to you)?|what do you (?:do|understand)|help(?: me)?|commands|` +
        String.raw`how does (?:this|it) work`,
      t,
    )
  )
    return ask(
      "Say or type things like these:",
      "Play lofi on YouTube",
      "Pause",
      "Volume 30",
      "Open Netflix",
      "Turn on subtitles",
      "Set a sleep timer for 30 minutes",
    );
  const m = full(String.raw`(?:(?:set|start|add|make) )?(?:a |an |the |my )?(?:new )?(?:(sleep )?timer|alarm)`, t);
  if (m && t.endsWith("alarm")) return ask(ASK_ALARM, ...["10 minutes", "30 minutes", "1 hour", "7 am", "8 am"].map((time) => `Set an alarm for ${time}`));
  if (m) {
    const sleep = !!g(m, 1);
    const name = sleep ? "Sleep timer" : "Timer";
    const times = sleep ? ["15 minutes", "30 minutes", "45 minutes", "1 hour", "2 hours"] : ["5 minutes", "10 minutes", "20 minutes", "30 minutes", "1 hour"];
    return ask(sleep ? ASK_SLEEP : ASK_TIMER, ...times.map((time) => `${name} ${time}`));
  }
  if (full(String.raw`(?:(?:set|change|adjust) )?(?:the )?volume(?: to| level)?`, t)) return ask(ASK_LOUD, ...HOW_LOUD);
  return null;
}

/**
 * The words that answer a question just asked: "45 minutes" after "Pause the TV in how long?" is
 * a sleep timer. Null when they are something else: a command of its own.
 */
const CHOSEN_TIMER = /^(?:cancel|add (?<more>.+?) to) the (?<name>.+?)(?<asleep> sleep)? (?:timer|alarm)$/i;
const ALL = ["cancel all timers", "cancel everything"];

/**
 * The timer a choice we offered names. Its name can be anything ("Take the pizza out of the oven"),
 * so it is taken as it is and not read as words of a command.
 */
function chosenTimer(choice: string): Plan | null {
  const { more, name: called, asleep } = choice.match(CHOSEN_TIMER)?.groups ?? {};
  if (!called || called.toLowerCase() === "sleep") return planText(choice);
  const alarm = / alarm$/i.test(choice);
  const name = alarm ? called + (asleep ?? "") : called; // (one called "Go to sleep" is no sleep timer)
  const kind: Record<string, ArgValue> = alarm ? { alarm: true } : asleep ? { kind: "sleep" } : {};
  if (more === undefined) return cancelTimer({ label: name, ...kind });
  const long = length(more.toLowerCase());
  return long && plan("timer", [step("timer_add", { minutes: long.minutes, label: name, ...kind })]);
}

export function planAnswer(question: string, choices: string[], utterance: string): Plan | null {
  const t = normalize(utterance);
  let said = digits(t.replace(/^(?:(?:make|set) it )?(?:(?:for|in|to|at|about) )?/, ""));
  if (question.endsWith(ASK_LOUD) && full(String.raw`\d{1,3}(?: percent|%)?`, said)) return planText(`volume ${said}`);
  const at = full(String.raw`(?:(?:make|set) it )?(?:for )?(?:at|until|till) (${CLOCK}|\d{1,2})`, digits(t));
  if (question === ASK_ALARM && !at && /^\d{1,3}$/.test(said) && (/^(?:(?:make|set) it )?in /.test(t) || Number(said) > 23 || choices.join(" ").includes(` ${said} minutes`))) said += " minutes"; // no hour of the day
  if (question === ASK_ALARM && (length(said) || full(CLOCK, said))) return planText(`set an alarm for ${said}`);
  if (at && [ASK_SLEEP, ASK_TIMER, ASK_ALARM].includes(question)) {
    const then = planText(`${question === ASK_SLEEP ? "pause at" : "alarm for"} ${g(at, 1)}`); // "at 7" is no length
    if (then) return then;
  }
  if ((question === ASK_SLEEP || question === ASK_TIMER) && length(said)) return planText(`${question === ASK_SLEEP ? "sleep " : ""}timer ${said}`);
  if ((question === ASK_SLEEP || question === ASK_TIMER) && full(CLOCK, said)) return planText(`${question === ASK_SLEEP ? "pause at" : "alarm for"} ${said}`); // "at 7 pm"
  const commands = choices.map(normalize);
  const kinds = saidAlarm(t)["alarm"] ? ["alarm", "timer"] : ["timer", "alarm"]; // the one said first
  const offered = choices[commands.indexOf(t)] ?? "";
  if (CHOSEN_TIMER.test(offered)) return chosenTimer(offered);
  if (commands[0]?.startsWith("add ")) {
    // "Add 5 minutes to the pasta timer"
    const which = said.replace(/^(?:to )?(?:(?:the|my) )?|(?: one| timer| alarm)$/g, "");
    const nth = which === "last" ? commands.length : Object.hasOwn(ORDINALS, which) ? ORDINALS[which]! : 0;
    const named = kinds.map((kind) => commands.findIndex((c) => c.endsWith(` the ${which} ${kind}`))).find((i) => i >= 0);
    const meant = nth > 0 && nth <= commands.length ? choices[nth - 1] : choices[named ?? -1];
    return meant === undefined ? null : chosenTimer(meant);
  }
  if (ALL.includes(commands.at(-1) ?? "")) {
    if (full("(?:all|both|every one|everything)(?: of them| timers)?", said)) return planText(commands.at(-1)!);
    const which = said.replace(/^(?:(?:cancel|stop) )?(?:(?:the|my) )?/, "").replace(/ (?:one|timer|alarm)$/, "");
    const same = kinds.map((kind) => commands.indexOf(`cancel the ${which} ${kind}`)).find((i) => i >= 0);
    if (same !== undefined) return chosenTimer(choices[same]!);
    if (which === "sleep") return planText("cancel the sleep timer");
    const named = choices.slice(0, -1);
    const nth = which === "last" ? named.length : Object.hasOwn(ORDINALS, which) ? ORDINALS[which]! : 0;
    if (nth > 0 && nth <= named.length) return chosenTimer(named[nth - 1]!);
    const fits = timersCalled(named.map((c) => CHOSEN_TIMER.exec(c)?.groups?.["name"] ?? ""), which);
    if (fits.length === 1) return chosenTimer(named[fits[0]!]!);
    const long = length(which);
    if (long) return cancelTimer({ label: long.name, ...saidAlarm(t) }); // "10 minute": never a new timer
  }
  return null;
}

function searchPlan(query: string, music: boolean): Plan {
  const source = music ? "ytmusic" : "youtube";
  return plan("media.play", [step("navigate", { query, source, play: false })], { query });
}

const SUBS = String.raw`(?:subtitles?|closed captions?|captions?|cc)`;
const LANG = byLengthDesc(Object.keys(SPOKEN_LANGUAGES)).join("|");

function subtitles(state: string, lang?: string): Plan {
  const args: Record<string, ArgValue> = { state };
  if (lang) args["lang"] = SPOKEN_LANGUAGES[lang]!;
  return plan("media.control", [step("subtitles", args)]);
}

function planSubtitles(t: string): Plan | null {
  const end = String.raw`(?: please)?`;
  if (full(String.raw`(?:turn off|switch off|disable|hide|remove|stop)(?: the)? ${SUBS}${end}`, t)) return subtitles("off");
  if (full(String.raw`(?:(?:turn|switch) )?(?:the )?${SUBS} off${end}`, t)) return subtitles("off");
  const on = String.raw`(?:turn on|switch on|enable|show|display|put on|activate)`;
  let m = full(String.raw`${on}(?: the)?(?: (${LANG}))? ${SUBS}(?: in (${LANG}))?${end}`, t);
  if (m) return subtitles("on", g(m, 1) || g(m, 2));
  m = full(String.raw`(?:(?:turn|switch) )?(?:the )?(?:(${LANG}) )?${SUBS}(?: on)?(?: in (${LANG}))?${end}`, t);
  if (m) {
    const lang = g(m, 1) || g(m, 2);
    return subtitles(lang || t.endsWith(" on") ? "on" : "toggle", lang);
  }
  return null;
}

const browser = (action: string): Plan => plan("browser.tab", [step("browser_nav", { action })]);

function planBrowser(t: string): Plan | null {
  if (full(String.raw`(?:open |make |start |create |give me )?(?:a )?new tab(?: please)?`, t)) return browser("new_tab");
  if (
    full(
      String.raw`(?:go back|back a page|navigate back|(?:go (?:back )?to )?(?:the )?previous page` +
        String.raw`|go back to (?:the )?(?:previous|last) page)`,
      t,
    )
  )
    return browser("back");
  if (full(String.raw`(?:go forward|forward a page|navigate forward|next page)`, t)) return browser("forward");
  if (full(String.raw`(?:reload|refresh)(?: the| this)?(?: page| tab)?`, t)) return browser("reload");
  if (full(String.raw`(?:next|switch to the next|go to the next) tab`, t)) return browser("next_tab");
  if (full(String.raw`(?:previous|prev|last|switch to the previous|go to the previous) tab`, t)) return browser("prev_tab");
  if (
    full(
      String.raw`(?:duplicate|clone|copy)(?: this| the(?: current)?)? tab` +
        String.raw`|(?:open|make) (?:a )?(?:copy|duplicate) of (?:this|the(?: current)?) tab`,
      t,
    )
  )
    return browser("duplicate_tab");
  if (
    full(
      String.raw`(?:re-?open|restore|bring back|undo clos(?:e|ing))(?: the| my| that| this)?` +
        String.raw`(?: last| previous| closed| last closed)? tab(?: (?:i|you|we) (?:just )?closed)?` +
        String.raw`|open the (?:last )?closed tab(?: again)?`,
      t,
    )
  )
    return browser("reopen_tab");
  const m = full(String.raw`(?:scroll|page) (up|down)(?: a (?:bit|little)| some| more| a lot)?`, t);
  if (m) return browser(`scroll_${g(m, 1)}`);
  return null;
}

const ENGINE_NAMES: Record<string, string> = {
  google: "google",
  bing: "bing",
  duckduckgo: "duckduckgo",
  edge: "bing",
  "the web": "bing",
  "the internet": "bing",
};

function planPageActions(t: string): Plan | null {
  const site = "(youtube music|yt music|youtube)";
  let m = full(String.raw`(?:search|look up)(?: for)? (.+?) on ${site} in a new tab`, t);
  if (m) {
    const music = g(m, 2)!.includes("music") || g(m, 2) === "yt music";
    return plan("media.play", [step("browser_nav", { action: "new_tab" }), ...searchPlan(g(m, 1)!, music).steps], { query: g(m, 1)! });
  }
  if (t.endsWith(" in a new tab")) {
    const here = planPageActions(t.slice(0, -" in a new tab".length));
    if (here?.steps[0]?.op === "navigate") return { ...here, steps: [newTab(), ...here.steps] };
    if (here?.steps[0]?.op === "page_search") return planPageActions(`search the web for ${here.slots["query"]}`); // not on this page
    if (here?.steps[0]?.op === "web_search") return here; // which opens its own
  }
  const engines = "(google|bing|duckduckgo|edge|the web|the internet)";
  for (const pattern of [
    String.raw`(?:search|look up|find)(?: for)? (?<q>.+?) (?:on|in|with|using) (?<e>${engines})`,
    String.raw`(?:search|look up) (?<e>${engines}) for (?<q>.+)`,
    String.raw`(?<e>google) (?<q>.+)`,
  ]) {
    m = full(pattern, t);
    if (m) {
      // by name: "google edge" looks for "edge", though that is an engine's word too
      const query = m.groups!["q"]!.trim();
      const engine = ENGINE_NAMES[m.groups!["e"]!]!;
      return plan("browser.navigate", [step("web_search", { query, engine })], { query });
    }
  }
  m = full(String.raw`(?:search|look up)(?: for)? (.+?) on ${site}`, t);
  if (m) return searchPlan(g(m, 1)!, g(m, 2)!.includes("music") || g(m, 2) === "yt music");
  m = full(String.raw`(?:search (?:(?:on|in) )?|look (?:on|in) )${site} for (.+)`, t);
  if (m) return searchPlan(g(m, 2)!, g(m, 1)!.includes("music") || g(m, 1) === "yt music");
  const others = byLengthDesc(Object.keys(OPEN_URLS).map(pyEscape)).join("|");
  m =
    full(String.raw`(?:search (?:(?:on|in) )?|look (?:on|in) )(?<s>${others}) for (?<q>.+)`, t) ||
    full(String.raw`(?:search(?: for)?|look up|find) (?<q>.+) on (?<s>${others})`, t);
  if (m) {
    // their own search: go there, then type into its search bar
    const [site, query] = [m.groups!["s"]!, m.groups!["q"]!.trim()];
    return plan("browser.navigate", [step("navigate", { url: OPEN_URLS[site]! }, "navigated"), step("page_search", { query })], { site, query });
  }
  m = full(String.raw`(?:search(?: for)?|look up) (.+)`, t);
  if (m) {
    const query = g(m, 1)!.trim();
    return plan("browser.navigate", [step("page_search", { query })], { query });
  }

  const ep = String.raw`(?:episode|ep\.?)(?: number)? ?${NUM}`;
  m = full(String.raw`${PICK_VERB}(?:the )?${ep}(?: please)?`, t);
  if (m) return pickPlan({ episode: Number.parseInt(g(m, 1)!, 10) });
  m = full(String.raw`${PICK_VERB}(?:the )?(?:${ORD}) episode(?: please)?`, t);
  if (m) return pickPlan({ episode: ordinal(m, 1) });
  m = full(String.raw`${PICK_VERB}(?:the )?(?:${ORD})(?: one| result| video| link| item| song| track)?` + String.raw`(?: please)?`, t);
  if (m && (g(m, 1) || g(m, 2))) return pickPlan({ result: ordinal(m, 1) });
  m = full(String.raw`${PICK_VERB}(?:number|no\.?|#) ?${NUM}(?: please)?`, t);
  if (m) return pickPlan({ result: Number.parseInt(g(m, 1)!, 10) });
  return null;
}

const CLICK_NOT_TEXT = new Set(["it", "that", "this", "there", "here", "screen", "the screen", "mouse", "button"]);

function planClickText(t: string): Plan | null {
  const q = "\"'“”";
  const m = full(
    String.raw`(?:click|press|tap|hit|select|choose|touch)(?: on)?(?: the)?` +
      String.raw`(?: (?:button|link|option|tab|text|word|menu|dropdown|drop down))?` +
      String.raw`(?: (?:that |which )?(?:says|reads|called|named|labeled|labelled|with))?` +
      `[ ${q}]*(.+?)[ ${q}]*` +
      String.raw`(?: (?:on|in) (?:the|this) (?:screen|page|tv))?(?: (?:button|link|option|tab))?` +
      String.raw`(?: please)?`,
    t,
  );
  if (!m) return null;
  const text = g(m, 1)!.trim();
  if (CLICK_NOT_TEXT.has(text) || text.length > 60) return null;
  return plan("browser.navigate", [step("click_text", { text })], { text });
}

const SITES: Record<string, string> = { "youtube music": "ytmusic", youtube: "youtube" };
const SITE_URLS: Record<string, string> = { "youtube music": "https://music.youtube.com/", youtube: "https://www.youtube.com/" };
/** "open netflix": the home page of the sites people watch (the phone's Apps row sends these too). */
export const OPEN_URLS: Record<string, string> = {
  netflix: "https://www.netflix.com/",
  spotify: "https://open.spotify.com/",
  "disney plus": "https://www.disneyplus.com/",
  "disney+": "https://www.disneyplus.com/",
  disney: "https://www.disneyplus.com/",
  "prime video": "https://www.primevideo.com/",
  "amazon prime": "https://www.primevideo.com/",
  prime: "https://www.primevideo.com/",
  twitch: "https://www.twitch.tv/",
  plex: "https://app.plex.tv/",
  crunchyroll: "https://www.crunchyroll.com/",
  hulu: "https://www.hulu.com/",
  max: "https://play.max.com/",
  "apple tv": "https://tv.apple.com/",
};
const newTab = (): Step => step("browser_nav", { action: "new_tab" });

// Said without "open", a word with a dot is only taken for an address when it ends like one.
const ADDRESS_ENDS =
  String.raw`(?:[a-z]{2}|com|org|net|edu|gov|info|app|dev|live|video|film|stream|online|site|news|show` +
  String.raw`|movie|tube|games?|world|radio|music|club|shop|store|media|xyz)`;
const ADDRESS = new RegExp(
  String.raw`^(?:(?:(?<opens>open(?: up)?|go to|visit|take me to|bring up|show(?: me)?|load|launch)|play|watch|put on)(?: the)?(?: website| site| page)? )?` +
    String.raw`(?<scheme>https?://)?(?<host>(?:[a-z0-9-]+(?:\.| dot ))+${ADDRESS_ENDS})` +
    String.raw`(?<rest>(?::\d{1,5})?(?:[/?#]\S*)?)(?: website| site)?(?: on the (?:tv|screen))?` +
    String.raw`(?<tab> in a new tab)?$`,
  "i",
);
const ANY_CASE_FILLER = new RegExp(FILLER.source, "i");
const SITE_HOSTS: Record<string, string> = Object.fromEntries(
  [...Object.entries(OPEN_URLS), ...Object.entries(SITE_URLS)].reverse().map(([name, url]) => [url.replace(/^https:\/\/(?:www|open|app|play)?\.?|\/$/g, ""), name]),
);

/** "open bbc.co.uk", "bbc dot co dot uk", or a pasted link: that page, as it was typed. */
function planAddress(utterance: string): Plan | null {
  const said = utterance.trim().replace(ANY_CASE_FILLER, "").replace(TRAILING, "").replace(/(?:,? please)+$/i, "");
  const m = said.match(ADDRESS);
  if (!m) return null;
  const { scheme, rest = "", tab = "" } = m.groups!;
  const host = m.groups!["host"]!.toLowerCase().replaceAll(" dot ", ".");
  if (/\.[a-z0-9]\./.test(host) && !(scheme || rest || m.groups!["opens"])) return null; // "play will.i.am"
  const known = host.replace(/^www\./, "");
  if (Object.hasOwn(SITE_HOSTS, known) && !rest.replace(/^\/+|\/+$/g, "")) return planSite(`open ${SITE_HOSTS[known]}${tab.toLowerCase()}`);
  const go = step("open_url", { url: `${(scheme ?? "https://").toLowerCase()}${host}${rest}` });
  return plan("browser.navigate", tab ? [newTab(), go] : [go], { address: known });
}

function planSite(t: string): Plan | null {
  const site = "(youtube music|youtube)";
  let m = full(
    String.raw`(?:play|put on|queue up|start)(?: some)? (.+?) (?:on|in|from|using|with) (?:the )?${site}` +
      String.raw`(?: (?:app|website|site))?( in a new tab)?`,
    t,
  );
  if (m) {
    const query = g(m, 1)!.trim();
    const name = g(m, 2)!;
    const play = step("navigate", { query, source: SITES[name]!, play: true }, "video_playing");
    return plan("media.play", g(m, 3) ? [newTab(), play] : [play], { query, site: name });
  }
  if (Object.hasOwn(SITE_URLS, t)) t = `open ${t}`;
  m = full(
    String.raw`(?:open|go to|launch|take me to|bring up|start)(?: up)?(?: the)? ${site}` + String.raw`(?: (?:app|website|site|home ?page))?( in a new tab)?`,
    t,
  );
  if (m) {
    const name = g(m, 1)!;
    const go = step("navigate", { url: SITE_URLS[name]! }, "navigated");
    return plan("browser.navigate", g(m, 2) ? [newTab(), go] : [go], { site: name });
  }
  const others = byLengthDesc(Object.keys(OPEN_URLS).map(pyEscape)).join("|");
  if (Object.hasOwn(OPEN_URLS, t) && t !== "max") t = `open ${t}`; // "netflix" alone: what else could it mean?
  m = full(
    String.raw`(?:open|go to|launch|take me to|bring up|start|put on)(?: up)?(?: the)? (${others})` +
      String.raw`(?: (?:app|website|site|home ?page))?( in a new tab)?`,
    t,
  );
  if (m) {
    const name = g(m, 1)!;
    const go = step("navigate", { url: OPEN_URLS[name]! }, "navigated");
    return plan("browser.navigate", g(m, 2) ? [newTab(), go] : [go], { site: name });
  }
  return null;
}

const VOICE_NAMES: Record<string, string> = {
  sterling: "british_male",
  aurora: "british_female",
  jarvis: "british_male",
  "british male": "british_male",
  british: "british_male",
  butler: "british_male",
  friday: "british_female",
  "british female": "british_female",
  chill: "us_male",
  "american male": "us_male",
  "us male": "us_male",
  aria: "us_female",
  "american female": "us_female",
  "us female": "us_female",
};
const STYLE_NAMES: Record<string, string> = {
  jarvis: "jarvis",
  butler: "jarvis",
  formal: "jarvis",
  polite: "jarvis",
  friendly: "friendly",
  casual: "friendly",
  chatty: "friendly",
  brief: "brief",
  short: "brief",
  concise: "brief",
  minimal: "brief",
};
const voice = (args: Record<string, ArgValue>): Plan => plan("system", [step("voice_pref", args)]);

function planBrowserPrefs(t: string): Plan | null {
  const blocker = String.raw`(?:ad ?block(?:ing|er)?|pop[- ]?up blocker|pop[- ]?up blocking|pop[- ]?up protection)`;
  const allow = String.raw`(?:allow|let|stop blocking) (?:all )?(?:ads?|pop[- ]?ups?)(?: through)?`;
  if (full(String.raw`(?:turn off|switch off|disable|stop|deactivate) (?:the )?${blocker}`, t) || full(allow, t))
    return plan("system", [step("browser_pref", { adblock: false })]);
  if (full(String.raw`(?:turn on|switch on|enable|start|activate) (?:the )?${blocker}`, t) || full(String.raw`block (?:all )?(?:ads?|pop[- ]?ups?)`, t))
    return plan("system", [step("browser_pref", { adblock: true })]);
  return null;
}

const SAVED = String.raw`(?:bookmarks?|bookmarked|saved|favou?rites?|favou?rite)`;
const bookmark = (args: Record<string, ArgValue>): Plan => plan("system", [step("bookmark", { ...args })]);

function planBookmarks(t: string): Plan | null {
  const thisPage = String.raw`(?:this|the current|the open)(?: page| site| tab| link| website)?`;
  const mine = String.raw`(?:my |the )?${SAVED}(?: pages| list)?`;
  if (full(String.raw`(?:save|bookmark|favou?rite|pin|keep) ${thisPage}(?: for later)?`, t)) return bookmark({ action: "add" });
  if (full(String.raw`(?:add|put) ${thisPage} (?:to|in|into|on) ${mine}`, t)) return bookmark({ action: "add" });
  if (full(String.raw`(?:remove|delete|forget|unsave|unbookmark|take) ${thisPage} (?:from )?${mine}`, t))
    return bookmark({ action: "remove", current: true });
  if (full(String.raw`(?:unsave|unbookmark) (?:this|it)(?: page)?`, t)) return bookmark({ action: "remove", current: true });
  // "my saved pages" is the list, not a page called "pages"
  const named = String.raw`(?: page| site| link)?(?: for| called| named|:)? (?!(?:pages?|sites?|links?|list)$)(.+)`;
  let m = full(String.raw`(?:remove|delete|forget|unsave|unbookmark) (?:the |my )?${SAVED}${named}`, t);
  if (m) return bookmark({ action: "remove", name: g(m, 1)!.trim() });
  m =
    full(String.raw`(?:open|go to|load|show|pull up|take me to) (?:my |the |a )?${SAVED}${named}`, t) ||
    full(String.raw`(?:open|go to|load|pull up|take me to) (.+?) (?:from|in|on) ${mine}`, t) ||
    // "play saved by the bell", "play my favorite things" are names; a saved page says so
    full(String.raw`play (?:my |the |a )?(?:bookmark(?:s|ed)?|${SAVED} (?:page|site|link))${named}`, t);
  if (m) return bookmark({ action: "open", name: g(m, 1)!.trim() });
  return null;
}

function planVoice(t: string): Plan | null {
  const noun = String.raw`(?:the )?(?:voice|spoken|talking|audio) (?:replies|reply|responses|feedback)`;
  let m = full(String.raw`(?:(?:turn|switch|set) )?${noun} (on|off)`, t) || full(String.raw`(?:turn|switch) (on|off) ${noun}`, t);
  if (m) return voice({ enabled: g(m, 1) === "on" });
  if (full("stop talking|stop replying|stop speaking|no more talking", t)) return voice({ enabled: false });
  if (full("start talking|talk to me|speak to me|start replying", t)) return voice({ enabled: true });
  if (full(String.raw`(?:also )?(?:speak|talk|reply) (?:for|on) (?:the )?buttons?(?: taps?)?`, t)) return voice({ buttons: true });
  if (full(String.raw`(?:don't|do not|stop) (?:speak|talk|reply) (?:for|on) (?:the )?buttons?`, t)) return voice({ buttons: false });
  if (full(String.raw`(?:test|try|check)(?: out)?(?: the| your)? voice|say something`, t)) return voice({ test: true });
  const styles = byLengthDesc(Object.keys(STYLE_NAMES)).join("|");
  m = full(String.raw`(?:(?:set|change|use) )?(?:the )?(?:voice |reply )?style(?: to)? (${styles})`, t);
  m = m || full(String.raw`(?:be|sound|talk|reply)(?: a bit)?(?: more)? (${styles})`, t);
  if (m) return voice({ style: STYLE_NAMES[g(m, 1)!]! });
  const names = byLengthDesc(Object.keys(VOICE_NAMES)).join("|");
  m = full(String.raw`(?:use|switch to|change to|set|try)(?: the)? (${names}) voice`, t);
  m = m || full(String.raw`(?:use|switch to|change to|set|try)(?: the)? (${names})`, t);
  m = m || full(String.raw`(?:change|set|switch)(?: the| your)? voice(?: to)?(?: the)? (${names})`, t);
  if (m) {
    const name = g(m, 1)!;
    if (["sterling", "aurora", "jarvis", "friday", "chill", "aria"].includes(name) || name.includes(" ") || t.includes("voice")) {
      return voice({ voice: VOICE_NAMES[name]! });
    }
  }
  return null;
}

/** A plan for a recognized command, else null (the desktop app would ask its AI). */
const DO_IT =
  String.raw`(?:play|make|turn|put|do|run) (?:it|this|that)(?: (?:a (?:bit|little)|much|even|way))?` +
  String.raw` (slower|faster|louder|quieter|softer|again|from the (?:start|beginning))`;
const DO_IT_AS: Record<string, string> = { softer: "quieter", again: "start over", "from the start": "start over", "from the beginning": "start over" };

/** What a phone says to undo a cancelled timer: the time it had left, and the name it had. A line for each, when all of them were stopped. */
function planTimerBack(utterance: string): Plan | null {
  const steps: Step[] = [];
  for (const line of utterance.trim().split("\n")) {
    const m = line.match(/^bring back the (?:(sleep|screen) )?(timer|alarm) with (\d{1,5}) seconds: (.{1,60})$/i);
    if (!m || !Number(m[3])) return null;
    const action = { sleep: "pause", screen: "sleep_display" }[(m[1] ?? "").toLowerCase()] ?? "notify";
    steps.push(step("timer_start", { minutes: Number(m[3]) / 60, label: m[4]!, action, back: true, ...(m[2]!.toLowerCase() === "alarm" ? { alarm: true } : {}) }));
  }
  return steps.length <= 8 ? plan("timer", steps) : null; // (no plan is longer)
}

const LEFT = "(?:left|remaining|to go)";
const HOW_LONG =
  String.raw`(?:how (?:long|much (?:time|longer)|many minutes)(?: (?:is|are|does|do|has|have))?` +
  String.raw`(?: (?:there|i|we|you))?(?: have)?(?: got)?)`;
const ITS_NAME =
  String.raw`(?:the |my |this |that )?(?!(?:the|my|i|we|you|has|have|is|are|does|do|there|got)\b)` +
  String.raw`([a-z0-9:]+(?: [a-z0-9]+){0,3}?)(?: timer| alarm)?`;
const TIME_LEFT =
  String.raw`${HOW_LONG} ${LEFT}(?: (?:on|of|in|for) ${ITS_NAME})?` +
  String.raw`|${HOW_LONG} ${ITS_NAME}(?: have| got)? ${LEFT}` +
  String.raw`|${HOW_LONG} (?:on|for) (?:the |my )?([a-z]+(?: [a-z]+)?) (?:timer|alarm)` +
  String.raw`|when (?:does|will|is) (?:the|my) (?:next )?(?:([a-z0-9:]+(?: [a-z0-9]+){0,3}) )?(?:timer|alarm)` +
  String.raw` (?:end|ring|go off|up|done|over|finish(?:ed)?)` +
  String.raw`|(?:what|which) (?:timers|alarms) are (?:running|on|set|there)|time left` +
  String.raw`|show(?: me)? (?:the|my) (?:timers|alarms)` +
  String.raw`|(?:when|what time) (?:is|are) (?:the|my) (?:next )?(?:timer|alarm)s?(?: set(?: for)?)?`;
const A_FILM = "(?:movie|film|video|show|episode|song|track|tv|game|match|race|concert|programme?|clip)";
const WATCHED = "(?:(?:the |this |that )?(?:movie|film|video|show|episode|song|track|clip)|it|this|that)";
/** "how much is left of the film", "when does it finish" */
const FILM_LEFT =
  String.raw`how much(?: more| longer)?(?: is| do (?:i|we) have)? ${LEFT}(?: (?:of|in|on) ${WATCHED})?` +
  String.raw`|how much(?: more)? of ${WATCHED}(?: is)? ${LEFT}` +
  String.raw`|(?:when|what time) (?:does|will|is) ${WATCHED}` +
  String.raw` (?:end|finish|stop|be (?:over|done|finished)|over|done|finished)`;
const THANKS =
  String.raw`(?:(?:ok|okay|great|perfect|awesome|cool|nice|lovely|good)(?:,? )?)*` +
  String.raw`(?:thanks|thank you|thx|cheers|good job|well done|nice one)` +
  String.raw`(?: (?:a lot|so much|very much|mate|buddy|again|armrest|everyone))*`;

const CLOCK_PLEASE =
  String.raw`(?:what(?:'s|s| is) the time|what time is it` +
  String.raw`|(?:tell|show) me the time|do you (?:know|have) the time)(?: (?:now|right now|is it))?`;
const GOOD_NIGHT =
  String.raw`(?:ok(?:ay)? )?(?:good ?night|night night|nighty night|time for bed|bed ?time` +
  String.raw`|i(?:'m|m| am) (?:going|off) to (?:bed|sleep))(?: (?:everyone|all|armrest|tv))?`;
const NO_PAUSE = "A timer can't be paused. Say \u201cadd 5 minutes\u201d to give it more time.";
const WHO_IS_HERE = "Everyone who is connected is listed on the Remote page, at the bottom.";
const HELLO = "Hello! Say what you'd like to watch, or \u201cwhat can you do?\u201d";
const ONE_TAB = "I close one tab at a time: say \u201cclose the tab\u201d, or pick them under Browse.";
const say = (text: string): Plan => plan("system", [step("say", { text })]);

/** "How long is left on the rice timer?" is on this TV, not on the web; "thanks" is no title. */
function planSmallTalk(t: string): Plan | null {
  if (full(CLOCK_PLEASE, t)) return plan("timer", [step("time_left", { of: "clock" })]);
  if (full(GOOD_NIGHT, t)) return ask("Good night! And the TV?", ...AT_NIGHT);
  if (full(String.raw`(?:pause|hold|freeze|resume|unpause) (?!.*\b(?:and|then)\b)${RUNNING}s?`, t)) return say(NO_PAUSE);
  if (full(String.raw`(?:close|shut|exit) (?:all|every|all of)(?: the| my| of the| of my)?(?: open)? tabs?|close everything`, t)) return say(ONE_TAB);
  if (full(String.raw`(?:hello|hi|hey|good (?:morning|afternoon|evening))(?: (?:there|armrest|tv))?`, t)) return say(HELLO);
  if (full(String.raw`(?:who(?:'s| is| are)|which (?:phones|people|friends) are) (?:all )?(?:connected|here|online)(?: (?:right )?now)?`, t)) return say(WHO_IS_HERE);
  if (full(THANKS, t)) return say("You're welcome.");
  if (full(FILM_LEFT, t)) return plan("timer", [step("time_left", { of: "film" })]);
  const m = full(TIME_LEFT, t);
  if (!m) return null;
  const name = [...m].slice(1).find(Boolean) ?? "";
  if (full(A_FILM, name)) return plan("timer", [step("time_left", { of: "film" })]);
  if (name === "sleep" || name === "sleep timer") return plan("timer", [step("time_left", { kind: "sleep" })]);
  const named = !["", "it", "timer", "alarm", "timers", "alarms", "there", "time"].includes(name);
  return plan("timer", [step("time_left", named ? thisOne(name, t) : /\balarms?\b/.test(t) ? { kind: "alarm" } : {})]);
}

export function planText(utterance: string): Plan | null {
  const start = planTimerBack(utterance) ?? planAddress(utterance);
  if (start) return start;
  const it = full(DO_IT, normalize(utterance));
  if (it) return planText(DO_IT_AS[g(it, 1)!] ?? g(it, 1)!); // "play it slower" is no title
  if (SEARCH_THEN_PICK.test(normalize(utterance))) return null; // needs a look at the results
  const single = planSingle(utterance);
  if (single?.steps[0]?.op === "click_text") return planCompound(utterance) ?? single; // "press enter and go back" is two things
  return single ?? planSmallTalk(normalize(utterance)) ?? planQuestion(normalize(utterance)) ?? planWebQuestion(utterance) ?? planCompound(utterance);
}

// What a typing thumb gets wrong most.
const KNOWN_WORDS = [
  "play", "pause", "resume", "netflix", "youtube", "spotify", "twitch", "volume", "mute",
  "unmute", "subtitles", "fullscreen", "next", "previous", "timer", "minutes", "louder",
  "quieter", "open", "search", "forward", "rewind", "skip", "cancel",
];

/**
 * One letter left out, put in twice or swapped with its neighbour. Not one letter for another:
 * "plan" is a word of its own, not "play" gone wrong.
 */
function slipped(typed: string, meant: string): boolean {
  if (typed === meant || typed[0] !== meant[0]) return false;
  if (typed.length === meant.length) {
    let i = 0;
    while (typed[i] === meant[i]) i++;
    return typed[i] === meant[i + 1] && typed[i + 1] === meant[i] && typed.slice(i + 2) === meant.slice(i + 2);
  }
  const [short, long] = typed.length < meant.length ? [typed, meant] : [meant, typed];
  return long.length - short.length === 1 && [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}

const SITE_WORDS = ["netflix", "youtube", "spotify", "twitch"];
/** After these comes the name of something, which is left as it was typed. */
const NAMING_VERBS = new Set(["play", "watch", "listen", "put", "search", "find", "look", "open"]);
const REAL_WORDS = new Set(["time", "times", "minute", "subtitle"]);

function respell(word: string, knownWords: string[]): string {
  if (word.length <= 3 || REAL_WORDS.has(word)) return word;
  return knownWords.find((known) => slipped(word, known) && word !== `${known}s` && word !== `${known}d`) ?? word;
}

function spelling(utterance: string): string {
  const words = normalize(utterance).split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const first = respell(words[0]!, KNOWN_WORDS);
  if (!NAMING_VERBS.has(first)) return words.map((word) => respell(word, KNOWN_WORDS)).join(" ");
  const rest = words.slice(1).map((word, i) => {
    const before = i === 0 ? first : words[i]!;
    return before === "on" || before === "from" || before === first ? respell(word, SITE_WORDS) : word;
  });
  return [first, ...rest].join(" ");
}

// Points at the page, or is no name of anything: only a look at the screen could tell what it is.
const NOT_A_NAME =
  String.raw`(?:it|this|that|these|those|one|something|anything|another|more)` +
  String.raw`(?: (?:one|video|song|episode|result|movie|show|page|else|again|now|here|next)s?)?` +
  String.raw`|(?:it|this|that) on .*` +
  String.raw`|(?:number|episode|season|result)(?: .*)?` +
  String.raw`|(?:the |my )?(?:first|second|third|last|next|previous|other|same)` +
  String.raw`(?: (?:one|video|song|episode|result|movie|show))?` +
  String.raw`|the (?:one|pilot|video|song|movie|show|tv|screen)(?: .*)?` +
  String.raw`|(?:an? )?(?:video|song|movie|film|show|game|playlist|episode)s?` +
  String.raw`|.* (?:and|then) (?:then )?(?:full ?screen|volume|mute|pause|turn|open|set|close|go|skip|` +
  String.raw`play|search|make|put)\b.*`;

/** "play lofi" where no AI answers (there is none here): what YouTube finds. */
/** Things of the player, the room and the PC: after "put ... on" or "show me", never a video of that name. */
const CONTROL =
  String.raw`(?:the |my |a |some )?(?:(?:[a-z]+ )?(?:subtitles?|closed captions?|captions?|cc)` +
  String.raw`(?: in [a-z]+)?|sound|audio|volume|mute|full ?screen|lights?|lamps?|timers?|alarms?|` +
  String.raw`microphone|mic)(?: back)?`;
const ON_THE_PC =
  String.raw`(?:the |my |all the |all my )?(?:bookmarks?|favou?rites?|saved pages?|tabs?|menu|time|clock|` +
  String.raw`settings|history|controls?|buttons?|desktop|keyboard|touchpad|phones?|page)`;

export function planWithoutAi(utterance: string): Plan | null {
  const spelled = spelling(utterance);
  if (spelled !== normalize(utterance)) {
    const right = planText(spelled);
    if (right) return right;
  }
  const places = Object.keys({ ...OPEN_URLS, ...SITE_URLS })
    .map(pyEscape)
    .sort((a, b) => a.length - b.length)
    .join("|");
  // "go to netflix and play dune", "put dune on"
  let m = full(
    String.raw`(?:open|go to|launch) (?<s>${places}) (?:and then|then|and) (?:play|watch|put on|search(?: for)?|find|look for) (?<q>.+)`,
    spelled,
  );
  if (m) {
    const wish = `play ${m.groups!["q"]} on ${m.groups!["s"]}`;
    return planText(wish) ?? planWithoutAi(wish);
  }
  m = full("put (?!on )(.{2,100}) on", spelled) ?? full("put on (.{2,100})", spelled);
  if (m && full(CONTROL, g(m, 1)!)) return planText(`turn ${g(m, 1)} on`) ?? planText(g(m, 1)!); // "put the subtitles on": no title to look for
  if (m && !spelled.startsWith("put on ")) return planWithoutAi(`play ${g(m, 1)}`);
  m = full("(?:show|find) me (?:some |a )?(.{2,100})", spelled);
  if (m) {
    const thing = g(m, 1)!;
    const name = thing.replace(/^the /, "");
    if (Object.hasOwn(OPEN_URLS, name) || Object.hasOwn(SITE_URLS, name)) return planSite(`open ${name}`);
    if (full(CONTROL, thing) || full(ON_THE_PC, thing)) return planText(`show ${thing}`);
    if (!full(NOT_A_NAME, thing)) return planPageActions(`search youtube for ${thing}`); // which one is for them to say
  }
  m = full(
    String.raw`(?:play|put on|listen to|watch)(?: me)?(?: some)? (.{2,100}?)(?: for (?:me|us))?` +
      String.raw`(?: on (?:the )?(?:tv|screen))?( in a new tab)?`,
    spelled,
  );
  const what = m && g(m, 1);
  if (!what) {
    // "timer 10 minutes for pasta and play dune": both
    const both = full("(.+?) (?:and then|then|and) ((?:play|put on|listen to|watch) .+)", spelled);
    const first = both && planText(g(both, 1)!);
    const then = first && planWithoutAi(g(both, 2)!);
    return first && then && first.steps[0]?.op !== "ask" && then.steps[0]?.op !== "ask" ? mergePlans([first, then]) : null;
  }
  if (full(NOT_A_NAME, what)) {
    // "play dune on netflix and volume 30": both
    const both = full("(.+?) (?:and then|then|and) (.+)", spelled);
    const rest = both && planText(g(both, 2)!);
    const first = rest && planWithoutAi(g(both, 1)!);
    return first && rest.steps[0]?.op !== "ask" ? mergePlans([first, rest]) : null;
  }
  const tab = g(m!, 2) ?? "";
  const service = what.replace(/^the /, "");
  if (Object.hasOwn(OPEN_URLS, service) || Object.hasOwn(SITE_URLS, service)) return planSite(`open ${service}${tab}`); // "watch netflix": the place, not a video about it
  const elsewhere = byLengthDesc(Object.keys(OPEN_URLS).map(pyEscape)).join("|");
  const there = full(String.raw`(.+) (?:on|from|in|with) (${elsewhere})`, what);
  if (there && full(NOT_A_NAME, g(there, 1)!)) return planSite(`open ${g(there, 2)}${tab}`); // "something on netflix": choose there
  if (there) return planPageActions(`search ${g(there, 1)} on ${g(there, 2)}${tab}`); // YouTube is not what was asked for: that site's own search
  return planSite(`play ${what} on youtube${tab}`);
}

const SEARCH_THEN_PICK = new RegExp(
  String.raw`^(?:search|look up|find|google)\b.+?\b(?:and|then|and then)\s+(?:play|open|click|pick|choose|` +
    String.raw`select|watch|put on|start)\b.+\b(?:with|by|featuring|feat|from|where|that|which|any|the ` +
    String.raw`(?:best|newest|latest|first|top|most))\b`,
);
const WEB_QUESTION = new RegExp(
  String.raw`^(?:what(?:'s| is| are| was| were)|who(?:'s| is| was| are| won| wins| invented| made| wrote)|` +
    String.raw`when (?:is|was|did|does)|` +
    String.raw`where (?:is|are|was)|why (?:is|are|do|does|did)|` +
    String.raw`how (?:do|does|did|many|much|old|tall|far|long)` +
    String.raw`(?: i| you| to)?|how's|how is|can you tell me|tell me|do you know)\b.+`,
);
const WORLD_TOPIC = /\b(?:weather|forecast|temperature|news|score|scores|stock price|exchange rate)\b/;
/** "play the news", "close the news tab": a command about something of that name. */
const COMMAND_FIRST = new RegExp(
  String.raw`^(?:play|watch|listen|put|start|pause|stop|resume|continue|close|turn|switch|skip|next|save|` +
    String.raw`click|press|select|choose|pick|mute|unmute|set|cancel|remove|delete|add|type|make|move|rewind|` +
    String.raw`restart|replay|record)\b`,
);
const ABOUT_THE_SCREEN = new RegExp(
  String.raw`\b(?:this|that|these|those|it|its|playing|on (?:the )?screen|here|current|now playing|` +
    String.raw`i (?:just )?(?:said|asked|played)|you (?:just )?(?:did|said|played|opened)|` +
    String.raw`(?:left|remaining)$)\b`,
);
/** "what's the volume", "how do i pair a friend": about the remote itself, no search helps. */
const ABOUT_THE_REMOTE = new RegExp(
  String.raw`\b(?:the (?:volume|(?:sleep )?timer|(?:pairing |qr )?code|qr)\b(?! (?:of|for) )` + String.raw`|my (?:timers?|bookmarks|saved pages)|pair (?:a|my|another)|armrest)\b`,
);

function stripChars(s: string, chars: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a]!)) a++;
  while (b > a && chars.includes(s[b - 1]!)) b--;
  return s.slice(a, b);
}

function planWebQuestion(utterance: string): Plan | null {
  let t = normalize(utterance);
  if (t.split(/\s+/).filter(Boolean).length < 3 || ABOUT_THE_SCREEN.test(t) || ABOUT_THE_REMOTE.test(t)) return null;
  if (!WEB_QUESTION.test(t)) {
    if (!WORLD_TOPIC.test(t) || COMMAND_FIRST.test(t)) return null;
    t = t.replace(/^(?:open|go to|show(?: me)?|pull up|bring up|take me to|check) /, "");
  }
  const query = stripChars(t.replace(/^(?:can you )?(?:tell me|do you know)\s+/, ""), " ?.!");
  return plan("browser.navigate", [step("web_search", { query, aside: true })], { query });
}

const JOINERS = /\s*(?:,\s*(?:and\s+)?(?:then\s+)?|\band then\b|\bthen\b|\band\b)\s*/g;
const MAX_PARTS = 4;

function planPiece(piece: string, utterance: string): Plan | null {
  const at = utterance.toLowerCase().indexOf(piece); // an address keeps its capitals
  return planAddress(at < 0 ? piece : utterance.slice(at, at + piece.length)) ?? planSingle(piece);
}

function planCompound(utterance: string): Plan | null {
  const t = normalize(utterance);
  const cuts = [...t.matchAll(JOINERS)].map((m) => [m.index!, m.index! + m[0].length] as const);
  if (!cuts.length || cuts.length > MAX_PARTS * 2) return null;
  let best: Plan[] = [];
  for (let mask = 1; mask < 2 ** cuts.length; mask++) {
    const chosen = cuts.filter((_, i) => (mask >> i) & 1);
    if (chosen.length + 1 > MAX_PARTS || chosen.length + 1 <= best.length) continue;
    const bounds = [0, ...chosen.flat(), t.length];
    const pieces: string[] = [];
    for (let i = 0; i < bounds.length; i += 2) pieces.push(t.slice(bounds[i], bounds[i + 1]).trim());
    // a length alone is the rest of the piece before it, never a timer of its own
    const plans = pieces.map((piece) => (piece && !length(digits(piece)) ? planPiece(piece, utterance) : null));
    if (plans.every((p) => p !== null)) best = plans as Plan[];
  }
  if (best.length < 2) return null;
  return best.find((p) => p.steps[0]?.op === "ask") ?? mergePlans(best); // an open question comes before the rest
}

const sameStep = (a: Step, b: Step): boolean => a.op === b.op && a.expect === b.expect && JSON.stringify(a.args) === JSON.stringify(b.args);

export function mergePlans(plans: Plan[]): Plan | null {
  const steps: Step[] = [];
  const slots: Record<string, string | number> = {};
  for (const p of plans) {
    for (const s of p.steps) {
      const last = steps.at(-1);
      if (!(last && sameStep(last, s) && s.op === "browser_nav")) steps.push(s); // no double tabs
    }
    Object.assign(slots, p.slots);
  }
  if (steps.length > 8) return null;
  slots["parts"] = plans.length;
  return { intent: plans.at(-1)!.intent, slots, steps };
}

const KEY_NAMES: Record<string, string> = {
  escape: "esc",
  esc: "esc",
  enter: "enter",
  return: "enter",
  tab: "tab",
  space: "space",
  spacebar: "space",
  "space bar": "space",
  backspace: "backspace",
  delete: "delete",
  home: "home",
  end: "end",
  "page up": "pageup",
  "page down": "pagedown",
  left: "left",
  right: "right",
  up: "up",
  down: "down",
  "left arrow": "left",
  "right arrow": "right",
  "up arrow": "up",
  "down arrow": "down",
};
const MOD_NAMES: Record<string, string> = { control: "ctrl", ctrl: "ctrl", alt: "alt", shift: "shift" };
const KEY_WORD = byLengthDesc(Object.keys(KEY_NAMES).map(pyEscape)).join("|");
const MOD_WORD = Object.keys(MOD_NAMES).join("|");
const ONE_KEY = String.raw`(?:f ?(?:1[0-2]|[1-9])|${KEY_WORD}|[a-z0-9])`;
const PRESS = String.raw`(?:press|hit|tap|push|send)(?: the)?` + String.raw`((?: (?:${MOD_WORD})(?: key)?(?: and| plus|\+)?)*) ?(${ONE_KEY})(?: key| button)?`;

function planKeypress(t: string): Plan | null {
  const m = full(PRESS, t);
  if (!m) return null;
  const mods = [...(g(m, 1) ?? "").matchAll(new RegExp(MOD_WORD, "g"))].map((x) => MOD_NAMES[x[0]]!);
  const name = g(m, 2)!.replace("f ", "f"); // "f 11" is how it hears "F11"
  const args: Record<string, ArgValue> = { key: KEY_NAMES[name] ?? name };
  if (mods.length) args["mods"] = [...new Set(mods)].join("+");
  return plan("system", [step("press_key", args)]);
}

const SPEED_WORDS: Record<string, number> = { half: 0.5, normal: 1.0, regular: 1.0, double: 2.0 };
const RATE = String.raw`(\d(?:\.\d{1,2})?|\.\d{1,2}|\d point \d{1,2})`;
const TIMES = String.raw`(?: ?x| times| ?×)?`;
const SPEED_NOUN = String.raw`(?:(?:playback|play|video|player) )?speed`;
const speed = (args: Record<string, number>): Plan => plan("media.control", [step("speed", { ...args })]);

function planSpeed(t: string): Plan | null {
  const of = String.raw`(?: of)?(?: the)?(?: video| player| playback)?`;
  let m =
    full(String.raw`(?:(?:set|change|put|make|turn)(?: the)? )?${SPEED_NOUN}${of}` + String.raw`(?: to| at)? ${RATE}${TIMES}(?: speed)?`, t) ||
    full(String.raw`(?:play|watch|go|run|set it|put it)(?: it| this| the video)?` + String.raw` (?:at|on) ${RATE}${TIMES}(?: speed)?`, t) ||
    full(String.raw`${RATE}${TIMES} speed|speed ${RATE}${TIMES}`, t);
  if (m) {
    const rate = Number.parseFloat(m.slice(1).find((x) => x)!.replace(" point ", "."));
    return rate >= 0.25 && rate <= 4 ? speed({ rate }) : null;
  }
  const words = Object.keys(SPEED_WORDS).join("|");
  m = full(String.raw`(?:(?:set|change|put|go back to|back to|reset to|play at|play it at|use)(?: it)?` + String.raw`(?: to)?(?: the)? )?(${words}) ${SPEED_NOUN}`, t);
  if (m) return speed({ rate: SPEED_WORDS[g(m, 1)!]! });
  if (full(String.raw`reset(?: the)? ${SPEED_NOUN}`, t)) return speed({ rate: 1.0 });
  if (full(String.raw`speed (?:it |this |the video )?up|play faster|faster|increase(?: the)? ${SPEED_NOUN}`, t)) return speed({ delta: 0.25 });
  if (full(String.raw`slow (?:it |this |the video )?down|play slower|slower|decrease(?: the)? ${SPEED_NOUN}`, t)) return speed({ delta: -0.25 });
  return null;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

const SET_UP = "(?:(?:set|start|add|make|create|give)(?: me)? )";
const SCREEN = "(?:the )?(?:tv|telly|television|screen|display)";
/** "... for pizza", "... called pasta"; "for me" names nothing. */
const CALLED =
  String.raw`(?:(?:the|my|a|an|some) )?(?!(?:${OFF}|the|new|another|sleep|me|us|now|it|this|that)\b)` +
  String.raw`(?!.*\b(?:and|then|timer)\b)([a-z]+(?: [a-z]+){0,3})`;
/** After "and" these begin another command; "timer 10 minutes" after them is no timer's name. */
const VERBS =
  "(?:play|watch|put|find|search|show|open|turn|set|start|go|make|pause|stop" +
  "|skip|mute|unmute|close|switch|listen|look|resume|add|cancel|remove|remind|tell|wake" +
  "|give|clear|delete|scroll|take|bring|read|say|type)";
/** "... called fish and chips" */
const AND_ALL =
  String.raw`(?:(?:the|my|a|an|some) )?(?!(?:${OFF}|the|new|another|sleep|me|us|now|it|this|that)\b)` +
  String.raw`(?!.*\b(?:then|timer)\b)([a-z]+(?: [a-z]+){0,2} and (?!${VERBS}\b)([a-z]+(?: [a-z]+)?))`;
const ABOUT = "(?:to|(?:about|of)(?: (?:the|my|our|your|an?|some))?)";
/** What to be reminded of, in any words. */
const THING = String.raw`(?!.*\btimer\b)(.{2,60}?)`;
/** After "at": a number alone will do. */
const TIME = String.raw`(${CLOCK}|\d{1,2})`;

/** "set an alarm for 7 pm", "remind me at 18:30 to call mom", "turn off the tv at 11 pm". */
function planAlarm(t: string): Plan | null {
  const named = `(?: (?:for|called|named) ${CALLED})?`;
  const which = String.raw`(?:(?!(?:new|next)\b)([a-z0-9:]+(?: [a-z0-9]+){0,3}?) )?`;
  const other = full(String.raw`(?:(?:set|change|move|switch) (?:the|my) ${which}alarm to|make (?:the|my) ${which}alarm(?: to)?) (?<at>${CLOCK}|\d{1,2})`, t);
  if (other) {
    const name = g(other, 1) ?? g(other, 2) ?? ""; // "make the alarm 8 am", "change the 7 am alarm to 8 am"
    return changed(alarm(other.groups!["at"]!, "notify"), name, !!name || !/^(?:set|make)/.test(t));
  }
  let k =
    full(String.raw`${SET_UP}?(?:a |an |my |the )?(?:new |another )?alarm (?:(?:at|for|by) )?${TIME}${named}`, t) ??
    full(String.raw`${SET_UP}?(?:a |an )?(?:new |another )?timer (?:for|until|till|to) (${CLOCK})${named}`, t) ??
    full(String.raw`(?:remind|wake|tell) (?:me|us)(?: up)? (?:at|for|by) ${TIME}(?: ${ABOUT} ${THING})?`, t);
  if (k) return alarm(g(k, 1)!, "notify", g(k, 2));
  k = full(String.raw`remind (?:me|us) ${ABOUT} ${THING} at ${TIME}`, t);
  if (k) return alarm(g(k, 2)!, "notify", g(k, 1));
  k = full(String.raw`(?:pause|stop)(?: playing)?${MEDIA_NOUN} at ${TIME}`, t);
  if (k) return alarm(g(k, 1)!, "pause");
  k = full(String.raw`(?:turn|switch)(?: off(?: ${SCREEN})?| ${SCREEN} off) at ${TIME}`, t);
  return k && alarm(g(k, 1)!, "sleep_display");
}

function planSingle(utterance: string): Plan | null {
  const t = normalize(utterance);
  const page =
    planVoice(t) ??
    planSpeed(t) ??
    planKeypress(t) ??
    planBookmarks(t) ??
    planBrowserPrefs(t) ??
    planSubtitles(t) ??
    planBrowser(t) ??
    planSite(t) ??
    planPageActions(t) ??
    planClickText(t);
  if (page) {
    const thing = page.steps[0]!.op === "navigate" ? String(page.slots["query"] ?? "") : "";
    return ["it", "this", "that"].includes(thing) ? null : page; // "play it on youtube": only a look at the screen could tell what
  }

  if (full(String.raw`(?:pause|stop|hold on|hold up)(?: playing)?${MEDIA_NOUN}`, t)) return media("pause", "paused");
  if (full(String.raw`(?:resume|continue|unpause|play|start)${MEDIA_NOUN}`, t)) return media("play", "video_playing");
  const move = String.raw`(?:skip|go|jump|move)(?: on)?(?: forward| back)? to (?:the )?`;
  if (full(String.raw`(?:next|skip|skip to next|play (?:the )?next)${MEDIA_NOUN}|${move}next(?: one)?${MEDIA_NOUN}|next one`, t)) return media("next");
  if (
    full(String.raw`(?:previous|prev|last|play (?:the )?previous)${MEDIA_NOUN}|${move}(?:previous|last)(?: one)?${MEDIA_NOUN}|previous one`, t)
  )
    return media("prev");

  const m =
    full(String.raw`(?:set |turn |change )?(?:the )?volume (?:(?:to|at) )?${NUM}(?: percent|%)?`, t) ||
    full(String.raw`(?:set |make it |turn it to )${NUM}(?: percent|%)? ?volume`, t) ||
    full(
      String.raw`(?:turn|raise|lower|increase|decrease|reduce|bring) (?:(?:up|down) )?` +
        String.raw`(?:it|(?:the )?(?:volume|sound))(?: (?:up|down))? to ${NUM}(?: percent|%)?`,
      t,
    );
  if (m) {
    const level = Number.parseInt(g(m, 1)!, 10);
    if (level > 100) return ask("The volume goes from 0 to 100. How loud?", ...FULL_BLAST); // "volume 400": 40 misheard, more often than a wish for full blast
    return plan("volume", [step("volume_set", { level }, "volume_set")], { level });
  }
  if (
    full(
      String.raw`(?:(?:set|turn|put) )?(?:the )?volume (?:to |at )?(?:the )?(?:max(?:imum)?|full)` +
        String.raw`|(?:(?:put|turn|set)(?: it)? (?:on |to |up to )?)?(?:max(?:imum)?|full) volume|turn (?:it|the volume) (?:all the way up|up all the way)`,
      t,
    )
  )
    return plan("volume", [step("volume_set", { level: 100 }, "volume_set")], { level: 100 });
  const sound = "(?:it|(?:the )?(?:volume|sound))";
  for (const [key, words, way] of [
    ["vol_up", `louder|(?:raise|increase|turn up) ${sound}|turn up the tv`, "up"],
    ["vol_down", `quieter|(?:lower|decrease|reduce|turn down) ${sound}|turn down the tv`, "down"],
  ] as const) {
    const v = full(
      String.raw`(?:make it )?(?:(a bit|a little(?: bit)?|slightly|a lot|much) )?` +
        String.raw`(?:${words}|volume ${way}|turn (?:(?:it|that|volume|the volume|the sound|the tv) )?${way})` +
        String.raw`(?: (?:by )?(a (?:little )?bit|a little|a touch|a notch|slightly|a lot))?`,
      t,
    );
    if (v) {
      const much = g(v, 1) || g(v, 2) || "";
      return volumeKey(key, much === "a lot" || much === "much" ? 10 : much ? 2 : 5);
    }
  }
  const by = full(String.raw`(?:volume|turn (?:it|(?:the )?volume)) (up|down) (?:by )?${NUM}(?: percent|%)?`, t);
  if (by) return volumeKey(`vol_${g(by, 1)!}`, Math.max(1, Math.min(25, Math.floor((Number.parseInt(g(by, 2)!, 10) + 1) / 2)))); // "volume up 10"
  if (full(String.raw`(?:mute|silence|be quiet)(?: the)?(?: tv| sound| audio| volume| it)?|(?:turn )?(?:the )?sound off|turn off the sound`, t)) return mute("on");
  if (full(String.raw`(?:unmute|turn the sound back on)(?: the)?(?: tv| sound| audio| volume| it)?|(?:turn )?(?:the )?sound (?:back )?on`, t))
    return mute("off");

  if (full(String.raw`(?:(?:make it |go |turn on |enter )?full ?screen|maximize(?: the video)?)`, t))
    return plan("video.fullscreen", [step("fullscreen", {}, "is_fullscreen")]);
  if (
    full(
      String.raw`(?:exit|leave|get out of|close|stop|turn off|undo|cancel)(?: the)? full ?screen(?: mode)?` +
        String.raw`|(?:un-?|no |not )full ?screen|(?:minimi[sz]e|shrink)(?: the)?(?: video| player)?`,
      t,
    )
  )
    return browser("exit_fullscreen");
  if (full(String.raw`(?:(?:play|watch|start) (?:the )?|${move}|the )?next episode`, t))
    return plan("browser.navigate", [step("click_text", { text: "Next Episode" })]);
  let k = full(String.raw`skip(?: the| this)? (intro|recap|credits|opening)`, t);
  if (k) return plan("browser.navigate", [step("click_text", { text: `Skip ${capitalize(g(k, 1)!)}` })]);
  if (
    full(
      String.raw`(?:restart|start over|start again|replay)(?: the| this)?(?: video| episode| song| movie| film| show| track)?` +
        String.raw`(?: from the (?:beginning|start))?` +
        String.raw`|start (?:the |this )?(?:video|episode|song|movie|film|show|track) (?:again|over)` +
        String.raw`|(?:play|go back to|start) from the (?:beginning|start)`,
      t,
    )
  )
    return seek(-100_000); // clamped to the start
  if (full(String.raw`(?:skip|skip this ad|skip the ad|close|get rid of)(?: the| this)? ads?`, t))
    return plan("media.control", [step("close_ad", {}, "no_ad")]);
  if (full(String.raw`close(?: this| the)? tab`, t)) return plan("browser.tab", [step("close_tab")]);

  const span = String.raw`(?: (?:by )?(?:${NUM}|(a|an|one)) ?(seconds?|secs?|minutes?|mins?)| a (?:little )?bit| a little)?`;
  k = full(String.raw`(?:skip ahead|skip forward|seek forward|forward|fast forward|jump ahead|go forward)` + span, t);
  if (k) return seek(seconds(k, 10));
  k = full(String.raw`(?:skip back(?:ward)?|seek back(?:ward)?|rewind|back|jump back)` + span, t);
  if (k) return seek(-seconds(k, 10));
  k = full(String.raw`go back` + span, t); // plain "go back" is the browser's back button
  if (k && t !== "go back") return seek(-seconds(k, 10));

  k = full(
    String.raw`(?:skip|jump|seek) (?:${NUM}|(a|an|one)) ?(seconds?|secs?|minutes?|mins?)(?: (?:ahead|forwards?|(back(?:wards?)?)))?`,
    t,
  );
  if (k) return seek(seconds(k, 10) * (g(k, 4) ? -1 : 1)); // "skip 30 seconds", "jump 2 minutes back"

  k = full(String.raw`(?:skip|jump)(?: (?:ahead|forwards?|(back(?:wards?)?)))? (\d{2,3})`, t);
  if (k) return seek(Number.parseInt(g(k, 2)!, 10) * (g(k, 1) ? -1 : 1)); // "skip 30": seconds

  // "jump to 10:00", "go to 1 hour 20 minutes", "the 10 minute mark"
  k = full(
    String.raw`(?:(?:skip|jump|seek|go|move|fast forward|rewind)(?: (?:ahead|forwards?|back(?:wards?)?))?` +
      String.raw` to|(?:play|start|continue|resume)(?: it| this)? from) (?:the )?` +
      String.raw`(?:(?:(\d{1,2}):)?(\d{1,3}):(\d{2})|minute ${NUM}|(${LENGTH})(?: in| mark)?)`,
    t,
  );
  if (k) {
    const part = (i: number) => Number.parseInt(g(k!, i) ?? "0", 10);
    if (g(k, 3)) return seekTo(part(1) * 3600 + part(2) * 60 + part(3));
    const long = length((g(k, 4) ?? g(k, 5))!);
    return long && seekTo(Math.round(long.minutes * 60));
  }

  k = full(String.raw`(?:make (?:the|my) (sleep )?timer (?:to |last )?|set (?:the|my) (?:(sleep )timer (?:for|to)|timer to) )(?<n>${LENGTH}|\d{1,3})`, t);
  if (k) return changed(timer(k.groups!["n"]!, (g(k, 1) ?? g(k, 2)) ? "pause" : "notify")); // "make the timer 20 minutes": the one that runs, or a new one
  k = full(String.raw`set (?:the|my) (?!(?:new|another|sleep)\b)(?!.*\b(?:and|then)\b)([a-z]+(?: [a-z]+){0,3}) timer (?:for|to) (${LENGTH})`, t);
  if (k) return changed(timer(g(k, 2)!, "notify", g(k, 1)!), g(k, 1)!); // "set the pasta timer to 20 minutes": the same
  k = full(String.raw`${SET_UP}?(?:a |an |my |the )?(?:new |another )?(sleep )?timer (?:for |of |to |in )?(${LENGTH}|\d{1,3})`, t);
  if (k) return timer(g(k, 2)!, g(k, 1) ? "pause" : "notify");
  k = full(String.raw`${SET_UP}(?:a |an |my |the )?alarm (?:for|in|to go off in) (${LENGTH})`, t);
  if (k) return timer(g(k, 1)!, "notify", "", true);
  k = full(String.raw`${SET_UP}?(?:a |an )?(${LENGTH}) (?:(?!(?:and|to|the|my|for|of|on|more) )([a-z]+(?: [a-z]+)?) )?timer`, t); // "set a 10 minute timer"
  if (k) return g(k, 2) === "sleep" ? timer(g(k, 1)!, "pause") : timer(g(k, 1)!, "notify", g(k, 2));
  const longerBy = moreTime(t);
  if (longerBy !== null) return plan("timer", [step("timer_add", { minutes: longerBy })]); // of the one that runs
  if (full(SNOOZE, t)) return seen("", SNOOZE_MIN); // (while one rings, planMoment came first)
  const running = RUNNING;
  const itIs = full(String.raw`(?:make|change|set) it (?:to |for )?(?<n>${LENGTH})`, t);
  k = itIs ?? full(String.raw`(?:make|change|switch) ${running} (?:to |last |for )?(?<n>${LENGTH})`, t);
  const total = k && length(k.groups!["n"]!);
  if (k && total) {
    const name = itIs ? "" : (g(k, 1) ?? ""); // "make it 20 minutes"
    return plan("timer", [step("timer_add", { minutes: total.minutes, total: true, ...(name.endsWith(" sleep") ? { kind: "sleep", named: name } : thisOne(name, t)) })]); // "the 45 minutes sleep timer", or one called "Go to sleep"
  }
  const more = "(?:another |an extra )?";
  const longer = t.replace(new RegExp(String.raw`\bmore (?=${UNIT}\b)`, "g"), ""); // "5 more minutes"
  k =
    full(String.raw`(?:add|put|give(?: me)?) ${more}(?<n>${LENGTH})(?: more)? (?:to|on) ${running}`, longer) ??
    full(String.raw`(?:extend|lengthen) ${running} (?:by|for) ${more}(?<n>${LENGTH})`, longer) ??
    full(String.raw`give ${running} ${more}(?<n>${LENGTH})(?: more)?`, longer);
  const extra = k && length(k.groups!["n"]!);
  if (k && extra) {
    const name = k.slice(1).find((x) => x && x !== k!.groups!["n"]) ?? "";
    return plan("timer", [step("timer_add", { minutes: extra.minutes, ...thisOne(name, t) })]); // "the 45 minutes sleep timer"
  }
  k = full(String.raw`(?:add|put) (${LENGTH})(?: more)? (?:to|on) ${CALLED}`, longer);
  const toIt = k && length(g(k, 1)!);
  if (toIt) return plan("timer", [step("timer_add", { minutes: toIt.minutes, label: g(k!, 2)! })]); // "add 2 minutes to tea"
  k = full(String.raw`(?:(?:pause|stop)(?: playing)?${MEDIA_NOUN}|(?:go to )?sleep) in (${LENGTH})`, t);
  if (k) return timer(g(k, 1)!, "pause");
  k = full(String.raw`(?:turn|switch)(?: off(?: ${SCREEN})?| ${SCREEN} off) in (${LENGTH})`, t);
  if (k) return timer(g(k, 1)!, "sleep_display");
  k =
    full(String.raw`${SET_UP}?(?:a |an |my )?(?!(?:${OFF}|the|new|another)\b)([a-z]+(?: [a-z]+)?) timer (?:for |of )(${LENGTH})`, t) ??
    full(
      String.raw`${SET_UP}?(?:a |an |my )?(?!(?:${OFF}|${VERBS}|the|new|another|extend|lengthen|shorten` +
        String.raw`|reduce|change|restart|reset|when|how|what|is)\b)([a-z]+(?: [a-z]+)?) timer (${LENGTH})`, // "pasta timer 12 minutes"
      t,
    );
  if (k) return timer(g(k, 2)!, "notify", g(k, 1)!); // "set a pasta timer for 12 minutes"
  const nameIt = "(?:for|called|named|labell?ed)";
  k =
    full(String.raw`${SET_UP}?(?:a |an |my |the )?(?:new |another )?timer (?:for |of )?(${LENGTH}) ${nameIt} ${CALLED}`, t) ??
    full(String.raw`${SET_UP}?(?:a |an )?(${LENGTH}) timer ${nameIt} ${CALLED}`, t);
  if (k) return timer(g(k, 1)!, "notify", g(k, 2)); // "set a timer for 10 minutes called pasta", "timer 5 minutes for pizza"
  k =
    full(String.raw`${SET_UP}?(?:a |an |my |the )?(?:new |another )?timer (?:for |of )?(${LENGTH}) ${nameIt} ${AND_ALL}`, t) ??
    full(String.raw`${SET_UP}?(?:a |an )?(${LENGTH}) timer ${nameIt} ${AND_ALL}`, t);
  if (k && !planText(g(k, 3)!) && !length(g(k, 3)!)) return timer(g(k, 1)!, "notify", g(k, 2)); // "... called tea and pause"
  k =
    full(String.raw`${SET_UP}?(?:a |an |my )?(?:new |another )?timer (?:called|named) ${CALLED} for (${LENGTH})`, t) ??
    full(String.raw`${SET_UP}?(?:a |an |my )?timer (?:for )?${CALLED}(?<! for)(?<! in) (?:for |in )?(${LENGTH})`, t) ??
    full(String.raw`remind (?:me|us) ${ABOUT} ${THING} in (${LENGTH})`, t);
  if (k) return timer(g(k, 2)!, "notify", g(k, 1)); // "set a timer called pasta for 10 minutes", "set timer for tea 3 min"
  k = full(String.raw`(?:remind|wake|tell) (?:me|us)(?: up)? in (${LENGTH})(?: ${ABOUT} ${THING})?`, t);
  if (k) return timer(g(k, 1)!, "notify", g(k, 2), t.startsWith("wake"));
  // "timer 10 minutes tea"
  k = full(String.raw`${SET_UP}?(?:a |an )?timer (?:for )?(${LENGTH}) (?!(?:more|left|from|longer|later|please)\b)([a-z]+(?: [a-z]+)?)`, t);
  if (k && full(CALLED, g(k, 2)!)) return timer(g(k, 1)!, "notify", g(k, 2));
  const rings = planAlarm(t);
  if (rings) return rings;
  k = full(String.raw`(?:for )?(\d.*(?:minutes?|mins?|hours?|hrs?).*)`, t);
  if (k && full(LENGTH, g(k, 1)!)) return timer(g(k, 1)!, "notify"); // a length alone: nothing else takes one

  const asleep: Record<string, ArgValue> = t.includes("sleep") ? { kind: "sleep" } : {};
  const off = OFF;
  if (full(String.raw`${off} (?:(?:all|every|both)(?: the| my| of the| of my)? (?:sleep )?timers?|(?:the |my )?(?:sleep )?timers)|no (?:more )?timers?`, t))
    return cancelTimer({ every: true, ...asleep });
  if (full(String.raw`${off} (?:(?:all|every|both)(?: the| my| of the| of my)? alarms?|(?:the |my )?alarms)`, t))
    return cancelTimer({ every: true, kind: "alarm" }); // the pasta timer is none
  if (full(String.raw`${off} (?:(?:all|every|both) )?(?:the |my )?(?:timers and (?:the |my )?alarms|alarms and (?:the |my )?timers)`, t))
    return cancelTimer({ every: true, kind: "any" });
  k = full(
    String.raw`${off} (?:(?:the|my|that) )?(?:timer|alarm) (?:for|at|called|named|set for)` +
      String.raw` (?!.*\b(?:and|then)\b)(?:the |my )?([a-z0-9:]+(?: [a-z0-9]+){0,3})`,
    t,
  );
  if (k) return cancelTimer({ label: (full(LENGTH, g(k, 1)!) && length(g(k, 1)!)?.name) || g(k, 1)!, ...saidAlarm(t) }); // "cancel the alarm at 7", "cancel the timer for the pasta"
  if (full(String.raw`${off} (?:(?:the|my|that) )?alarm`, t)) return cancelTimer({ kind: "alarm" });
  if (full(String.raw`${off} (?:(?:the|my|that) )?(?:sleep )?timer`, t)) return cancelTimer(asleep);
  k = full(String.raw`${off} (?:(?:the|my|that) )?(${LENGTH})( sleep)? timer`, t);
  if (k) return cancelTimer({ label: length(g(k, 1)!)?.name ?? g(k, 1)!, ...(g(k, 2) ? { kind: "sleep" } : {}) });
  k = full(String.raw`${off} (?:(?:the|my|that) )?(?!.*\b(?:and|then)\b)([a-z0-9:]+(?: [a-z0-9]+){0,3}) (?:timer|alarm)`, t);
  if (k) return cancelTimer({ label: g(k, 1)!, ...saidAlarm(t) }); // "cancel the pasta timer"

  const qr = String.raw`(?:the |a |my )?(?:pairing )?qr(?: code)?(?: on (?:the )?(?:tv|screen))?`;
  if (full(String.raw`(?:hide|remove|clear|dismiss|get rid of|turn off|take down|stop showing) ${qr}`, t))
    return plan("system", [step("qr_control", { action: "hide" })]);
  if (full(String.raw`(?:toggle|flip) ${qr}`, t)) return plan("system", [step("qr_control", { action: "toggle" })]);
  if (full(String.raw`(?:reset|refresh|regenerate|renew|rotate|change|new|make a new|generate a new) ${qr}`, t))
    return plan("system", [step("qr_control", { action: "reset" })]);
  if (full(String.raw`(?:remove|disconnect|kick(?: out)?|unpair|forget)(?: all| every)?(?: the)? other (?:phones?|devices?)`, t))
    return plan("system", [step("qr_control", { action: "clear" })]);
  if (
    full(String.raw`(?:show|display|bring up|pull up)(?: me)?(?: the| a)?(?: pairing)? ?qr(?: code)?`, t) ||
    full(String.raw`(?:pair|add|connect)(?: a| another)? (?:friend|phone|device)s?`, t) ||
    full(String.raw`how (?:do|can) i (?:pair|add|connect)(?: a| another)? (?:friend|phone|device)s?|where(?:'s| is) the (?:pairing |qr )(?:code|qr)|pair(?: \(?qr\)?)?`, t)
  )
    return plan("system", [step("show_qr")]);
  if (full(String.raw`(?:sleep|turn off|switch off|blank)(?: the)? (?:screen|display|tv)|(?:turn|switch)(?: the)? (?:screen|display|tv) off|(?:the )?(?:screen|display|tv) off`, t)) return plan("system", [step("sleep_display")]);
  if (full(String.raw`(?:stop|pause) (?:everything|it all|all of it)`, t)) return media("pause", "paused");
  if (t === "cancel everything") return cancelTimer({ every: true, kind: "any" }); // what can be called off are the timers and alarms
  if (full(String.raw`play ?(?:/|or|and)? ?pause`, t)) return media("play_pause"); // what the button is called
  if (
    full(
      String.raw`(?:wake(?: up)?|turn on|switch on|turn back on)(?: the)? (?:screen|display|tv)` +
        String.raw`|(?:turn|switch|wake)(?: the)? (?:screen|display|tv) (?:back on|on|up)` +
        String.raw`|(?:the )?(?:screen|display|tv) (?:back )?on`,
      t,
    )
  )
    return plan("system", [step("wake_display")]);
  return powerPhrase(t) ?? planNumberWords(t);
}

const WITH_NUMBERS = new Set(["timer_start", "timer_add", "timer_cancel", "volume_set", "media_key", "seek"]);

/** "volume thirty", "set a timer for five minutes". */
function planNumberWords(t: string): Plan | null {
  const inDigits = digits(t);
  const found = inDigits === t ? null : planSingle(inDigits);
  return found && WITH_NUMBERS.has(found.steps[0]!.op) ? found : null;
}

const PC = String.raw`(?:the |my |this )?(?:pc|computer|laptop)`;

function powerPhrase(t: string): Plan | null {
  if (full(String.raw`lock(?: up)? (?:${PC}|(?:the )?windows)|lock (?:the )?screen`, t)) return power("lock");
  if (full(String.raw`(?:put|send) ${PC} to sleep|sleep ${PC}|${PC} go to sleep`, t)) return power("sleep");
  if (
    full(
      String.raw`(?:cancel|stop|abort|undo)(?: the)? (?:shut ?down|power off)(?: of ${PC})?` + String.raw`|(?:don'?t|do not) (?:shut ?down|turn off|power off)(?: ${PC})?`,
      t,
    )
  )
    return power("cancel_shutdown");
  if (full(String.raw`(?:shut ?down|turn off|power off|power down|switch off) ${PC}` + String.raw`|(?:shut|turn|power|switch) ${PC} (?:down|off)`, t))
    return power("shutdown");
  return null;
}

/** A phone button's one-step plan (sliders, buy and invite are handled before this). */
export function planButton(action: QuickAction, args: Record<string, ArgValue> = {}): Plan {
  if (action === "volume_set" || action === "seek_to" || action === "buy" || action === "invite") {
    throw new Error(`${action} is handled by the service, never planned`);
  }
  if (action === "timer_seen") return seen(String(args["timer_id"] ?? ""));
  if (action === "timer_cancel") return plan("timer", [step("timer_cancel", { timer_id: String(args["timer_id"] ?? "") })]);
  if (action === "open_url") return plan("browser.navigate", [step("open_url", { url: String(args["url"] ?? "") })]);
  if (action.startsWith("pc_")) return power(action.slice(3));
  const table: Record<string, () => Plan> = {
    play_pause: () => media("play_pause"),
    next: () => media("next"),
    prev: () => media("prev"),
    vol_up: () => volumeKey("vol_up"),
    vol_down: () => volumeKey("vol_down"),
    mute: () => mute("toggle"),
    fullscreen: () => plan("video.fullscreen", [step("fullscreen", {}, "is_fullscreen")]),
    skip_ad: () => plan("media.control", [step("close_ad", {}, "no_ad")]),
    close_tab: () => plan("browser.tab", [step("close_tab")]),
    seek_fwd_10: () => seek(10),
    seek_back_10: () => seek(-10),
    sleep_display: () => plan("system", [step("sleep_display")]),
    show_qr: () => plan("system", [step("show_qr")]),
    panic: () => media("pause", "paused"),
    back: () => browser("back"),
    forward: () => browser("forward"),
    reload: () => browser("reload"),
    new_tab: () => browser("new_tab"),
    next_tab: () => browser("next_tab"),
    prev_tab: () => browser("prev_tab"),
    scroll_up: () => browser("scroll_up"),
    scroll_down: () => browser("scroll_down"),
    subtitles: () => subtitles("toggle"),
    exit_fullscreen: () => browser("exit_fullscreen"),
    duplicate_tab: () => browser("duplicate_tab"),
  };
  return table[action]!();
}
