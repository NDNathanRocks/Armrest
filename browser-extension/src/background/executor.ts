/**
 * Runs a plan's steps in this browser: the extension's version of the desktop app's executors.
 * Everything that touches Chrome goes through Env, so tests drive it with fakes.
 *
 * Whole-computer steps (power, screen off, spoken replies) are not failures here: the answer
 * says the Armrest app does them, matching the phone's "Get the Armrest app for full control".
 */
import { type ArgValue, clockText, howLong, minutesUntil, normalize, onlySaysWhen, type Plan, type Step, straight, ringsByTheClock, SCREEN_OFF, timersCalled, whichHalf } from "../agent/fastpath";
import { sharedUrlAllowed, urlAllowed } from "../agent/policy";
import languages from "../agent/languages.gen.json";
import type { Item } from "../site/snippets.gen.js";
import type { Lib, LibCall, LibResult, PageSnapshot } from "../site/lib";
import type { AskPrompt } from "../contracts.gen";
import type { Bookmark, TimerInfo } from "../protocol";
import { CannotSave } from "./savedPages";
import { isAlarm, MAX_TIMER_MIN, MAX_TIMERS } from "./timers";

/** A jump this long is held against what is left: a film's very end would start the next one. */
const FAR_S = 60;

export interface TabInfo {
  id: number;
  url: string;
  title: string;
}
export type NavAction = "back" | "forward" | "reload" | "next_tab" | "prev_tab" | "duplicate_tab" | "new_tab" | "close_tab" | "reopen_tab";

export interface Env {
  page<K extends keyof Lib>(...call: Extract<LibCall, [K, ...unknown[]]>): Promise<LibResult<K>>;
  pageAny<K extends keyof Lib>(useful: (r: LibResult<K>) => boolean, ...call: Extract<LibCall, [K, ...unknown[]]>): Promise<LibResult<K> | null>;
  netflixSeek(a: { to?: number; by?: number }): Promise<boolean>;
  /** Next / previous track: the site's media-key handler, else its skip button. */
  track(dir: "next" | "prev"): Promise<boolean>;
  tab():Promise<TabInfo | null>;
  /** ``site``: a site's own home page. A tab that has the site open already comes on screen instead. */
  open(url: string, opts?: { newTab?: boolean; site?: boolean }): Promise<void>;
  nav(action: NavAction): Promise<boolean>;
  windowFullscreen(on: boolean): Promise<void>;
  waitForLoad(): Promise<void>;
  key(name: string, mods: string[]): Promise<boolean>;
  inputAllowed(): Promise<boolean>;
  bookmarks: {
    list(): Bookmark[];
    add(b: { title: string; url: string }): Promise<Bookmark>;
    remove(id: string): Promise<void>;
  };
  /** ``alarm``: it was set for a time of the day. */
  timer(minutes: number, label: string, action: "pause" | "notify", alarm?: boolean): Promise<void>;
  timers(): TimerInfo[];
  /** More time for a timer that runs; false when that would be more than a day. */
  extendTimer(id: string, minutes: number): Promise<boolean>;
  /** This long from now, whatever it had left. */
  setTimer(id: string, minutes: number, label: string): Promise<void>;
  /** Those that ran out and nobody has answered, the latest last. */
  ringing(): TimerInfo[];
  timerSeen(id: string): Promise<void>;
  /** Stop one timer, or all of them without an id. False when there was none. */
  cancelTimer(...ids: string[]): Promise<boolean>;
  /** "reset" also cuts off guest phones; "clear" every phone but ``asker``. */
  qr(action: QrAction, asker?: string): Promise<void>;
  /** Re-read the page soon (now playing, volume) after a command. */
  refresh(): void;
}

export interface Outcome {
  ok: boolean;
  message: string;
  detail?: string;
  suggest?: { label: string; text: string };
  ask?: AskPrompt;
}

const APP = "the Armrest app";
const needsApp = (what: string): Outcome => ({
  ok: false,
  message: `Get ${APP} for full control: ${what} needs the app on the computer.`,
  detail: "needs_app",
});
const fail = (message: string, detail?: string): Outcome => ({ ok: false, message, ...(detail ? { detail } : {}) });
const done = (message: string): Outcome => ({ ok: true, message });
/** An answer, and nothing done: the phone puts no tick beside it. */
const told = (message: string): Outcome => ({ ok: true, message, detail: "answer" });
const ask = (question: string, choices: string[]): Outcome => ({ ok: true, message: question, ask: { question, choices: choices as AskPrompt["choices"] } });

