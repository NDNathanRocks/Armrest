/**
 * Sleep timers. Chrome may stop the service worker while one runs; its alarm then wakes a new
 * worker, whose first call here may come before anything else was read back. So every change
 * waits for the saved list, and changes run one at a time.
 */
import type { TimerInfo } from "../protocol";
import { clockName, onlySaysWhen, ringsByTheClock } from "../agent/fastpath";
import type { KeyValueStore } from "./store";

const KEY = "timers.v1";
const RUNG = "timers.rung.v1";
/** A timer that ran out rings until someone answers it, on any phone, or this long. */
export const RING_S = 600;
/** A timer whose alarm comes this late (the computer was off) is dropped, not acted on. */
export const TOO_LATE_S = 300;
export const MAX_TIMER_MIN = 24 * 60;

export interface TimerDeps {
  store: KeyValueStore;
  setAlarm: (name: string, when: number) => Promise<void> | void;
  clearAlarm: (name: string) => Promise<void> | void;
  /** The timers that run, and those that ran out and nobody has answered. */
  onChange: (timers: TimerInfo[], ringing: TimerInfo[]) => void;
  /** False when there was nothing to pause; throws when the page could not be reached. */
  pause: () => Promise<boolean>;
  /** Tell the phones it is over. False when they cannot be reached yet. */
  tell: (message: string) => boolean;
  now?: () => number;
}

/** It rings at a time of the day: "the 7 am alarm", or one called "Medicine". */
export const isAlarm = (t: TimerInfo): boolean => t.action === "notify" && (!!t.alarm || ringsByTheClock(t.label));
/** Enough for any kitchen; the list has to fit in one message to the phones. */
export const MAX_TIMERS = 20;
/** Whether a new timer is more time for the one that rang: it has its name, or is what "+5 min" starts from a phone too old to answer a bell itself. */
const answers = (label: string, rung: string) => (onlySaysWhen(rung) ? label === "5 minutes" : label.toLowerCase() === rung.toLowerCase());
const alarmName = (t: TimerInfo) => `timer:${t.timer_id}`;
const bellName = (t: TimerInfo) => `bell:${t.timer_id}`;

