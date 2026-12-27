import { expect, it, vi } from "vitest";
import { planMoment, planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { isAlarm, SleepTimers } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";

// What the twenty-second full review and the seventeenth scoring found (PREMIUM_PASS.md, BD and BE)
const notify = (label: string, alarm = false): TimerInfo => ({ timer_id: label, action: "notify", label, ends_at: Date.now() / 1000 + 600, ...(alarm ? { alarm } : {}) });

async function tv(running: TimerInfo[], ringing: TimerInfo[] = []) {
  const kept = new Map<string, unknown>([["timers.v1", running], ["timers.rung.v1", ringing.map((timer) => ({ timer, at: Date.now() / 1000 }))]]);
  const onChange = vi.fn();
  const timers = new SleepTimers({
    store: { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v) } as never,
    pause: async () => true,
    tell: () => true,
    onChange,
    setAlarm: () => undefined,
    clearAlarm: () => undefined,
  });
  await timers.seen(""); // (what was saved is read)
  const env = {
    refresh: () => undefined,
    timer: (...a: Parameters<Env["timer"]>) => timers.start(...a),
    timers: () => timers.running(),
    ringing: () => timers.ringing(),
    timerSeen: (id: string) => timers.seen(id),
    cancelTimer: (...ids: string[]) => timers.cancel(...ids),
  };
  const executor = new Executor(env as unknown as Env);
  const say = async (words: string) => executor.run((planMoment(words, { ringing: timers.ringing(), rangAgo: timers.rangAgo(), running: timers.running().length > 0 }) ?? planText(words))!);
  return { say, timers, onChange };
}

it("timers cancelled together are one piece of news, or the phones bring back only the last", async () => {
  const { say, timers, onChange } = await tv([notify("Pasta"), notify("Egg"), notify("Tea")]);
  onChange.mockClear();
  expect((await say("cancel all timers")).ok).toBe(true);
  expect(timers.running()).toEqual([]);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it("nothing at all to cancel is said as such", async () => {
  expect(await (await tv([])).say("cancel everything")).toMatchObject({ ok: false, message: "There is no timer or alarm to cancel." });
});

it("a snoozed alarm is still an alarm, and a timer is none", async () => {
  const morning = await tv([], [notify("Medicine", true)]);
  expect((await morning.say("snooze")).message).toBe("Alarm again in 5 minutes");
  expect(morning.timers.running().map(isAlarm)).toEqual([true]);
  const kitchen = await tv([], [notify("Pasta")]);
  expect((await kitchen.say("snooze")).message).not.toMatch(/Alarm/);
  expect(kitchen.timers.running().map(isAlarm)).toEqual([false]);
});

it("more timers than a plan has steps are not understood, not an error", () => {
  const lines = Array.from({ length: 9 }, (_, n) => `bring back the timer with ${60 + n} seconds: Timer ${n}`);
  expect(planText(lines.slice(0, 8).join("\n"))?.steps).toHaveLength(8);
  expect(planText(lines.join("\n"))).toBeNull();
});
