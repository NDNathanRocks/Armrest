/**
 * Sleep timers. Chrome may stop the service worker while one runs; its alarm then wakes a new
 * worker, whose first call here may come before anything else was read back. So every change
 * waits for the saved list, and changes run one at a time.
 */
import type { TimerInfo } from "../protocol";
import type { KeyValueStore } from "./store";

const KEY = "timers.v1";
/** A timer whose alarm comes this late (the computer was off) is dropped, not acted on. */
export const TOO_LATE_S = 300;
export const MAX_TIMER_MIN = 24 * 60;

export interface TimerDeps {
  store: KeyValueStore;
  setAlarm: (name: string, when: number) => Promise<void> | void;
  clearAlarm: (name: string) => Promise<void> | void;
  onChange: (timers: TimerInfo[]) => void;
  /** False when there was nothing to pause; throws when the page could not be reached. */
  pause: () => Promise<boolean>;
  /** Tell the phones it is over. False when they cannot be reached yet. */
  tell: (message: string) => boolean;
  now?: () => number;
}

const alarmName = (t: TimerInfo) => `timer:${t.timer_id}`;

export class SleepTimers {
  private list: TimerInfo[] = [];
  private work: Promise<void>;
  /** What the phones have not heard: the alarm often wakes a worker that is not connected yet. */
  private unsaid: { message: string; at: number }[] = [];
  private readonly now: () => number;

  constructor(private readonly deps: TimerDeps) {
    this.now = deps.now ?? (() => Date.now() / 1000);
    this.work = this.load().catch(() => undefined);
  }

  private async load(): Promise<void> {
    const saved = await this.deps.store.get(KEY).catch(() => null);
    this.list = (Array.isArray(saved) ? (saved as TimerInfo[]) : []).filter((t) => t.ends_at > this.now() - TOO_LATE_S);
    this.deps.onChange(this.list);
    // Chrome may forget alarms when it restarts or updates the extension. Setting one again under
    // the same name replaces it, and one that is already due goes off now.
    for (const t of this.list) await this.deps.setAlarm(alarmName(t), t.ends_at * 1000);
  }

  private change(step: () => Promise<void>): Promise<void> {
    const next = this.work.then(step);
    this.work = next.catch(() => undefined);
    return next;
  }

  private async save(list: TimerInfo[]): Promise<void> {
    this.list = list;
    await this.deps.store.set(KEY, list);
    this.deps.onChange(list);
  }

  start(minutes: number, label: string, action: "pause" | "notify"): Promise<void> {
    return this.change(async () => {
      const timer: TimerInfo = { timer_id: crypto.randomUUID().slice(0, 12), label, ends_at: this.now() + minutes * 60, action };
      await this.save([...this.list, timer]);
      await this.deps.setAlarm(alarmName(timer), timer.ends_at * 1000);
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
      await this.save(this.list.map((t) => (t === old ? { ...old, ends_at: ends } : t)));
      await this.deps.setAlarm(alarmName(old), ends * 1000);
    });
    return longer;
  }

  running(): TimerInfo[] {
    return this.list;
  }

  /** Stop one timer (or all of them) before it ends; false when there is none. */
  async cancel(id?: string): Promise<boolean> {
    let found = false;
    await this.change(async () => {
      const gone = this.list.filter((t) => !id || t.timer_id === id);
      if (!gone.length) return;
      found = true;
      await this.save(this.list.filter((t) => !gone.includes(t)));
      for (const t of gone) await this.deps.clearAlarm(alarmName(t));
    });
    return found;
  }

  /** Its alarm went off. */
  done(id: string): Promise<void> {
    return this.change(async () => {
      const timer = this.list.find((t) => t.timer_id === id);
      if (!timer) return;
      await this.save(this.list.filter((t) => t.timer_id !== id));
      this.say(timer.action === "pause" ? await this.pauseNow() : `Time's up: ${timer.label}`);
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
