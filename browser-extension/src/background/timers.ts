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

export interface TimerDeps {
  store: KeyValueStore;
  setAlarm: (name: string, when: number) => Promise<void> | void;
  onChange: (timers: TimerInfo[]) => void;
  pause: () => Promise<unknown>;
  /** Tell the phones it is over. */
  tell: (message: string) => void;
  now?: () => number;
}

const alarmName = (t: TimerInfo) => `timer:${t.timer_id}`;

export class SleepTimers {
  private list: TimerInfo[] = [];
  private work: Promise<void>;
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

  /** Its alarm went off. */
  done(id: string): Promise<void> {
    return this.change(async () => {
      const timer = this.list.find((t) => t.timer_id === id);
      if (!timer) return;
      await this.save(this.list.filter((t) => t.timer_id !== id));
      if (timer.action === "pause") await this.deps.pause().catch(() => undefined);
      this.deps.tell(timer.action === "pause" ? "Sleep timer: paused the TV" : `Time's up: ${timer.label}`);
    });
  }
}