export class SleepTimers {
  private list: TimerInfo[] = [];
  private rung: { timer: TimerInfo; at: number }[] = [];
  private work: Promise<void>;
  /** What the phones have not heard: the alarm often wakes a worker that is not connected yet. */
  private unsaid: { message: string; at: number }[] = [];
  private readonly now: () => number;
  /** Chrome's alarms may come half a minute late. While this worker lives, it keeps time itself. */
  private readonly due = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: TimerDeps) {
    this.now = deps.now ?? (() => Date.now() / 1000);
    this.work = this.load().catch(() => undefined);
  }

  private async load(): Promise<void> {
    const saved = await this.deps.store.get(KEY).catch(() => null);
    this.list = (Array.isArray(saved) ? (saved as TimerInfo[]) : []).filter((t) => t.ends_at > this.now() - TOO_LATE_S);
    const rung = await this.deps.store.get(RUNG).catch(() => null);
    this.rung = Array.isArray(rung) ? (rung as { timer: TimerInfo; at: number }[]) : [];
    this.deps.onChange(this.list, this.ringing());
    // Chrome may forget alarms when it restarts or updates the extension. Setting one again under
    // the same name replaces it, and one that is already due goes off now.
    for (const t of this.list) await this.arm(t);
    for (const r of this.rung) await this.deps.setAlarm(bellName(r.timer), (r.at + RING_S) * 1000);
  }

  private async arm(t: TimerInfo): Promise<void> {
    clearTimeout(this.due.get(t.timer_id));
    this.due.set(t.timer_id, setTimeout(() => void this.done(t.timer_id, t.ends_at), Math.max(0, t.ends_at - this.now()) * 1000));
    await this.deps.setAlarm(alarmName(t), t.ends_at * 1000);
  }

  private async disarm(t: TimerInfo): Promise<void> {
    clearTimeout(this.due.get(t.timer_id));
    this.due.delete(t.timer_id);
    await this.deps.clearAlarm(alarmName(t));
  }

  private change(step: () => Promise<void>): Promise<void> {
    const next = this.work.then(step);
    this.work = next.catch(() => undefined);
    return next;
  }

  private async save(list: TimerInfo[]): Promise<void> {
    this.list = list;
    await this.deps.store.set(KEY, list);
    this.deps.onChange(list, this.ringing());
  }

  private async setRung(rung: { timer: TimerInfo; at: number }[]): Promise<void> {
    this.rung = rung;
    await this.deps.store.set(RUNG, rung);
  }

  /** The latest last. */
  ringing(): TimerInfo[] {
    return this.rung.filter((r) => this.now() - r.at < RING_S).map((r) => r.timer);
  }

  /** Seconds since the last one began to ring. */
  rangAgo(): number {
    return Math.min(...this.rung.map((r) => this.now() - r.at)); // (none: Infinity)
  }

  /** Someone answered, or nobody did for long enough: it stops on every phone. */
  seen(id: string): Promise<void> {
    return this.change(async () => {
      if (!this.rung.some((r) => r.timer.timer_id === id)) return;
      await this.setRung(this.rung.filter((r) => r.timer.timer_id !== id));
      this.deps.onChange(this.list, this.ringing());
    });
  }

  start(minutes: number, label: string, action: "pause" | "notify", alarm = false): Promise<void> {
    return this.change(async () => {
      const timer: TimerInfo = { timer_id: crypto.randomUUID().slice(0, 12), label, ends_at: this.now() + minutes * 60, action, ...(alarm && action === "notify" ? { alarm } : {}) };
      // "five more minutes" answers the one that rang
      if (action === "notify" && this.rung.length) await this.setRung(this.rung.filter((r) => !answers(label, r.timer.label)));
      await this.save([...this.list, timer]);
      await this.arm(timer);
    });
  }

  /** More time for one that runs; false when it is over, or that would be more than a day. */
  async extend(id: string, minutes: number): Promise<boolean> {
    let longer = false;
    await this.change(async () => {
      const old = this.list.find((t) => t.timer_id === id);
      const ends = (old?.ends_at ?? 0) + minutes * 60;
      if (!old || !(minutes > 0) || ends - this.now() > MAX_TIMER_MIN * 60) return;
      longer = true;
      // ("7 pm" would no longer be true)
      const label = ringsByTheClock(old.label) ? clockName(new Date(Math.round(ends / 60) * 60_000), old.label) : old.label;
      const longerOne = { ...old, ends_at: ends, label };
      await this.save(this.list.map((t) => (t === old ? longerOne : t)));
      await this.arm(longerOne);
    });
    return longer;
  }

  /** "Make it 20 minutes": this long from now. */
  setLeft(id: string, minutes: number, label: string): Promise<void> {
    return this.change(async () => {
      const old = this.list.find((t) => t.timer_id === id);
      if (!old) return;
      const changed = { ...old, label, ends_at: this.now() + minutes * 60, alarm: isAlarm(old) };
      await this.save(this.list.map((t) => (t === old ? changed : t)));
      await this.arm(changed);
    });
  }

  running(): TimerInfo[] {
    return this.list;
  }

  /**
   * Stop these timers (or all of them) before they end; false when there is none. Several are one
   * piece of news: the phones offer to bring back what went with it, all of it.
   */
  async cancel(...ids: string[]): Promise<boolean> {
    let found = false;
    await this.change(async () => {
      const gone = this.list.filter((t) => !ids.length || ids.includes(t.timer_id));
      if (!gone.length) return;
      found = true;
      await this.save(this.list.filter((t) => !gone.includes(t)));
      for (const t of gone) await this.disarm(t);
    });
    return found;
  }

  /** Its alarm went off, which was set for ``due``. */
  done(id: string, due = Infinity): Promise<void> {
    return this.change(async () => {
      const timer = this.list.find((t) => t.timer_id === id);
      if (!timer) return;
      if (timer.ends_at > due + 1) return; // it got more time in its last instant
      await this.disarm(timer);
      const late = this.now() - timer.ends_at > TOO_LATE_S;
      if (timer.action === "notify" && !late) {
        await this.setRung([...this.rung.filter((r) => this.now() - r.at < RING_S), { timer, at: this.now() }].slice(-MAX_TIMERS));
        await this.deps.setAlarm(bellName(timer), (this.now() + RING_S) * 1000);
      }
      await this.save(this.list.filter((t) => t.timer_id !== id));
      if (!late) this.say(timer.action === "pause" ? await this.pauseNow() : ringsByTheClock(timer.label) ? `It's ${timer.label.toLowerCase()}` : `Time's up: ${timer.label}`);
    });
  }

  /** The phones can be reached (again). */
  connected(): void {
    for (const { message, at } of this.unsaid.splice(0)) if (this.now() - at < TOO_LATE_S) this.say(message);
  }

  private say(message: string): void {
    if (!this.deps.tell(message)) this.unsaid.push({ message, at: this.now() });
  }

  private async pauseNow(): Promise<string> {
    try {
      return (await this.deps.pause()) ? "Sleep timer: paused the TV" : "Sleep timer ended. Nothing was playing.";
    } catch {
      return "Sleep timer ended, but this page can't be paused from here.";
    }
  }
}