const NAMES: Record<string, string[]> = languages.names;
const FRONT_PAGE = /^https?:\/\/[^/]+(?:\/(?:browse|home)?\/?)?(?:[?#].*)?$/;

/** How often, and how long apart, a search box is looked for on a page that has just loaded. */
const SEARCH_LOOKS = 8;
const SEARCH_LOOK_MS = 500;

export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** Best item for spoken text: exact, then starts-with, then contains (case-insensitive). */
export function matchText(items: Item[], text: string): Item | null {
  const want = straight(text).toLowerCase().trim();
  const norm = (s: string) => straight(s).toLowerCase().replace(/\s+/g, " ").trim();
  return (
    items.find((i) => norm(i.text) === want) ??
    items.find((i) => norm(i.text).startsWith(want)) ??
    items.find((i) => norm(i.text).includes(want)) ??
    null
  );
}

/** "episode 4" / "the 2nd result": which collected item. */
export function pickItem(items: Item[], args: Record<string, ArgValue>): Item | null {
  const episode = typeof args["episode"] === "number" ? args["episode"] : null;
  if (episode !== null) {
    const re = new RegExp(String.raw`(?:^|\b)(?:episode|ep\.?|e)\s*0*${episode}\b|^0*${episode}[.:)\s-]`, "i");
    return items.find((i) => re.test(i.text.trim())) ?? null;
  }
  const n = typeof args["result"] === "number" ? args["result"] : typeof args["index"] === "number" ? args["index"] + 1 : null;
  if (n === null || n < 1) return null;
  const results = items.filter((i) => i.group === "result");
  return (results.length ? results : items.filter((i) => i.onscreen))[n - 1] ?? null;
}

/** What was said may be the name of something: one tap looks for it on YouTube. */
export function searchOffer(utterance: string): { label: string; text: string } | undefined {
  const words = normalize(utterance).replace(/^(?:play|watch|put on|listen to|search(?: for)?|find|open) /, "");
  if (words.length < 2 || words.length > 80) return undefined;
  return { label: `Search YouTube for “${words.length <= 30 ? words : `${words.slice(0, 29).trimEnd()}…`}”`, text: `search youtube for ${words}` };
}

export type QrAction = "show" | "hide" | "toggle" | "reset" | "clear";

/** What was set, so a misheard number is noticed now and not when it goes off. */
function timerSet(span: string, name: string, noun = "Timer"): string {
  if (!name || /^\d/.test(name)) return `${noun} set for ${span}`;
  return noun === "Alarm" || name.split(" ").length > 2 ? `${noun} set for ${span}: ${name}` : `${name} timer set for ${span}`; // "turn off the oven" is no name for a timer
}

/** What stopped ringing. */
function bellMessage(timer: TimerInfo): string {
  const { label } = timer;
  if (isAlarm(timer)) return "Alarm stopped";
  return /^\d/.test(label) || label.includes(" ") ? "Timer stopped" : `${label} timer stopped`;
}

const TOO_LONG = "Timers can run for up to 24 hours";
const TOO_MANY = `${MAX_TIMERS} timers are running. Cancel one first.`;
function noTimer(a: Record<string, ArgValue>): Outcome {
  let name = String(a["named"] ?? a["label"] ?? a["kind"] ?? "").toLowerCase();
  if (name === "any") return fail("There is no timer or alarm to cancel.");
  if (a["kind"] === "sleep" && !name.endsWith("sleep")) name += " sleep";
  return fail(name ? `There is no ${name === "alarm" ? "alarm" : `${name} ${a["alarm"] ? "alarm" : "timer"}`}.` : "There is no timer running.");
}

export class Executor {
  constructor(private readonly env: Env) {}

  /** ``signal``: someone pressed Stop, or it took too long; what is left of the plan is dropped. */
  async run(plan: Plan, from = "", signal?: AbortSignal): Promise<Outcome> {
    let last: Outcome = done("Done");
    const which = this.whichTimer(plan);
    if (which) return which;
    for (const [i, step] of plan.steps.entries()) {
      if (signal?.aborted) return fail("Stopped");
      // a search on that site follows: its own front page must be shown, not a film open there
      const toSearch = step.op === "navigate" && plan.steps[i + 1]?.op === "page_search";
      last = toSearch ? await this.navigate(step.args, signal, true) : await this.step(step, from, signal, plan.steps[i - 1]?.op === "navigate");
      if (!last.ok) return last;
    }
    this.env.refresh();
    if (last.ok && plan.steps.length > 1 && plan.steps.every((s) => s.args["back"])) return done("The timers are back");
    return last;
  }

  private timersMeant(a: Record<string, ArgValue>) {
    const label = String(a["label"] ?? "");
    const every = this.env.timers();
    let some = every.filter((t) => a["kind"] !== "sleep" || t.action !== "notify");
    if (a["kind"] === "sleep") {
      // "Go to sleep" is a reminder's name, not a kind of timer
      const name = String(a["named"] ?? `${label} sleep`.trim());
      const notes = every.filter((t) => t.action === "notify");
      const own = !some.length || name !== "sleep" ? timersCalled(notes.map((t) => t.label), name).map((i) => notes[i]!) : [];
      if (own.length) return own;
    }
    if (a["kind"] === "alarm") some = some.filter(isAlarm); // (the pasta timer is none)
    if (!label) return some;
    const called = timersCalled(some.map((t) => t.label), label).map((i) => some[i]!);
    // "the 20 minute alarm" and "the 20 minute timer", when there are both
    const meant = called.filter((t) => isAlarm(t) === !!a["alarm"]);
    return meant.length ? meant : called;
  }

  /** Two of the same length: the plain timer before the sleep timer, the sooner first. */
  private likeliest(a: Record<string, ArgValue>) {
    const late = (t: { action?: string }) => (t.action === "notify" ? 0 : 1);
    return this.timersMeant(a).sort((x, y) => late(x) - late(y) || x.ends_at - y.ends_at);
  }

  /** "How long is left on the rice timer?": said right away, with the film going on. */
  private async timeLeft(a: Record<string, ArgValue>): Promise<Outcome> {
    if (a["of"] === "clock") {
      const now = new Date();
      return told(`It's ${now.getHours() % 12 || 12}:${String(now.getMinutes()).padStart(2, "0")} ${now.getHours() >= 12 ? "pm" : "am"}`);
    }
    const some = a["of"] ? [] : this.timersMeant(a).sort((x, y) => x.ends_at - y.ends_at);
    if (some.length) {
      const toGo = (t: (typeof some)[number]) => t.ends_at - Date.now() / 1000;
      const near = some.slice(0, 3);
      const each = near.filter((t) => !isAlarm(t)).map((t) => {
        const name = t.action !== "notify" ? "Sleep" : some.length === 1 && /^\d/.test(t.label) ? "" : t.label;
        return `${name ? `${name}: ` : ""}${toGo(t) < 3600 ? clockText(toGo(t)) : howLong(Math.round(toGo(t) / 60))}`;
      });
      const alarms = near.filter(isAlarm).map((t) => `${/^\d/.test(t.label) && !ringsByTheClock(t.label) ? "alarm" : `${t.label} alarm`} in ${howLong(Math.max(1, Math.round(toGo(t) / 60)))}`);
      const said = [...(each.length ? [`${each.join(", ")} left`] : []), ...alarms].join(", ");
      return told(said[0]!.toUpperCase() + said.slice(1));
    }
    if (a["label"] ?? a["kind"]) return noTimer(a);
    // (a page that extensions may not look into has nothing playing)
    const seen = (what: (r: PageSnapshot) => boolean) => this.env.pageAny(what, "snapshot").catch(() => null);
    const snap = (await seen((x) => x.is_playing === true)) ?? (await seen((x) => !!x.duration_s));
    if (snap?.duration_s && snap.position_s != null) return told(`${clockText(snap.duration_s - snap.position_s)} left of what's playing`);
    return fail(a["of"] ? "I can't tell how long is left." : "There is no timer running.");
  }

  /** "Cancel the timer" while several run: asked before anything else of the same sentence is done. */
  private whichTimer(plan: Plan): Outcome | null {
    const vague = plan.steps.find(
      (s) => (s.op === "timer_cancel" || s.op === "timer_add") && Object.keys(s.args).every((k) => k === "kind" || k === "minutes"),
    );
    const meant = vague ? this.timersMeant(vague.args) : [];
    // "stop the alarm": the one that rings
    if (meant.length < 2 || (vague!.args["kind"] === "alarm" && this.env.ringing().some(isAlarm))) return null;
    const asleep = meant.filter((t) => t.action !== "notify").length;
    const name = (t: (typeof meant)[number]) => (t.action === "notify" ? t.label : asleep === 1 ? "sleep" : `${t.label} sleep`);
    const which = meant.some(isAlarm) ? "Which one?" : "Which timer?";
    const called = (t: (typeof meant)[number]) => `${name(t)} ${isAlarm(t) ? "alarm" : "timer"}`;
    if (vague!.op === "timer_add") {
      const more = howLong(Number(vague!.args["minutes"]));
      return ask(which, [...new Set(meant.slice(0, 6).map((t) => `Add ${more} to the ${called(t)}`))]);
    }
    const choices = new Set(meant.slice(0, 5).map((t) => `Cancel the ${called(t)}`));
    return ask(which, [...choices, meant.some(isAlarm) ? "Cancel everything" : "Cancel all timers"]);
  }

  /**
   * "Stop all timers", those that ring too. An alarm that is still to come stays: it wakes someone
   * up. "All alarms" and "everything" stop those.
   */
  private async cancelEvery(a: Record<string, ArgValue>): Promise<Outcome> {
    const [kind, some] = [String(a["kind"] ?? ""), this.timersMeant(a)];
    const stay = kind ? [] : some.filter(isAlarm);
    const meant = some.filter((t) => !stay.includes(t));
    const bells = kind === "sleep" ? [] : this.env.ringing().filter((t) => kind !== "alarm" || isAlarm(t));
    for (const t of bells) await this.env.timerSeen(t.timer_id);
    if (meant.length) await this.env.cancelTimer(...meant.map((t) => t.timer_id));
    const left = stay.length > 1 ? `. ${stay.length} alarms stay` : stay.length ? `. The ${stay[0]!.label} alarm stays` : "";
    if (!meant.length && !bells.length) return kind ? noTimer(a) : fail(`There is no timer to cancel${left}.`);
    return done(`${kind === "alarm" ? "Alarms" : kind === "any" ? "Timers and alarms" : "Timers"} cancelled${left}`);
  }

  /** One timer: the one tapped, the one named, or the only one there is. */
  private async cancelTimer(a: Record<string, ArgValue>): Promise<Outcome> {
    if (a["timer_id"]) return (await this.env.cancelTimer(String(a["timer_id"]))) ? done("Timer cancelled") : fail("That timer is already over.");
    const [first] = this.likeliest(a);
    if (a["kind"] === "alarm") {
      // what is heard is meant before what is still to come
      const rung = this.env.ringing();
      const alarms = rung.filter(isAlarm);
      const bells = alarms.length ? alarms : first ? [] : rung;
      for (const t of bells) await this.env.timerSeen(t.timer_id);
      if (bells.length) return done(bellMessage(bells.at(-1)!));
    }
    if (!first) return (a["label"] ?? a["kind"]) ? noTimer(a) : fail("There is no timer to cancel.");
    return (await this.env.cancelTimer(first.timer_id)) ? done("Timer cancelled") : fail("That timer is already over.");
  }

  /** ``opened``: the step before opened a page, which may still be drawing itself. */
  async step(step: Step, from = "", signal?: AbortSignal, opened = false): Promise<Outcome> {
    const a = step.args;
    switch (step.op) {
      case "media_key":
        return this.mediaKey(String(a["key"]), a);
      case "volume_set": {
        const v = await this.env.pageAny((r) => r !== null, "volume", { set: Number(a["level"]) });
        return v ? done(`Volume ${v.volume}%`) : fail("There's nothing playing to change the volume of.");
      }
      case "seek":
        if (a["to_s"] !== undefined) {
          const film = (await this.env.pageAny((x) => !!x.duration_s, "snapshot").catch(() => null))?.duration_s;
          // its very end would start the next one
          if (film && Number.isFinite(film) && Number(a["to_s"]) > film) return fail(`This one is only ${clockText(film)} long`);
        }
        if (a["to_s"] !== undefined) return this.seek({ to: Math.max(0, Number(a["to_s"])) }, `At ${clockText(Number(a["to_s"]))}`);
        if (Number(a["delta_s"]) >= FAR_S) {
          const film = await this.env.pageAny((x) => !!x.duration_s, "snapshot").catch(() => null);
          const left = film?.duration_s && Number.isFinite(film.duration_s) ? film.duration_s - (film.position_s ?? 0) : null;
          if (left !== null && Number(a["delta_s"]) > left) return fail(`Only ${clockText(left)} of this one is left`);
        }
        return this.seek({ by: Number(a["delta_s"]) });
      case "speed": {
        const r = await this.env.pageAny((x) => x !== false, "speed", a["rate"] !== undefined ? { rate: Number(a["rate"]) } : { by: Number(a["delta"]) });
        return r ? done(`Speed ${r}×`) : fail("There's no video here to speed up or slow down.");
      }
      case "subtitles":
        return this.subtitles(String(a["state"]), a["lang"] ? String(a["lang"]) : undefined);
      case "fullscreen": {
        await this.env.windowFullscreen(true);
        const filled = await this.env.page("fill", true);
        return done(filled ? "Fullscreen" : "Fullscreen (no video on this page)");
      }
      case "close_ad":
        return (await this.env.pageAny((x) => x === true, "skipAd")) ? done("Skipped the ad") : fail("No ad to skip right now.");
      case "navigate":
        return this.navigate(a, signal);
      case "open_url": {
        const url = String(a["url"] ?? "");
        if (!sharedUrlAllowed(url)) return fail("That link can't be opened.");
        await this.openPage(url);
        return done(`Opening ${hostOf(url)}`);
      }
      case "say":
        return told(String(a["text"]));
      case "web_search": {
        const query = String(a["query"]);
        if (a["aside"] && (await this.env.pageAny((x) => x.is_playing === true || !!x.duration_s, "snapshot").catch(() => null))) {
          // a question asked during the film: the answer must not cover it unasked
          return { ok: false, message: "The answer would cover what's playing. Search the web for it?", suggest: { label: "Search the web", text: `search the web for ${query.slice(0, 400)}` } };
        }
        const engine = String(a["engine"] ?? "google");
        const base =
          engine === "bing" ? "https://www.bing.com/search?q=" : engine === "duckduckgo" ? "https://duckduckgo.com/?q=" : "https://www.google.com/search?q=";
        await this.env.open(base + encodeURIComponent(query), { newTab: true });
        return done(`Searching for ${query}`);
      }
      case "page_search":
        return this.pageSearch(String(a["query"]), opened, signal);
      case "click_item":
        return this.clickItem(a);
      case "click_text":
        return this.clickText(String(a["text"]));
      case "browser_nav":
        return this.browserNav(String(a["action"]));
      case "close_tab":
        return (await this.env.nav("close_tab")) ? done("Closed the tab") : fail("There's no tab to close.");
      case "bookmark":
        return this.bookmark(a);
      case "timer_cancel":
        return a["every"] ? this.cancelEvery(a) : this.cancelTimer(a);
      case "timer_add": {
        const [minutes, name] = [Number(a["minutes"]), String(a["label"] ?? a["kind"] ?? "")];
        const timer = this.likeliest(a)[0];
        const rung = timer || !name ? [] : this.env.ringing();
        const called = a["kind"] === "alarm" ? rung.findLastIndex(isAlarm) : a["label"] ? (timersCalled(rung.map((t) => t.label), name).at(-1) ?? -1) : -1;
        if (called >= 0) return this.step({ op: "timer_seen", args: { timer_id: rung[called]!.timer_id, minutes } });
        // when nobody said which one it is, the answer does
        const own = timer?.action !== "notify" ? "sleep" : onlySaysWhen(timer.label) ? "" : timer.label.toLowerCase();
        if (!timer) return noTimer(a);
        const which =
          a["kind"] === "sleep" // or a reminder whose name ends so: "go to sleep"
            ? timer.action === "notify" ? `${timer.label} ${isAlarm(timer) ? "alarm" : "timer"}`.toLowerCase() : `${a["label"] ?? ""} sleep timer`.trim()
            : isAlarm(timer) ? `${a["label"] ?? ""} alarm`.trim() : `${name || own} timer`.trim();
        if (a["total"]) {
          if (!(minutes > 0 && minutes <= MAX_TIMER_MIN)) return fail(TOO_LONG);
          // one called by its length gets the new one for a name
          await this.env.setTimer(timer.timer_id, minutes, onlySaysWhen(timer.label) ? howLong(minutes) : timer.label);
          return done(`${which[0]!.toUpperCase()}${which.slice(1)} changed to ${howLong(minutes)}`);
        }
        if (!(await this.env.extendTimer(timer.timer_id, minutes))) return fail(TOO_LONG);
        return done(`Added ${howLong(minutes)} to the ${which}`);
      }
      case "timer_seen": {
        const [id, minutes] = [String(a["timer_id"] ?? ""), Number(a["minutes"] ?? 0)];
        const meant = this.env.ringing().filter((t) => !id || t.timer_id === id);
        const last = meant.at(-1);
        if (!last && id) await this.env.timerSeen(id); // a friend was quicker, or it had rung for long enough
        if (!last) return id ? done("Timer stopped") : fail("No timer is ringing.");
        if (minutes > MAX_TIMER_MIN) return fail(TOO_LONG); // it goes on ringing: nobody has a new one
        if (minutes > 0 && this.env.timers().length >= MAX_TIMERS) return fail(TOO_MANY);
        for (const t of meant) await this.env.timerSeen(t.timer_id);
        if (minutes > 0) {
          const label = onlySaysWhen(last.label) ? howLong(minutes) : last.label;
          await this.env.timer(minutes, label, "notify", isAlarm(last));
          return done(isAlarm(last) ? `Alarm again in ${howLong(minutes)}` : timerSet(howLong(minutes), label));
        }
        return done(meant.length > 1 ? "Timers stopped" : bellMessage(last));
      }
      case "timer_start": {
        const said = a["at"] === undefined ? "" : String(a["at"]);
        const minutes = said ? (minutesUntil(said, new Date()) ?? 0) : Number(a["minutes"]);
        // "7:30": this morning's or this evening's
        const at = said && !a["back"] ? whichHalf(said, new Date(Date.now() + minutes * 60_000 + 30_000)) : said;
        const label = String(a["label"]) === said ? at : String(a["label"]);
        if (minutes <= 0) return fail("A timer needs some time to run.");
        if (!(minutes <= MAX_TIMER_MIN)) return fail(TOO_LONG);
        if (a["instead"] !== undefined) {
          // "make the alarm 8 am": the one there is
          const [alarm, which, sleep] = [!!(said || a["alarm"]), String(a["instead"]), a["action"] !== "notify"];
          let some = this.env.timers().filter((t) => (t.action !== "notify") === sleep && isAlarm(t) === alarm);
          if (which) some = timersCalled(some.map((t) => t.label), which).map((i) => some[i]!);
          if (some.length === 1) {
            const [old, span] = [some[0]!, at || howLong(minutes)];
            const plain = onlySaysWhen(old.label);
            await this.env.setTimer(old.timer_id, minutes, plain ? span : old.label);
            const called = `${sleep ? "sleep" : plain ? "" : old.label} ${alarm ? "alarm" : "timer"}`.trim();
            return done(`${called[0]!.toUpperCase()}${called.slice(1)} changed to ${span}`);
          }
          if (a["must"] && !some.length) return noTimer(which ? { label: which, alarm: true } : { kind: "alarm" });
          if (a["must"]) return fail(`There are several. Say which one, like “change the 7 am alarm to ${at}”.`);
        }
        if (this.env.timers().length >= MAX_TIMERS) return fail(TOO_MANY);
        await this.env.timer(minutes, label, a["action"] === "notify" ? "notify" : "pause", !!(said || a["alarm"])); // an extension cannot turn the screen off: it pauses
        const [span, name] = [at || howLong(minutes), label];
        if (a["back"]) {
          // an undo: "for 4 minutes 59 seconds" is not what anyone set
          const clock = ringsByTheClock(name);
          const alarm = a["action"] === "notify" && (!!a["alarm"] || clock);
          const unnamed = !clock && (/^\d/.test(name) || name.split(" ").length > 2);
          const named = a["action"] !== "notify" ? "sleep" : unnamed ? "" : name.toLowerCase();
          return done(`The ${named} ${alarm ? "alarm" : "timer"} is back`.replace("  ", " "));
        }
        if (a["action"] !== "notify") return done(`Pausing ${at ? "at" : "in"} ${span}`);
        if (a["alarm"] && !at) return done(`Alarm in ${span}${/^\d/.test(name) ? "" : `: ${name}`}`); // "set an alarm for 20 minutes"
        return done(timerSet(span, name === at ? "" : name, at ? "Alarm" : "Timer"));
      }
      case "ask":
        // (an extension cannot turn the screen off)
        return ask(String(a["question"]), String(a["choices"]).split("|").filter((c) => c !== SCREEN_OFF));
      case "time_left":
        return this.timeLeft(a);
      case "whats_playing": {
        const snap =
          (await this.env.pageAny((x) => x.is_playing === true, "snapshot")) ?? (await this.env.pageAny((x) => !!x.duration_s, "snapshot"));
        const title = snap?.title || "Something without a name";
        return told(snap?.is_playing ? `Playing now: ${title}` : snap?.duration_s ? `Paused: ${title}` : "Nothing is playing right now");
      }
      case "qr_control":
      {
        const action = String(a["action"]) as QrAction;
        await this.env.qr(action, from);
        const said: Partial<Record<QrAction, string>> = {
          reset: "New QR code ready. Guest phones removed",
          clear: "New QR code ready. Every other phone removed",
          hide: "QR code hidden",
          toggle: "QR code toggled",
        };
        return done(said[action] ?? "QR code shown");
      }
      case "show_qr":
        await this.env.qr("show");
        return done("Showing the QR code on the TV");
      case "press_key": {
        if (!(await this.env.inputAllowed())) return fail('Turn on "Typing and clicks" in Armrest on the TV to press keys there.', "input_off");
        const mods = a["mods"] ? String(a["mods"]).split("+") : [];
        return (await this.env.key(String(a["key"]), mods)) ? done("Pressed") : fail("That key can't be pressed from the phone.");
      }
      case "power":
        return needsApp("locking, sleeping and shutting down");
      case "sleep_display":
        return needsApp("turning the screen off");
      case "wake_display":
        return needsApp("turning the screen on");
      case "voice_pref":
        return needsApp("spoken replies");
      case "browser_pref":
        return needsApp("pop-up protection");
      default:
        return needsApp("that");
    }
  }

  private async mediaKey(key: string, a: Record<string, ArgValue>): Promise<Outcome> {
    switch (key) {
      case "play":
      case "pause":
      case "play_pause": {
        const action = key === "play_pause" ? "toggle" : key;
        const r = await this.env.pageAny((x) => x.ok || x.reason === "blocked", "media", action);
        if (!r) return fail("There's nothing to play on this page.");
        if (!r.ok) return fail("The page wants a click first: press play on the TV once, then Armrest can take over.", "autoplay_blocked");
        return done(r.playing ? "Playing" : "Paused");
      }
      case "next":
      case "prev": {
        if (await this.env.track(key)) return done(key === "next" ? "Next" : "Previous");
        return key === "prev" ? this.seek({ to: 0 }, "Back to the start") : fail("This page has no next button Armrest can press.");
      }
      case "vol_up":
      case "vol_down": {
        const step = (Number(a["repeat"] ?? 5) || 5) * 2;
        const v = await this.env.pageAny((x) => x !== null, "volume", { by: key === "vol_up" ? step : -step });
        return v ? done(`Volume ${v.volume}%`) : fail("There's nothing playing to change the volume of.");
      }
      case "mute": {
        const state = String(a["state"] ?? "toggle") as "on" | "off" | "toggle";
        const v = await this.env.pageAny((x) => x !== null, "volume", { mute: state });
        return v ? done(v.muted ? "Muted" : "Sound on") : fail("There's nothing playing to mute.");
      }
      default:
        return fail("Unknown key");
    }
  }

  private async seek(a: { to?: number; by?: number }, said?: string): Promise<Outcome> {
    const tab = await this.env.tab();
    const ok = tab && /(^|\.)netflix\.com$/.test(hostOf(tab.url)) ? await this.env.netflixSeek(a) : !!(await this.env.pageAny((x) => x === true, "seek", a));
    if (!ok) return fail("There's no video here to skip in.");
    if (said) return done(said);
    if (a.to !== undefined) return done("Jumped");
    const by = a.by ?? 0;
    if (by <= -100_000) return done("From the start");
    const n = Math.abs(by);
    const amount = n % 60 === 0 && n >= 60 ? `${n / 60} minute${n === 60 ? "" : "s"}` : `${n} seconds`;
    return done(by >= 0 ? `Skipped ahead ${amount}` : `Back ${amount}`);
  }

  private async subtitles(state: string, lang?: string): Promise<Outcome> {
    const names = lang ? (NAMES[lang] ?? [lang]).concat(lang) : [];
    const r = await this.env.pageAny((x) => x.ok, "subtitles", { state, names });
    if (!r) return fail("This player has no subtitles Armrest can find.");
    const name = names[0] ?? "";
    const language = name && ` (${name[0]!.toUpperCase()}${name.slice(1)})`;
    return done(r.state === "off" ? "Subtitles off" : r.state === "on" ? `Subtitles on${language}` : "Subtitles switched");
  }

  private async navigate(a: Record<string, ArgValue>, signal?: AbortSignal, toSearch = false): Promise<Outcome> {
    if (a["url"] !== undefined) {
      const url = String(a["url"]);
      if (!urlAllowed(url)) return fail("That site can't be opened from a phrase.");
      const home = new URL(url).pathname === "/"; // "open Netflix" must not cost anyone the film they are in
      // (the QR page, a new tab or a page Armrest may not reach has no film: that stops nothing)
      const film = home ? await this.env.pageAny((x) => x.is_playing === true || !!x.duration_s, "snapshot").catch(() => null) : null;
      const at = film ? ((await this.env.tab())?.url ?? "") : "";
      // a preview, or music that plays on: it is there already
      if (hostOf(at) === hostOf(url) && FRONT_PAGE.test(at)) return done(`Opening ${hostOf(url)}`);
      if (film?.is_playing) await this.env.pageAny((x) => x.ok, "media", "pause").catch(() => null);
      await this.env.open(url, { site: home && !toSearch, newTab: !!film });
      if (toSearch) await this.env.waitForLoad(); // else the page that is leaving would be searched
      return done(`Opening ${hostOf(url)}`);
    }
    const query = String(a["query"] ?? "").trim();
    if (!query) return fail("What should I look for?");
    const music = a["source"] === "ytmusic";
    const url = music ? `https://music.youtube.com/search?q=${encodeURIComponent(query)}` : `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    await this.env.open(url);
    if (!a["play"]) return done(`Searching ${music ? "YouTube Music" : "YouTube"} for ${query}`);
    await this.env.waitForLoad();
    if (signal?.aborted) return fail("Stopped"); // it must not start playing after Stop
    const played = await this.env.page("playFirstResult");
    return played ? done(`Playing ${query}`) : fail(`Found results for ${query}, but couldn't start one. Say "play the first one".`);
  }

  /** A film keeps its tab, as with "open Netflix"; a page of its own site is the next pick. */
  private async openPage(url: string): Promise<void> {
    const film = await this.env.pageAny((x) => x.is_playing === true || !!x.duration_s, "snapshot").catch(() => null);
    const keep = !!film && hostOf((await this.env.tab())?.url ?? "") !== hostOf(url);
    if (keep && film.is_playing) await this.env.pageAny((x) => x.ok, "media", "pause").catch(() => null);
    await this.env.open(url, { newTab: keep });
  }

  private async pageSearch(query: string, opened: boolean, signal?: AbortSignal): Promise<Outcome> {
    const tab = await this.env.tab();
    const host = tab ? hostOf(tab.url) : "";
    if (host === "youtube.com" || host === "m.youtube.com") {
      await this.env.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`);
      return done(`Searching for ${query}`);
    }
    if (host === "music.youtube.com") {
      await this.env.open(`https://music.youtube.com/search?q=${encodeURIComponent(query)}`);
      return done(`Searching for ${query}`);
    }
    let r = await this.env.page("pageSearch", query);
    for (let i = 0; opened && !r.ok && i < SEARCH_LOOKS; i++) {
      await new Promise((next) => setTimeout(next, SEARCH_LOOK_MS));
      if (signal?.aborted) return fail("Stopped");
      r = await this.env.page("pageSearch", query);
    }
    if (r.ok) return done(`Searching for ${query}`);
    return {
      ok: false,
      message: "This page has no search box.",
      suggest: { label: "Search YouTube in a new tab", text: `search ${query} on youtube in a new tab` },
    };
  }

  private async clickItem(a: Record<string, ArgValue>): Promise<Outcome> {
    const items = await this.env.page("items", 200);
    const hit = pickItem(items, a);
    if (!hit) return fail(a["episode"] !== undefined ? `I can't see episode ${a["episode"]} on this page.` : "I can't see that one on this page.");
    return (await this.env.page("clickItem", hit.index)) ? done(`Opening ${hit.text.split("\n")[0]!.slice(0, 60)}`) : fail("That item moved before I could open it.");
  }

  private async clickText(text: string): Promise<Outcome> {
    const items = await this.env.page("items", 400);
    const hit = matchText(items, text);
    if (!hit) return fail(`I can't see "${text}" on this page.`);
    return (await this.env.page("clickItem", hit.index)) ? done(`Clicked ${hit.text.split("\n")[0]!.slice(0, 60)}`) : fail("That item moved before I could click it.");
  }

  private async browserNav(action: string): Promise<Outcome> {
    switch (action) {
      case "scroll_up":
      case "scroll_down":
        await this.env.page("scroll", action === "scroll_up" ? "up" : "down");
        return done(action === "scroll_up" ? "Scrolled up" : "Scrolled down");
      case "exit_fullscreen":
        await this.env.page("exitFullscreen").catch(() => false);
        await this.env.windowFullscreen(false);
        return done("Left fullscreen");
      case "back":
      case "forward":
      case "reload":
      case "next_tab":
      case "prev_tab":
      case "duplicate_tab":
      case "reopen_tab":
      case "new_tab": {
        const ok = await this.env.nav(action);
        const said: Record<string, string> = {
          back: "Back",
          forward: "Forward",
          reload: "Reloaded",
          next_tab: "Next tab",
          prev_tab: "Previous tab",
          duplicate_tab: "Duplicated the tab",
          reopen_tab: "The tab is back",
          new_tab: "New tab",
        };
        if (!ok && action === "reopen_tab") return fail("There is no closed tab to bring back.");
        return ok ? done(said[action]!) : fail(action === "back" ? "There's no page to go back to." : action === "forward" ? "There's no page to go forward to." : "Couldn't do that here.");
      }
      default:
        return fail("Unknown browser action");
    }
  }

  private async bookmark(a: Record<string, ArgValue>): Promise<Outcome> {
    const action = String(a["action"]);
    const list = this.env.bookmarks.list();
    if (action === "add") {
      const tab = await this.env.tab();
      if (!tab || !/^https?:/.test(tab.url)) return fail("There's no page to save here.");
      try {
        const b = await this.env.bookmarks.add({ title: tab.title || hostOf(tab.url), url: tab.url });
        return done(`Saved ${b.title}`);
      } catch (err) {
        if (err instanceof CannotSave) return fail(err.message);
        throw err;
      }
    }
    let hit: Bookmark | undefined;
    if (a["current"]) {
      const tab = await this.env.tab();
      hit = list.find((b) => b.url === tab?.url);
    } else {
      const name = straight(String(a["name"] ?? "")).toLowerCase();
      hit =
        list.find((b) => b.id.toLowerCase() === name) ?? // the phone's Saved pages list names them by id
        list.find((b) => straight(b.title).toLowerCase() === name) ??
        list.find((b) => straight(b.title).toLowerCase().includes(name)) ??
        list.find((b) => hostOf(b.url).includes(name.replace(/\s+/g, "")));
    }
    if (!hit) return fail("I can't find that saved page.");
    if (action === "remove") {
      await this.env.bookmarks.remove(hit.id);
      return done(`Removed ${hit.title}`);
    }
    await this.openPage(hit.url);
    return done(`Opening ${hit.title}`);
  }
}
